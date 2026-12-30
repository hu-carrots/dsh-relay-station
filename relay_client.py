#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""第三方中转站（OpenAI 兼容接口）客户端 —— 零第三方依赖，只使用 Python 标准库。

配置文件：与本脚本同目录的 relay.config.json（可用 --config 或环境变量 RELAY_STATION_CONFIG 指定）。
密钥：优先读配置文件里的 apiKey；留空时读环境变量（变量名由 apiKeyEnv 指定，默认 RELAY_STATION_API_KEY）。

作为库使用::

    from relay_client import RelayClient
    client = RelayClient()                       # 自动读取 relay.config.json
    print(client.ask("用一句话概括这一章", system="你是一个小说编辑"))

命令行::

    python relay_client.py check                 # 检查配置并连通测试（拉取 /models）
    python relay_client.py models                # 列出中转站可用模型
    python relay_client.py chat "你好"            # 非流式对话
    python relay_client.py chat "你好" --stream   # 流式输出
    python relay_client.py chat - --system "..."  # 从 stdin 读提示词
    python relay_client.py sync-models           # 拉取 /models 并写回 relay.config.json
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator

__version__ = "1.0.0"

DEFAULT_CONFIG_PATH = Path(__file__).resolve().with_name("relay.config.json")
DEFAULT_API_KEY_ENV = "RELAY_STATION_API_KEY"
DEFAULT_TIMEOUT_SECONDS = 120.0

PLACEHOLDER_RE = re.compile(
    r"(你的|请填写|your[-_ ]?(relay|domain|station|base|api)|example\.com|changeme|placeholder|<[^>]+>)",
    re.IGNORECASE,
)

# 默认从 sync-models 结果中排除的非对话模型关键词（可用 --all 关闭过滤）
NON_CHAT_MARKERS = (
    "embed", "tts", "whisper", "transcribe", "speech", "audio", "realtime",
    "moderation", "rerank", "dall-e", "dalle", "gpt-image", "imagen", "flux",
    "stable-diffusion", "sdxl", "sora", "video", "veo", "kling", "music", "suno",
    "midjourney", "bge-", "m3e",
)


# --------------------------------------------------------------------------- #
# 异常
# --------------------------------------------------------------------------- #
class RelayError(Exception):
    """所有中转站客户端错误的基类。"""


class RelayConfigError(RelayError):
    """配置文件缺失、格式错误或占位符未替换。"""


class RelayHTTPError(RelayError):
    """中转站返回了非 2xx 的 HTTP 状态码。"""

    def __init__(self, message: str, status: int | None = None, body: str | None = None):
        super().__init__(message)
        self.status = status
        self.body = body


class RelayNetworkError(RelayError):
    """网络层错误（域名解析、连接、TLS、超时）。"""


# --------------------------------------------------------------------------- #
# 配置
# --------------------------------------------------------------------------- #
@dataclass
class RelayConfig:
    path: Path
    provider: str = "relay-station"
    display_name: str = "第三方中转站"
    api: str = "openai-completions"
    base_url: str = ""
    api_key: str = ""
    api_key_source: str = ""
    api_key_env: str = DEFAULT_API_KEY_ENV
    default_model: str = ""
    models: list[dict[str, Any]] = field(default_factory=list)
    headers: dict[str, str] = field(default_factory=dict)
    timeout: float = DEFAULT_TIMEOUT_SECONDS
    max_tokens_field: str = "max_tokens"
    raw: dict[str, Any] = field(default_factory=dict)

    def model_ids(self) -> list[str]:
        ids = []
        for entry in self.models:
            if isinstance(entry, str):
                ids.append(entry)
            elif isinstance(entry, dict) and entry.get("id"):
                ids.append(str(entry["id"]))
        return ids


