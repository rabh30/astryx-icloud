"""Windows helpers: free disk space and keeping the PC awake during downloads."""

from __future__ import annotations

import os
import shutil
import threading
from pathlib import Path
from typing import Any

ES_CONTINUOUS = 0x80000000
ES_SYSTEM_REQUIRED = 0x00000001


def disk_info(path: str) -> dict[str, Any]:
    """Free and total bytes for the drive holding ``path`` (or its nearest existing parent)."""
    p = Path(path) if path else Path.home()
    while not p.exists() and p != p.parent:
        p = p.parent
    try:
        usage = shutil.disk_usage(p)
    except OSError:
        return {"path": str(path), "free": 0, "total": 0, "drive": "", "ok": False}
    drive = os.path.splitdrive(str(p.resolve()))[0] or str(p.anchor)
    return {"path": str(path), "free": usage.free, "total": usage.total, "used": usage.used, "drive": drive, "ok": True}


class KeepAwake:
    """Holds Windows' "system required" flag on a dedicated thread while active."""

    def __init__(self) -> None:
        self._want = threading.Event()
        self._stop = threading.Event()
        self._active = False
        if os.name == "nt":
            threading.Thread(target=self._run, name="keep-awake", daemon=True).start()

    def set(self, on: bool) -> None:
        if on:
            self._want.set()
        else:
            self._want.clear()

    @property
    def active(self) -> bool:
        return self._active

    def _run(self) -> None:
        import ctypes

        kernel = ctypes.windll.kernel32  # type: ignore[attr-defined]
        while not self._stop.is_set():
            want = self._want.is_set()
            if want and not self._active:
                kernel.SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)
                self._active = True
            elif not want and self._active:
                kernel.SetThreadExecutionState(ES_CONTINUOUS)
                self._active = False
            self._stop.wait(1.0)
