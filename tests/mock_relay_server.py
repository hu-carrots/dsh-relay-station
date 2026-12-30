#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本地 Mock 中转站（OpenAI 兼容）—— 用于离线自测 relay_client.py 和 DSH 插件，不消耗任何额度。

单独运行::

    python tests/mock_relay_server.py --port 18080 --api-key test-key

然后用任意 OpenAI 兼容客户端访问 http://127.0.0.1:18080/v1（Bearer test-key）。
"""
from __future__ import annotations

import argparse
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any


class MockState:
    def __init__(self, api_key: str = "test-key"):
        self.api_key = api_key
        self.requests: list[dict[str, Any]] = []
        self.lock = threading.Lock()

    def record(self, method: str, path: str, headers: dict[str, str], body: Any) -> None:
        with self.lock:
            self.requests.append({"method": method, "path": path, "headers": dict(headers), "body": body})


class MockRelayHandler(BaseHTTPRequestHandler):
    server_version = "MockRelay/1.0"
    protocol_version = "HTTP/1.1"
    state: MockState  # 由 MockRelayServer 注入

    # ---- 工具方法 --------------------------------------------------------- #
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - 静默日志
        return

    def _send_json(self, status: int, payload: Any) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(raw)

    def _send_error_json(self, status: int, message: str, error_type: str = "invalid_request_error") -> None:
        self._send_json(status, {"error": {"message": message, "type": error_type, "code": None}})

    def _read_json(self) -> Any:
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return None
        return json.loads(raw.decode("utf-8"))

    def _check_auth(self) -> bool:
        expected = f"Bearer {self.state.api_key}"
        if self.headers.get("Authorization") != expected:
            self._send_error_json(401, "Invalid API key provided. 请检查你的 Key。", "authentication_error")
            return False
        return True

    # ---- 路由 ------------------------------------------------------------- #
    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        self.state.record("GET", path, dict(self.headers.items()), None)
        if path == "/v1/models":
            if not self._check_auth():
                return
            self._send_json(200, {
                "object": "list",
                "data": [
                    {"id": "gpt-4o-mini", "object": "model", "created": 1700000000, "owned_by": "mock"},
                    {"id": "gpt-4o", "object": "model", "created": 1700000000, "owned_by": "mock"},
                    {"id": "deepseek-chat", "object": "model", "created": 1700000000, "owned_by": "mock"},
                    {"id": "text-embedding-3-small", "object": "model", "created": 1700000000, "owned_by": "mock"},
                    {"id": "dall-e-3", "object": "model", "created": 1700000000, "owned_by": "mock"},
                    {"id": "whisper-1", "object": "model", "created": 1700000000, "owned_by": "mock"},
                    {"id": "tts-1", "object": "model", "created": 1700000000, "owned_by": "mock"},
                ],
            })
            return
        if path == "/":
            self.send_response(200)
            body = "<html><body>Mock Relay Station</body></html>".encode("utf-8")
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self._send_error_json(404, f"Unknown path: {path}", "not_found")

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        try:
            body = self._read_json()
        except Exception as exc:  # noqa: BLE001
            self._send_error_json(400, f"Invalid JSON body: {exc}")
            return
        self.state.record("POST", path, dict(self.headers.items()), body)
        if path != "/v1/chat/completions":
            self._send_error_json(404, f"Unknown path: {path}", "not_found")
            return
        if not self._check_auth():
            return
        if not isinstance(body, dict):
            self._send_error_json(400, "Request body must be a JSON object")
            return
        model = body.get("model")
        messages = body.get("messages")
        if not isinstance(model, str) or not model:
            self._send_error_json(400, "model is required")
            return
        if model == "not-found-model":
            self._send_error_json(404, f"The model `{model}` does not exist", "model_not_found")
            return
        if model == "fail-500":
            self._send_error_json(500, "Upstream provider exploded", "server_error")
            return
        if not isinstance(messages, list) or not messages:
            self._send_error_json(400, "messages must be a non-empty array")
            return
        last_user = ""
        for message in reversed(messages):
            if isinstance(message, dict) and message.get("role") == "user":
                last_user = str(message.get("content") or "")
                break
        reply = f"测试回复：{last_user}"
        usage = {"prompt_tokens": 11, "completion_tokens": 7, "total_tokens": 18}

        if body.get("stream"):
            self._stream_reply(model, reply, usage)
            return

        self._send_json(200, {
            "id": "chatcmpl-mock-1",
            "object": "chat.completion",
            "created": 1700000000,
            "model": model,
            "choices": [{
                "index": 0,
                "message": {
                    "role": "assistant",
                    "content": reply,
                    "reasoning_content": "这是 mock 推理内容",
                },
                "finish_reason": "stop",
            }],
            "usage": usage,
        })

    def _stream_reply(self, model: str, reply: str, usage: dict[str, Any]) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()

        def send(data: Any) -> None:
            text = data if isinstance(data, str) else json.dumps(data, ensure_ascii=False)
            self.wfile.write(f"data: {text}\n\n".encode("utf-8"))
            self.wfile.flush()

        def chunk(delta: dict[str, Any], finish: str | None = None) -> dict[str, Any]:
            return {
                "id": "chatcmpl-mock-stream",
                "object": "chat.completion.chunk",
                "created": 1700000000,
                "model": model,
                "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
            }

        send(chunk({"role": "assistant", "content": ""}))
        # 按字符切 3 段，验证流式拼接
        step = max(1, len(reply) // 3)
        pieces = [reply[i:i + step] for i in range(0, len(reply), step)] or [""]
        for piece in pieces:
            send(chunk({"content": piece}))
        send(chunk({"reasoning_content": "流式推理"}))
        send(chunk({}, "stop"))
        send({"id": "chatcmpl-mock-stream", "object": "chat.completion.chunk", "model": model, "choices": [], "usage": usage})
        send("[DONE]")


class MockRelayServer:
    """在后台线程启动 Mock 中转站，可作上下文管理器使用。"""

    def __init__(self, api_key: str = "test-key", host: str = "127.0.0.1", port: int = 0):
        self.state = MockState(api_key)
        handler = type("BoundMockRelayHandler", (MockRelayHandler,), {"state": self.state})
        self._httpd = ThreadingHTTPServer((host, port), handler)
        self._httpd.daemon_threads = True
        self.host, self.port = self._httpd.server_address[0], self._httpd.server_address[1]
        self._thread: threading.Thread | None = None

    @property
    def base_url(self) -> str:
        return f"http://{self.host}:{self.port}/v1"

    def start(self) -> "MockRelayServer":
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    def __enter__(self) -> "MockRelayServer":
        return self.start()

    def __exit__(self, *exc: Any) -> None:
        self.stop()


def main() -> int:
    parser = argparse.ArgumentParser(description="本地 Mock 中转站（OpenAI 兼容），用于离线自测。")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18080)
    parser.add_argument("--api-key", default="test-key")
    args = parser.parse_args()
    server = MockRelayServer(api_key=args.api_key, host=args.host, port=args.port).start()
    print(f"Mock 中转站已启动：{server.base_url}")
    print(f"API Key：{args.api_key}")
    print("可用模型：gpt-4o-mini、gpt-4o、deepseek-chat（另有 embedding / 图片 / 语音模型用于测试过滤）")
    print("按 Ctrl+C 停止。")
    try:
        server._thread.join()  # type: ignore[union-attr]
    except KeyboardInterrupt:
        print("\n已停止")
        server.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