def normalize_base_url(value: Any) -> str:
    """校验并归一化 baseURL：去掉末尾斜杠；只有域名时自动补 /v1。"""
    if not isinstance(value, str) or not value.strip():
        raise RelayConfigError("baseURL 不能为空（例：https://你的中转站域名/v1）")
    raw = value.strip()
    if PLACEHOLDER_RE.search(raw):
        raise RelayConfigError(f"baseURL 还是占位符，请改成中转站给你的真实地址（当前：{raw}）")
    if not re.match(r"^https?://", raw, re.IGNORECASE):
        raise RelayConfigError(f"baseURL 必须以 http:// 或 https:// 开头（当前：{raw}）")
    raw = raw.rstrip("/")
    parts = urllib.parse.urlsplit(raw)
    if not parts.netloc:
        raise RelayConfigError(f"baseURL 不是合法的 URL（当前：{raw}）")
    if parts.query or parts.fragment:
        raise RelayConfigError("baseURL 不要带查询参数或 # 片段")
    path = parts.path or ""
    for suffix in ("/chat/completions", "/models"):
        if path.endswith(suffix):
            path = path[: -len(suffix)]
    if path in ("", "/"):
        path = "/v1"
    path = path.rstrip("/")
    return urllib.parse.urlunsplit((parts.scheme.lower(), parts.netloc, path, "", ""))


def _resolve_config_path(path: str | os.PathLike[str] | None = None) -> Path:
    if path:
        return Path(path).expanduser().resolve()
    env_path = os.environ.get("RELAY_STATION_CONFIG", "").strip()
    if env_path:
        return Path(env_path).expanduser().resolve()
    return DEFAULT_CONFIG_PATH


def load_config(path: str | os.PathLike[str] | None = None) -> RelayConfig:
    """读取并校验 relay.config.json。"""
    config_path = _resolve_config_path(path)
    if not config_path.is_file():
        raise RelayConfigError(
            f"找不到配置文件：{config_path}。可复制同目录的 relay.config.example.json 为 relay.config.json 后填写。"
        )
    try:
        raw = json.loads(config_path.read_text(encoding="utf-8-sig"))
    except json.JSONDecodeError as exc:
        raise RelayConfigError(f"{config_path.name} 不是合法 JSON：{exc}") from None
    if not isinstance(raw, dict):
        raise RelayConfigError(f"{config_path.name} 顶层必须是 JSON 对象")

    base_url = normalize_base_url(raw.get("baseURL"))

    api_key_env = raw.get("apiKeyEnv", DEFAULT_API_KEY_ENV)
    if api_key_env is None:
        api_key_env = ""
    if not isinstance(api_key_env, str):
        raise RelayConfigError("apiKeyEnv 必须是字符串（凭据引用名/环境变量名）")
    api_key_env = api_key_env.strip()

    api_key = ""
    api_key_source = ""
    configured_key = raw.get("apiKey", "")
    if isinstance(configured_key, str) and configured_key.strip() and not PLACEHOLDER_RE.search(configured_key):
        api_key = configured_key.strip()
        api_key_source = "relay.config.json 的 apiKey"
    elif api_key_env:
        env_value = os.environ.get(api_key_env, "").strip()
        if env_value:
            api_key = env_value
            api_key_source = f"环境变量 {api_key_env}"

    raw_models = raw.get("models") or []
    models: list[dict[str, Any]] = []
    if isinstance(raw_models, list):
        for entry in raw_models:
            if isinstance(entry, str) and entry.strip():
                models.append({"id": entry.strip()})
            elif isinstance(entry, dict) and isinstance(entry.get("id"), str) and entry["id"].strip():
                item = dict(entry)
                item["id"] = entry["id"].strip()
                models.append(item)

    default_model = raw.get("defaultModel", "")
    default_model = default_model.strip() if isinstance(default_model, str) else ""
    if not default_model and models:
        default_model = str(models[0]["id"])

    headers: dict[str, str] = {}
    raw_headers = raw.get("headers")
    if isinstance(raw_headers, dict):
        for key, value in raw_headers.items():
            if isinstance(key, str) and isinstance(value, str) and key.strip() and key.lower() != "authorization":
                headers[key.strip()] = value

    compat = raw.get("compat") if isinstance(raw.get("compat"), dict) else {}
    max_tokens_field = compat.get("maxTokensField") or raw.get("maxTokensField") or "max_tokens"
    if max_tokens_field not in ("max_tokens", "max_completion_tokens"):
        max_tokens_field = "max_tokens"

    timeout = DEFAULT_TIMEOUT_SECONDS
    raw_timeout = raw.get("timeoutMs")
    if isinstance(raw_timeout, (int, float)) and raw_timeout > 0:
        timeout = float(raw_timeout) / 1000.0

    return RelayConfig(
        path=config_path,
        provider=str(raw.get("provider") or "relay-station"),
        display_name=str(raw.get("displayName") or "第三方中转站"),
        api=str(raw.get("api") or "openai-completions"),
        base_url=base_url,
        api_key=api_key,
        api_key_source=api_key_source,
        api_key_env=api_key_env,
        default_model=default_model,
        models=models,
        headers=headers,
        timeout=timeout,
        max_tokens_field=max_tokens_field,
        raw=raw,
    )


