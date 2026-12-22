"""A tiny event bus. The transport subscribes and forwards events to the UI."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from typing import Any

Listener = Callable[[str, dict[str, Any]], None]


class EventBus:
    def __init__(self) -> None:
        self._listeners: list[Listener] = []
        self._lock = threading.Lock()
        self._last: dict[str, float] = {}

    def subscribe(self, listener: Listener) -> None:
        with self._lock:
            self._listeners.append(listener)

    def emit(self, name: str, data: dict[str, Any] | None = None) -> None:
        with self._lock:
            listeners = list(self._listeners)
        for listener in listeners:
            try:
                listener(name, data or {})
            except Exception:  # noqa: BLE001 - a broken listener must not stop the engine
                pass

    def emit_throttled(self, name: str, data: dict[str, Any], every: float = 0.25, key: str | None = None) -> None:
        """Emit at most once per ``every`` seconds for the same key."""
        k = key or name
        now = time.monotonic()
        with self._lock:
            if now - self._last.get(k, 0.0) < every:
                return
            self._last[k] = now
        self.emit(name, data)
