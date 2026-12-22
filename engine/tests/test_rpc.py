"""The stdio protocol the desktop app uses, with the engine as a real child process."""

from __future__ import annotations

import json
import subprocess
import sys
import time


def test_stdio_round_trip(tmp_path):
    proc = subprocess.Popen(
        [sys.executable, "-m", "astryx_engine", "--demo", "--data-dir", str(tmp_path)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8",
    )
    try:
        ready = json.loads(proc.stdout.readline())
        assert ready["event"] == "engine.ready" and ready["data"]["demo"] is True

        def ask(i, method, **params):
            proc.stdin.write(json.dumps({"id": i, "method": method, "params": params}) + "\n")
            proc.stdin.flush()
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                msg = json.loads(proc.stdout.readline())
                if msg.get("id") == i:
                    return msg
            raise AssertionError("no reply")

        assert ask(1, "app.hello")["result"]["backend"] == "demo"
        assert ask(2, "auth.signIn", appleId="a@b.com", password="x")["result"]["status"] == "needs2fa"
        err = ask(3, "auth.verify2fa", code="111111")["error"]
        assert err["code"] == "bad_code" and err["message"]
        assert ask(4, "nope.nothing")["error"]["code"] == "no_method"
        proc.stdin.write(json.dumps({"id": 5, "method": "app.quit"}) + "\n")
        proc.stdin.flush()
        assert proc.wait(timeout=20) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