# --------------------------------------------------------------------------- #
# 响应解析辅助
# --------------------------------------------------------------------------- #
def _content_to_text(content: Any) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                if isinstance(item.get("text"), str):
                    parts.append(item["text"])
                elif isinstance(item.get("content"), str):
                    parts.append(item["content"])
        return "".join(parts)
    return str(content)


def _preview(text: str, limit: int = 300) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[:limit] + "…"


def _extract_error_message(data: Any) -> str:
    if isinstance(data, dict):
        error = data.get("error")
        if isinstance(error, dict):
            for key in ("message", "msg", "detail", "type"):
                value = error.get(key)
                if isinstance(value, str) and value.strip():
                    return value.strip()
            return _preview(json.dumps(error, ensure_ascii=False))
        if isinstance(error, str) and error.strip():
            return error.strip()
        for key in ("message", "msg", "detail"):
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
    return ""


_STATUS_HINTS = {
    400: "请求参数有误（常见原因：模型名不对、max_tokens 过大、该模型不支持当前参数）",
    401: "API Key 无效或未提供，请检查 relay.config.json 的 apiKey / 环境变量",
    402: "中转站账户余额不足",
    403: "没有权限访问该模型或接口（也可能是该 Key 被限定了模型范围）",
    404: "接口路径或模型不存在：检查 baseURL 是否应以 /v1 结尾，以及模型名是否在可用列表中",
    429: "请求过于频繁或额度已用尽，请稍后重试",
    500: "中转站服务端错误",
    502: "中转站上游返回错误（502），可稍后重试",
    503: "中转站服务暂时不可用（503），可稍后重试",
    504: "中转站上游超时（504），可稍后重试",
}


def _format_http_error(status: int, body: str) -> str:
    message = ""
    try:
        data = json.loads(body)
        message = _extract_error_message(data)
    except (json.JSONDecodeError, TypeError):
        pass
    if not message:
        message = _preview(body) or "(响应体为空)"
    hint = _STATUS_HINTS.get(status) or ("中转站返回了错误" if status < 500 else "中转站服务端异常")
    return f"HTTP {status}：{message}。{hint}"


