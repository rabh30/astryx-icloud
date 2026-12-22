from __future__ import annotations

import time
from pathlib import Path

import pytest

from astryx_engine.api import Engine
from astryx_engine.backends.demo import DEMO_2FA_CODE, DemoBackend
from astryx_engine.config import AppPaths


@pytest.fixture()
def engine(tmp_path: Path):
    paths = AppPaths(tmp_path / "data").ensure()
    backend = DemoBackend(paths.session, total=900, speed_mbps=400, fail_rate=0.0)
    eng = Engine(paths, demo=True, backend=backend)
    eng.settings.update({"concurrency": 8, "retries": 4})
    yield eng
    eng.shutdown()


@pytest.fixture()
def synced(engine: Engine) -> Engine:
    engine.auth_sign_in("tester@example.com", "secret")
    engine.auth_verify(DEMO_2FA_CODE)
    engine.library_sync()
    wait_for(lambda: not engine.index.state["running"], 60)
    assert engine.index.state["phase"] == "done", engine.index.state
    return engine


def wait_for(cond, timeout: float = 30.0, step: float = 0.05) -> None:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return
        time.sleep(step)
    raise AssertionError("timed out waiting for condition")
