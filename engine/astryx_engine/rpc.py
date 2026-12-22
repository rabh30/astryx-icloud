"""How the app talks to the engine.

Production: newline-delimited JSON over stdin/stdout. The desktop shell starts
the engine as a child process, so nothing listens on the network.

    -> {"id": 7, "method": "library.summary", "params": {}}
    <- {"id": 7, "result": {...}}
    <- {"event": "job.progress", "data": {...}}

Development: the same messages over HTTP on 127.0.0.1 (POST /rpc, server-sent
events on /events, thumbnails on /file), so the interface can be built and
tested in a normal browser against the demo account.
"""

from __future__ import annotations

import inspect
import json
import logging
import queue
import sys
import threading
import traceback
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from .backends import BackendError
from .api import Engine

log = logging.getLogger(__name__)


def call(engine: Engine, method: str, params: dict[str, Any] | None) -> dict[str, Any]:
    fn = engine.methods.get(method)
    if fn is None:
        return {"error": {"code": "no_method", "message": f"Unknown method {method}"}}
    try:
        params = params or {}
        sig = inspect.signature(fn)
        accepted = {k: v for k, v in params.items() if k in sig.parameters}
        return {"result": fn(**accepted)}
    except BackendError as err:
        return {"error": {"code": err.code, "message": err.message, "retryAfter": err.retry_after}}
    except Exception as err:  # noqa: BLE001
        log.error("Method %s failed: %s\n%s", method, err, traceback.format_exc())
        # The details go to the log; the person sees a sentence they can act on.
        return {"error": {"code": "unexpected", "detail": err.__class__.__name__,
                          "message": "Something went wrong inside Astryx. Try again. If it keeps "
                                     "happening, the log folder has the details."}}


def _default(o: Any) -> Any:
    if isinstance(o, (set, tuple)):
        return list(o)
    if isinstance(o, Path):
        return str(o)
    return str(o)


def serve_stdio(engine: Engine, stdout: Any = None) -> None:
    out_lock = threading.Lock()
    stdout = stdout or sys.stdout

    def send(message: dict[str, Any]) -> None:
        line = json.dumps(message, default=_default, separators=(",", ":"))
        with out_lock:
            stdout.write(line + "\n")
            stdout.flush()

    engine.bus.subscribe(lambda name, data: send({"event": name, "data": data}))
    pool = ThreadPoolExecutor(max_workers=12, thread_name_prefix="rpc")

    def handle(msg: dict[str, Any]) -> None:
        reply = call(engine, msg.get("method", ""), msg.get("params"))
        reply["id"] = msg.get("id")
        send(reply)

    send({"event": "engine.ready", "data": engine.hello()})
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        try:
            msg = json.loads(raw)
        except ValueError:
            continue
        if msg.get("method") == "app.quit":
            break
        pool.submit(handle, msg)
    engine.shutdown()
    pool.shutdown(wait=False, cancel_futures=True)


def serve_http(engine: Engine, port: int) -> None:
    subscribers: list[queue.Queue[str]] = []
    sub_lock = threading.Lock()

    def broadcast(name: str, data: dict[str, Any]) -> None:
        payload = json.dumps({"event": name, "data": data}, default=_default)
        with sub_lock:
            for q in subscribers:
                q.put(payload)

    engine.bus.subscribe(broadcast)
    allowed_roots = [engine.paths.thumbs.resolve(), engine.paths.media.resolve()]

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:  # quiet
            pass

        def _cors(self) -> None:
            origin = self.headers.get("Origin", "")
            if origin.startswith("http://localhost") or origin.startswith("http://127.0.0.1"):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Access-Control-Allow-Headers", "content-type")

        def do_OPTIONS(self) -> None:  # noqa: N802
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/rpc":
                self.send_error(404)
                return
            length = int(self.headers.get("Content-Length") or 0)
            msg = json.loads(self.rfile.read(length) or b"{}")
            reply = call(engine, msg.get("method", ""), msg.get("params"))
            reply["id"] = msg.get("id")
            body = json.dumps(reply, default=_default).encode()
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:  # noqa: N802
            url = urlparse(self.path)
            if url.path == "/":
                body = ("Astryx engine (development server) is running.\n"
                        "Open the interface at http://localhost:1420.\n").encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if url.path == "/events":
                q: queue.Queue[str] = queue.Queue()
                with sub_lock:
                    subscribers.append(q)
                self.send_response(200)
                self._cors()
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                try:
                    hello = json.dumps({"event": "engine.ready", "data": engine.hello()}, default=_default)
                    self.wfile.write(f"data: {hello}\n\n".encode())
                    self.wfile.flush()
                    while True:
                        try:
                            payload = q.get(timeout=15)
                            self.wfile.write(f"data: {payload}\n\n".encode())
                        except queue.Empty:
                            self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass
                finally:
                    with sub_lock:
                        subscribers.remove(q)
                return
            if url.path == "/file":
                target = Path(parse_qs(url.query).get("path", [""])[0]).resolve()
                if not any(str(target).startswith(str(root)) for root in allowed_roots) or not target.is_file():
                    self.send_error(404)
                    return
                import mimetypes

                data = target.read_bytes()
                kind = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
                start, end = 0, len(data) - 1
                ranged = self.headers.get("Range", "")
                if ranged.startswith("bytes="):
                    a, _, b = ranged[6:].split(",")[0].partition("-")
                    try:
                        start = int(a) if a else max(0, len(data) - int(b))
                        end = min(int(b), len(data) - 1) if a and b else end
                    except ValueError:
                        start, end = 0, len(data) - 1
                body = data[start:end + 1]
                self.send_response(206 if ranged else 200)
                self._cors()
                self.send_header("Content-Type", kind)
                self.send_header("Accept-Ranges", "bytes")
                if ranged:
                    self.send_header("Content-Range", f"bytes {start}-{end}/{len(data)}")
                self.send_header("Cache-Control", "max-age=86400")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass
                return
            self.send_error(404)

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    print(f"Astryx dev engine on http://127.0.0.1:{port} (demo={engine.demo})", flush=True)
    try:
        server.serve_forever()
    finally:
        engine.shutdown()