# --------------------------------------------------------------------------- #
# 客户端
# --------------------------------------------------------------------------- #
class RelayClient:
    """OpenAI 兼容接口（/models、/chat/completions）的最小客户端。"""

    def __init__(
        self,
        config: RelayConfig | None = None,
        *,
        base_url: str | None = None,
        api_key: str | None = None,
        default_model: str | None = None,
        timeout: float | None = None,
    ):
        cfg = config or load_config()
        self.config = cfg
        self.base_url = normalize_base_url(base_url) if base_url else cfg.base_url
        if cfg.api != "openai-completions":
            raise RelayConfigError(
                f'Python 客户端只支持 api="openai-completions"（当前：{cfg.api}）；'
                "该协议仍可在 DeepSeek Harness 插件中使用。"
            )
        self.api_key = cfg.api_key if api_key is None else api_key.strip()
        self.default_model = cfg.default_model if default_model is None else default_model
        self.timeout = float(timeout) if timeout else cfg.timeout
        self.max_tokens_field = cfg.max_tokens_field
        self.headers = dict(cfg.headers)
        self._opener = urllib.request.build_opener()
        # 本机地址绕过系统代理，避免本地 mock/自建网关被代理劫持
        self._direct_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    # ---- 底层 HTTP -------------------------------------------------------- #
    def _request_headers(self, stream: bool = False) -> dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "text/event-stream" if stream else "application/json",
            "User-Agent": f"relay-station-client/{__version__}",
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        for key, value in self.headers.items():
            if key.lower() in ("authorization", "content-type", "accept", "user-agent"):
                continue
            headers[key] = value
        return headers

    def _open(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        *,
        stream: bool = False,
        timeout: float | None = None,
    ):
        url = self.base_url + path
        data = None
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(url, data=data, headers=self._request_headers(stream), method=method)
        host = (urllib.parse.urlsplit(url).hostname or "").lower()
        opener = self._direct_opener if host in ("127.0.0.1", "localhost", "::1") else self._opener
        try:
            return opener.open(request, timeout=timeout or self.timeout)
        except urllib.error.HTTPError as exc:
            body = ""
            try:
                body = exc.read().decode("utf-8", "replace")
            except Exception:  # pragma: no cover - 读取错误体失败时忽略
                pass
            finally:
                try:
                    exc.close()
                except Exception:  # pragma: no cover
                    pass
            raise RelayHTTPError(_format_http_error(exc.code, body), status=exc.code, body=body) from None
        except urllib.error.URLError as exc:
            raise RelayNetworkError(
                f"无法连接中转站 {self.base_url}：{exc.reason}。请检查 baseURL、网络/代理以及 DNS。"
            ) from None
        except (TimeoutError, OSError) as exc:
            raise RelayNetworkError(f"请求中转站超时或连接中断（{self.base_url}）：{exc}") from None

    @staticmethod
    def _decode_json(raw: bytes) -> Any:
        text = raw.decode("utf-8", "replace")
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            raise RelayError(
                "中转站返回的不是 JSON（baseURL 可能指到了网页而不是 API）：" + _preview(text)
            ) from None

    # ---- 模型列表 --------------------------------------------------------- #
    def list_models(self, timeout: float | None = None) -> list[dict[str, Any]]:
        """GET {baseURL}/models，返回 [{id, owned_by, ...}]。"""
        with self._open("GET", "/models", timeout=timeout) as response:
            data = self._decode_json(response.read())
        items = data.get("data") if isinstance(data, dict) else data
        if not isinstance(items, list):
            message = _extract_error_message(data) or _preview(json.dumps(data, ensure_ascii=False))
            raise RelayError(f"/models 返回格式不是 OpenAI 格式：{message}")
        result: list[dict[str, Any]] = []
        for item in items:
            if isinstance(item, str) and item.strip():
                result.append({"id": item.strip(), "owned_by": ""})
            elif isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip():
                entry = dict(item)
                entry["id"] = item["id"].strip()
                entry.setdefault("owned_by", "")
                result.append(entry)
        return result

    # ---- 对话 ------------------------------------------------------------- #
    def _build_chat_body(
        self,
        messages: list[dict[str, Any]],
        *,
        model: str | None,
        temperature: float | None,
        max_tokens: int | None,
        stream: bool,
        extra: dict[str, Any] | None,
    ) -> dict[str, Any]:
        if not isinstance(messages, list) or not messages:
            raise RelayError("messages 不能为空：至少包含一条 {role, content}")
        chosen_model = (model or self.default_model or "").strip()
        if not chosen_model:
            raise RelayConfigError("没有指定模型：请用 --model 指定，或在 relay.config.json 设置 defaultModel / models")
        body: dict[str, Any] = {"model": chosen_model, "messages": messages, "stream": bool(stream)}
        if temperature is not None:
            body["temperature"] = temperature
        if max_tokens is not None:
            if not isinstance(max_tokens, int) or max_tokens <= 0:
                raise RelayError("max_tokens 必须是正整数")
            body[self.max_tokens_field] = max_tokens
        if extra:
            for key, value in extra.items():
                if key in ("model", "messages", "stream"):
                    continue
                body[key] = value
        return body

    def _iter_stream_events(self, body: dict[str, Any], timeout: float | None = None) -> Iterator[dict[str, Any]]:
        with self._open("POST", "/chat/completions", body, stream=True, timeout=timeout) as response:
            content_type = (response.headers.get("Content-Type") or "").lower()
            if "text/event-stream" not in content_type:
                # 有些中转站忽略 stream=true，直接返回完整 JSON
                data = self._decode_json(response.read())
                if isinstance(data, dict) and data.get("error"):
                    raise RelayError(f"中转站返回错误：{_extract_error_message(data) or _preview(json.dumps(data, ensure_ascii=False))}")
                choices = (data or {}).get("choices") or []
                if choices:
                    message = choices[0].get("message") or {}
                    yield {
                        "model": data.get("model"),
                        "choices": [{
                            "delta": {
                                "content": message.get("content"),
                                "reasoning_content": message.get("reasoning_content") or message.get("reasoning"),
                            },
                            "finish_reason": choices[0].get("finish_reason"),
                        }],
                        "usage": data.get("usage"),
                    }
                return
            for raw_line in response:
                line = raw_line.decode("utf-8", "replace").strip()
                if not line or line.startswith(":"):
                    continue
                if line.startswith("data:"):
                    payload = line[5:].strip()
                elif line.startswith("{"):
                    payload = line  # 少数中转站省略 data: 前缀
                else:
                    continue
                if payload == "[DONE]":
                    break
                if not payload:
                    continue
                try:
                    event = json.loads(payload)
                except json.JSONDecodeError:
                    continue  # 忽略心跳/注释类内容
                if isinstance(event, dict) and event.get("error"):
                    raise RelayError(
                        "中转站返回错误："
                        + (_extract_error_message(event) or _preview(json.dumps(event, ensure_ascii=False)))
                    )
                if isinstance(event, dict):
                    yield event

    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        model: str | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
        stream: bool = False,
        extra: dict[str, Any] | None = None,
        timeout: float | None = None,
    ) -> dict[str, Any]:
        """调用 /chat/completions。

        返回 dict：text（正文）、reasoning（推理内容，若有）、usage、finish_reason、model、raw（原始响应）。
        stream=True 时内部聚合流式分片后返回同样结构。
        """
        body = self._build_chat_body(
            messages, model=model, temperature=temperature, max_tokens=max_tokens, stream=stream, extra=extra
        )
        if stream:
            text_parts: list[str] = []
            reasoning_parts: list[str] = []
            finish_reason = None
            usage: dict[str, Any] = {}
            model_name = body["model"]
            for event in self._iter_stream_events(body, timeout):
                if event.get("model"):
                    model_name = str(event["model"])
                if isinstance(event.get("usage"), dict):
                    usage = event["usage"]
                choices = event.get("choices") or []
                if not choices:
                    continue
                choice = choices[0] or {}
                if choice.get("finish_reason"):
                    finish_reason = choice.get("finish_reason")
                delta = choice.get("delta") or {}
                text_parts.append(_content_to_text(delta.get("content")))
                reasoning = delta.get("reasoning_content") or delta.get("reasoning")
                if reasoning:
                    reasoning_parts.append(_content_to_text(reasoning))
            return {
                "text": "".join(text_parts),
                "reasoning": "".join(reasoning_parts),
                "usage": usage,
                "finish_reason": finish_reason,
                "model": model_name,
                "raw": None,
            }

        with self._open("POST", "/chat/completions", body, timeout=timeout) as response:
            data = self._decode_json(response.read())
        if isinstance(data, dict) and data.get("error"):
            raise RelayError(
                "中转站返回错误："
                + (_extract_error_message(data) or _preview(json.dumps(data, ensure_ascii=False)))
            )
        if not isinstance(data, dict):
            raise RelayError("响应格式异常：" + _preview(str(data)))
        choices = data.get("choices") or []
        if not choices:
            raise RelayError("响应里没有 choices：" + _preview(json.dumps(data, ensure_ascii=False)))
        choice = choices[0] or {}
        message = choice.get("message") or {}
        text = _content_to_text(message.get("content"))
        if not text and isinstance(choice.get("text"), str):
            text = choice["text"]
        reasoning = message.get("reasoning_content") or message.get("reasoning") or ""
        return {
            "text": text,
            "reasoning": _content_to_text(reasoning),
            "usage": data.get("usage") or {},
            "finish_reason": choice.get("finish_reason"),
            "model": data.get("model") or body["model"],
            "raw": data,
        }

    def chat_stream(
        self,
        messages: list[dict[str, Any]],
        *,
        model: str | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
        extra: dict[str, Any] | None = None,
        timeout: float | None = None,
    ) -> Iterator[str]:
        """流式对话：逐段产出正文文本。"""
        body = self._build_chat_body(
            messages, model=model, temperature=temperature, max_tokens=max_tokens, stream=True, extra=extra
        )
        for event in self._iter_stream_events(body, timeout):
            choices = event.get("choices") or []
            if not choices:
                continue
            delta = (choices[0] or {}).get("delta") or {}
            text = _content_to_text(delta.get("content"))
            if text:
                yield text

    def ask(
        self,
        prompt: str,
        *,
        system: str | None = None,
        model: str | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
        stream: bool = False,
        timeout: float | None = None,
    ) -> str:
        """单轮提问的便捷方法，返回回答正文。"""
        messages: list[dict[str, Any]] = []
        if system:
            messages.append({"role": "system", "content": system})
        messages.append({"role": "user", "content": prompt})
        return self.chat(
            messages, model=model, temperature=temperature, max_tokens=max_tokens, stream=stream, timeout=timeout
        )["text"]


