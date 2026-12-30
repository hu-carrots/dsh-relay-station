#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""relay_client.py 的离线单元测试（使用本地 Mock 中转站，不访问外网）。"""
from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import relay_client as rc  # noqa: E402
from mock_relay_server import MockRelayServer  # noqa: E402

SERVER: MockRelayServer


def write_config(directory: str, **overrides) -> Path:
    data = {
        "provider": "relay-station",
        "displayName": "第三方中转站",
        "api": "openai-completions",
        "baseURL": SERVER.base_url,
        "apiKeyEnv": "RELAY_STATION_API_KEY",
        "apiKey": "test-key",
        "defaultModel": "gpt-4o-mini",
        "models": [
            {"id": "gpt-4o-mini", "name": "GPT-4o mini", "contextWindow": 128000, "maxTokens": 16384, "input": ["text"]},
            {"id": "deepseek-chat", "name": "DeepSeek Chat"},
        ],
        "compat": {"maxTokensField": "max_tokens"},
    }
    data.update(overrides)
    path = Path(directory) / "relay.config.json"
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return path


def run_cli(*argv: str, stdin_text: str | None = None) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        if stdin_text is not None:
            with mock.patch.object(sys, "stdin", io.StringIO(stdin_text)):
                code = rc.main(list(argv))
        else:
            code = rc.main(list(argv))
    return code, out.getvalue(), err.getvalue()


class RelayClientTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        global SERVER
        SERVER = MockRelayServer(api_key="test-key").start()

    @classmethod
    def tearDownClass(cls) -> None:
        SERVER.stop()

    def setUp(self) -> None:
        SERVER.state.requests.clear()
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.dir = self._tmp.name

    # ---- 配置 ------------------------------------------------------------- #
    def test_normalize_base_url(self) -> None:
        self.assertEqual(rc.normalize_base_url("https://relay.test.com"), "https://relay.test.com/v1")
        self.assertEqual(rc.normalize_base_url("https://relay.test.com/"), "https://relay.test.com/v1")
        self.assertEqual(rc.normalize_base_url("https://relay.test.com/v1/"), "https://relay.test.com/v1")
        self.assertEqual(rc.normalize_base_url("https://relay.test.com/api/v1"), "https://relay.test.com/api/v1")
        self.assertEqual(rc.normalize_base_url("https://relay.test.com/v1/chat/completions"), "https://relay.test.com/v1")
        self.assertEqual(rc.normalize_base_url("http://127.0.0.1:8080"), "http://127.0.0.1:8080/v1")
        for bad in ("", "   ", "not-a-url", "ftp://relay.test.com/v1", "https://你的中转站域名/v1", "https://relay.test.com/v1?x=1"):
            with self.subTest(bad=bad), self.assertRaises(rc.RelayConfigError):
                rc.normalize_base_url(bad)

    def test_load_config_missing_and_invalid_json(self) -> None:
        with self.assertRaises(rc.RelayConfigError):
            rc.load_config(Path(self.dir) / "nope.json")
        bad = Path(self.dir) / "bad.json"
        bad.write_text("{ not json", encoding="utf-8")
        with self.assertRaises(rc.RelayConfigError):
            rc.load_config(bad)

    def test_load_config_placeholder_rejected(self) -> None:
        path = write_config(self.dir, baseURL="https://你的中转站域名/v1")
        with self.assertRaises(rc.RelayConfigError) as ctx:
            rc.load_config(path)
        self.assertIn("占位符", str(ctx.exception))

    def test_api_key_resolution(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("RELAY_STATION_API_KEY", None)
            path = write_config(self.dir, apiKey="")
            cfg = rc.load_config(path)
            self.assertEqual(cfg.api_key, "")
            self.assertEqual(cfg.api_key_source, "")
            self.assertEqual(cfg.default_model, "gpt-4o-mini")

            os.environ["RELAY_STATION_API_KEY"] = "env-key"
            cfg = rc.load_config(path)
            self.assertEqual(cfg.api_key, "env-key")
            self.assertIn("环境变量", cfg.api_key_source)

            # 配置文件里的 apiKey 优先于环境变量
            path2 = write_config(self.dir, apiKey="file-key")
            cfg2 = rc.load_config(path2)
            self.assertEqual(cfg2.api_key, "file-key")
            self.assertIn("apiKey", cfg2.api_key_source)

    def test_unsupported_api_protocol_rejected(self) -> None:
        path = write_config(self.dir, api="anthropic-messages")
        with self.assertRaises(rc.RelayConfigError):
            rc.RelayClient(rc.load_config(path))

    # ---- 模型列表 --------------------------------------------------------- #
    def test_list_models_sends_auth(self) -> None:
        client = rc.RelayClient(rc.load_config(write_config(self.dir)))
        models = client.list_models()
        ids = [m["id"] for m in models]
        self.assertIn("gpt-4o-mini", ids)
        self.assertIn("deepseek-chat", ids)
        self.assertEqual(SERVER.state.requests[-1]["headers"].get("Authorization"), "Bearer test-key")

    # ---- 对话 ------------------------------------------------------------- #
    def test_chat_non_stream(self) -> None:
        client = rc.RelayClient(rc.load_config(write_config(self.dir)))
        result = client.chat(
            [{"role": "system", "content": "你是编辑"}, {"role": "user", "content": "你好"}],
            temperature=0.2,
            max_tokens=64,
        )
        self.assertEqual(result["text"], "测试回复：你好")
        self.assertEqual(result["reasoning"], "这是 mock 推理内容")
        self.assertEqual(result["finish_reason"], "stop")
        self.assertEqual(result["model"], "gpt-4o-mini")
        self.assertEqual(result["usage"]["total_tokens"], 18)
        body = SERVER.state.requests[-1]["body"]
        self.assertEqual(body["model"], "gpt-4o-mini")
        self.assertEqual(body["temperature"], 0.2)
        self.assertEqual(body["max_tokens"], 64)
        self.assertIs(body["stream"], False)
        self.assertEqual(len(body["messages"]), 2)
        self.assertEqual(SERVER.state.requests[-1]["headers"].get("Authorization"), "Bearer test-key")

    def test_chat_stream_aggregates(self) -> None:
        client = rc.RelayClient(rc.load_config(write_config(self.dir)))
        result = client.chat([{"role": "user", "content": "流式"}], stream=True)
        self.assertEqual(result["text"], "测试回复：流式")
        self.assertEqual(result["reasoning"], "流式推理")
        self.assertEqual(result["finish_reason"], "stop")
        self.assertEqual(result["usage"]["total_tokens"], 18)
        self.assertIs(SERVER.state.requests[-1]["body"]["stream"], True)

    def test_chat_stream_yields_chunks(self) -> None:
        client = rc.RelayClient(rc.load_config(write_config(self.dir)))
        chunks = list(client.chat_stream([{"role": "user", "content": "流式分片"}]))
        self.assertGreaterEqual(len(chunks), 2)
        self.assertEqual("".join(chunks), "测试回复：流式分片")

    def test_max_tokens_field_override(self) -> None:
        path = write_config(self.dir, compat={"maxTokensField": "max_completion_tokens"})
        client = rc.RelayClient(rc.load_config(path))
        client.chat([{"role": "user", "content": "hi"}], max_tokens=32)
        body = SERVER.state.requests[-1]["body"]
        self.assertEqual(body["max_completion_tokens"], 32)
        self.assertNotIn("max_tokens", body)

    def test_ask_with_system(self) -> None:
        client = rc.RelayClient(rc.load_config(write_config(self.dir)))
        self.assertEqual(client.ask("提问", system="系统"), "测试回复：提问")
        body = SERVER.state.requests[-1]["body"]
        self.assertEqual(body["messages"][0], {"role": "system", "content": "系统"})

    def test_http_error_mapping(self) -> None:
        cfg = rc.load_config(write_config(self.dir, apiKey="bad-key"))
        with self.assertRaises(rc.RelayHTTPError) as ctx:
            rc.RelayClient(cfg).list_models()
        self.assertEqual(ctx.exception.status, 401)
        self.assertIn("API Key 无效", str(ctx.exception))

        client = rc.RelayClient(rc.load_config(write_config(self.dir)))
        with self.assertRaises(rc.RelayHTTPError) as ctx:
            client.chat([{"role": "user", "content": "x"}], model="not-found-model")
        self.assertEqual(ctx.exception.status, 404)
        self.assertIn("does not exist", str(ctx.exception))
        self.assertIn("模型", str(ctx.exception))

        with self.assertRaises(rc.RelayHTTPError) as ctx:
            client.chat([{"role": "user", "content": "x"}], model="fail-500")
        self.assertEqual(ctx.exception.status, 500)
        self.assertIn("Upstream provider exploded", str(ctx.exception))

    def test_network_error_mapping(self) -> None:
        path = write_config(self.dir, baseURL="http://127.0.0.1:1/v1")
        client = rc.RelayClient(rc.load_config(path), timeout=3)
        with self.assertRaises(rc.RelayNetworkError):
            client.list_models()

    def test_no_models_configured_error(self) -> None:
        path = write_config(self.dir, models=[], defaultModel="")
        client = rc.RelayClient(rc.load_config(path))
        with self.assertRaises(rc.RelayConfigError):
            client.chat([{"role": "user", "content": "x"}])

    # ---- sync-models ------------------------------------------------------ #
    def test_sync_models(self) -> None:
        path = write_config(
            self.dir,
            defaultModel="",
            models=[
                {"id": "gpt-4o-mini", "name": "我的 mini", "contextWindow": 111, "maxTokens": 222, "input": ["text", "image"]},
                {"id": "my-manual-model", "name": "手动添加"},
            ],
        )
        before = path.read_text(encoding="utf-8")
        preview = rc.sync_models(path, dry_run=True)
        self.assertEqual(path.read_text(encoding="utf-8"), before)
        self.assertEqual(preview["added"], ["gpt-4o", "deepseek-chat"])
        self.assertIn("text-embedding-3-small", preview["skipped_non_chat"])
        self.assertIn("dall-e-3", preview["skipped_non_chat"])
        self.assertIn("whisper-1", preview["skipped_non_chat"])
        self.assertIn("tts-1", preview["skipped_non_chat"])
        self.assertEqual(preview["default_model"], "gpt-4o-mini")

        info = rc.sync_models(path)
        self.assertFalse(info["dry_run"])
        cfg = rc.load_config(path)
        self.assertEqual(cfg.model_ids(), ["gpt-4o-mini", "gpt-4o", "deepseek-chat", "my-manual-model"])
        mini = next(m for m in cfg.models if m["id"] == "gpt-4o-mini")
        self.assertEqual(mini["name"], "我的 mini")
        self.assertEqual(mini["contextWindow"], 111)
        self.assertEqual(mini["input"], ["text", "image"])
        self.assertEqual(cfg.default_model, "gpt-4o-mini")
        self.assertEqual(cfg.raw["apiKey"], "test-key")
        self.assertEqual(cfg.raw["baseURL"], SERVER.base_url)
        self.assertIn("preserved_manual", info)
        self.assertEqual(info["preserved_manual"], ["my-manual-model"])
        self.assertEqual(info["removed"], [])

    def test_sync_models_include_all(self) -> None:
        path = write_config(self.dir, defaultModel="gpt-4o-mini")
        info = rc.sync_models(path, include_all=True)
        self.assertEqual(info["skipped_non_chat"], [])
        self.assertEqual(info["written_count"], 7)
        cfg = rc.load_config(path)
        self.assertIn("text-embedding-3-small", cfg.model_ids())
        self.assertIn("dall-e-3", cfg.model_ids())
        self.assertEqual(cfg.default_model, "gpt-4o-mini")

    # ---- 命令行 ----------------------------------------------------------- #
    def test_cli_check(self) -> None:
        path = write_config(self.dir)
        code, out, err = run_cli("--config", str(path), "check")
        self.assertEqual(code, 0, err)
        self.assertIn("连通性  ：OK，/models 返回 7 个模型", out)
        self.assertIn("结论    ：配置可用", out)

    def test_cli_chat_plain_stream_json(self) -> None:
        path = write_config(self.dir)
        code, out, err = run_cli("--config", str(path), "chat", "你好")
        self.assertEqual(code, 0, err)
        self.assertEqual(out.strip(), "测试回复：你好")

        code, out, err = run_cli("--config", str(path), "chat", "流式输出", "--stream")
        self.assertEqual(code, 0, err)
        self.assertEqual(out, "测试回复：流式输出\n")

        code, out, err = run_cli("--config", str(path), "chat", "JSON", "--json")
        self.assertEqual(code, 0, err)
        payload = json.loads(out)
        self.assertEqual(payload["text"], "测试回复：JSON")
        self.assertEqual(payload["usage"]["total_tokens"], 18)

    def test_cli_chat_from_stdin(self) -> None:
        path = write_config(self.dir)
        code, out, err = run_cli("--config", str(path), "chat", "-", stdin_text="来自标准输入")
        self.assertEqual(code, 0, err)
        self.assertEqual(out.strip(), "测试回复：来自标准输入")

    def test_cli_error_exit_code(self) -> None:
        path = write_config(self.dir, apiKey="bad-key")
        code, out, err = run_cli("--config", str(path), "models")
        self.assertEqual(code, 1)
        self.assertIn("错误：HTTP 401", err)
        self.assertEqual(out, "")

    def test_cli_sync_models_dry_run(self) -> None:
        path = write_config(self.dir)
        code, out, err = run_cli("--config", str(path), "sync-models", "--dry-run")
        self.assertEqual(code, 0, err)
        self.assertIn("dry-run", out)
        self.assertIn("默认模型：gpt-4o-mini", out)
        # dry-run 不修改配置文件
        self.assertEqual(rc.load_config(path).model_ids(), ["gpt-4o-mini", "deepseek-chat"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