# --------------------------------------------------------------------------- #
# 模型同步
# --------------------------------------------------------------------------- #
def is_probably_chat_model(model_id: str) -> bool:
    lowered = model_id.lower()
    return not any(marker in lowered for marker in NON_CHAT_MARKERS)


def sync_models(
    config_path: str | os.PathLike[str] | None = None,
    *,
    include_all: bool = False,
    dry_run: bool = False,
    timeout: float | None = None,
) -> dict[str, Any]:
    """拉取 /models，把模型列表写回 relay.config.json（保留已有模型的元数据与手动添加的模型）。"""
    cfg = load_config(config_path)
    client = RelayClient(cfg, timeout=timeout)
    remote = client.list_models(timeout=timeout)
    remote_ids = [item["id"] for item in remote]
    if not remote_ids:
        raise RelayError("中转站的 /models 返回了空列表，未修改配置")

    filtered = [mid for mid in remote_ids if include_all or is_probably_chat_model(mid)]
    skipped = [mid for mid in remote_ids if mid not in filtered]
    if not filtered:
        raise RelayError("按默认规则过滤后没有对话模型；请加 --all 把全部模型写入配置")

    existing: dict[str, dict[str, Any]] = {}
    for entry in cfg.raw.get("models") or []:
        if isinstance(entry, str) and entry.strip():
            existing.setdefault(entry.strip(), {"id": entry.strip()})
        elif isinstance(entry, dict) and isinstance(entry.get("id"), str) and entry["id"].strip():
            existing.setdefault(entry["id"].strip(), dict(entry))

    new_models: list[dict[str, Any]] = []
    for mid in filtered:
        new_models.append(existing.get(mid) or {"id": mid, "name": mid})

    # 中转站 /models 没列出来、但用户手动配置过的模型：保留在末尾，避免误删
    preserved_manual = [entry for mid, entry in existing.items() if mid not in filtered and mid not in remote_ids]
    new_models.extend(preserved_manual)

    current_default = cfg.raw.get("defaultModel") if isinstance(cfg.raw.get("defaultModel"), str) else ""
    new_ids = [m["id"] for m in new_models]
    if current_default.strip() and current_default.strip() in new_ids:
        default_model = current_default.strip()
    else:
        default_model = new_ids[0]

    updated_raw = dict(cfg.raw)
    updated_raw["models"] = new_models
    updated_raw["defaultModel"] = default_model

    added = [mid for mid in filtered if mid not in existing]
    removed = [mid for mid in existing if mid not in new_ids]

    if not dry_run:
        target = cfg.path
        tmp = target.with_name(target.name + ".tmp")
        tmp.write_text(json.dumps(updated_raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, target)

    return {
        "config_path": str(cfg.path),
        "dry_run": dry_run,
        "remote_count": len(remote_ids),
        "written_count": len(new_models),
        "skipped_non_chat": skipped,
        "added": added,
        "removed": removed,
        "preserved_manual": [m["id"] for m in preserved_manual],
        "default_model": default_model,
        "models": new_ids,
    }


# --------------------------------------------------------------------------- #
# 命令行
# --------------------------------------------------------------------------- #
def _reconfigure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # pragma: no cover
            pass


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="relay_client.py",
        description="第三方中转站（OpenAI 兼容接口）客户端：检查配置、列出模型、对话、同步模型列表。",
    )
    parser.add_argument("--version", action="version", version=f"relay-station-client {__version__}")
    parser.add_argument("--config", metavar="PATH", help="配置文件路径（默认同目录 relay.config.json，或环境变量 RELAY_STATION_CONFIG）")
    parser.add_argument("--timeout", type=float, metavar="SECONDS", help="请求超时秒数（默认取配置 timeoutMs 或 120 秒）")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("check", help="检查配置并请求 /models 验证连通性")

    p_models = sub.add_parser("models", help="列出中转站可用模型")
    p_models.add_argument("--json", action="store_true", help="以 JSON 输出原始模型列表")

    p_chat = sub.add_parser("chat", help="发起一次对话")
    p_chat.add_argument("prompt", nargs="?", help='提示词；省略或写 "-" 时从 stdin 读取')
    p_chat.add_argument("-m", "--model", help="模型 id（默认取配置 defaultModel）")
    p_chat.add_argument("-s", "--system", help="系统提示词")
    p_chat.add_argument("--temperature", type=float, help="采样温度，如 0.7")
    p_chat.add_argument("--max-tokens", type=int, help="最大输出 token 数")
    p_chat.add_argument("--stream", action="store_true", help="流式输出")
    p_chat.add_argument("--json", action="store_true", help="输出完整结果 JSON（含 usage / reasoning / finish_reason）")

    p_sync = sub.add_parser("sync-models", help="拉取 /models 并写回 relay.config.json 的 models / defaultModel")
    p_sync.add_argument("--all", action="store_true", help="不做对话模型过滤，写入全部模型")
    p_sync.add_argument("--dry-run", action="store_true", help="只预览将要写入的内容，不修改配置文件")
    return parser


def _cmd_check(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    print(f"配置文件：{cfg.path}")
    print(f"路由名  ：{cfg.provider}（{cfg.display_name}）")
    print(f"接口协议：{cfg.api}")
    print(f"Base URL：{cfg.base_url}")
    if cfg.api_key:
        print(f"API Key ：已配置（来自{cfg.api_key_source}）")
    else:
        print(f"API Key ：未配置（apiKey 为空，且环境变量 {cfg.api_key_env or '(未设置 apiKeyEnv)'} 未设置）")
    print(f"配置模型：{', '.join(cfg.model_ids()) or '(空)'}；默认模型：{cfg.default_model or '(未指定)'}")
    client = RelayClient(cfg, timeout=args.timeout)
    models = client.list_models(timeout=args.timeout)
    ids = [m["id"] for m in models]
    print(f"连通性  ：OK，/models 返回 {len(ids)} 个模型")
    preview = ", ".join(ids[:20]) + (" …" if len(ids) > 20 else "")
    print(f"可用模型：{preview or '(空)'}")
    missing = [mid for mid in cfg.model_ids() if ids and mid not in ids]
    if missing:
        print(f"提示    ：配置里的这些模型不在 /models 列表中：{', '.join(missing)}（部分中转站不列出全部模型，可忽略）")
    print("结论    ：配置可用。在 DeepSeek Harness 输入框的模型选择器里选择该路由的模型即可使用。")
    return 0


def _cmd_models(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    client = RelayClient(cfg, timeout=args.timeout)
    models = client.list_models(timeout=args.timeout)
    if args.json:
        print(json.dumps(models, ensure_ascii=False, indent=2))
        return 0
    if not models:
        print("（/models 返回空列表）")
        return 0
    for item in models:
        owner = item.get("owned_by") or ""
        print(f"{item['id']}" + (f"  [{owner}]" if owner else ""))
    print(f"\n共 {len(models)} 个模型")
    return 0


def _cmd_chat(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    prompt = args.prompt
    if prompt is None or prompt == "-":
        if sys.stdin.isatty() and prompt is None:
            raise RelayError('缺少提示词：用法 relay_client.py chat "你的提示词"（或 chat - 从 stdin 读取）')
        prompt = sys.stdin.read()
    if not prompt.strip():
        raise RelayError("提示词为空")
    client = RelayClient(cfg, timeout=args.timeout)
    messages: list[dict[str, Any]] = []
    if args.system:
        messages.append({"role": "system", "content": args.system})
    messages.append({"role": "user", "content": prompt})

    if args.stream and not args.json:
        got_any = False
        for chunk in client.chat_stream(
            messages, model=args.model, temperature=args.temperature, max_tokens=args.max_tokens, timeout=args.timeout
        ):
            got_any = True
            sys.stdout.write(chunk)
            sys.stdout.flush()
        if got_any:
            sys.stdout.write("\n")
        sys.stdout.flush()
        return 0

    result = client.chat(
        messages,
        model=args.model,
        temperature=args.temperature,
        max_tokens=args.max_tokens,
        stream=bool(args.stream),
        timeout=args.timeout,
    )
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(result["text"])
    return 0


def _cmd_sync_models(args: argparse.Namespace) -> int:
    info = sync_models(args.config, include_all=args.all, dry_run=args.dry_run, timeout=args.timeout)
    print(f"配置文件：{info['config_path']}" + ("（dry-run，不写入）" if info["dry_run"] else ""))
    print(f"远端模型：{info['remote_count']} 个；写入 models：{info['written_count']} 个")
    if info["skipped_non_chat"]:
        print(f"已过滤非对话模型（--all 可保留）：{', '.join(info['skipped_non_chat'])}")
    if info["added"]:
        print(f"新增：{', '.join(info['added'])}")
    if info["removed"]:
        print(f"移除：{', '.join(info['removed'])}")
    if info["preserved_manual"]:
        print(f"保留手动配置但远端未列出的模型：{', '.join(info['preserved_manual'])}")
    print(f"默认模型：{info['default_model']}")
    if not info["dry_run"]:
        print("已写回 relay.config.json；DeepSeek Harness 插件会自动热更新，无需重启。")
    return 0


def main(argv: list[str] | None = None) -> int:
    _reconfigure_stdio()
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "check":
            return _cmd_check(args)
        if args.command == "models":
            return _cmd_models(args)
        if args.command == "chat":
            return _cmd_chat(args)
        if args.command == "sync-models":
            return _cmd_sync_models(args)
        parser.print_help()
        return 2
    except RelayError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:  # pragma: no cover
        print("\n已取消", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
