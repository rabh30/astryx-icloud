"""Where the engine keeps its files, and the user's saved settings."""

from __future__ import annotations

import json
import os
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DEFAULT_SETTINGS: dict[str, Any] = {
    # Appearance is stored here too so the window opens in the right theme.
    "theme": "glass",
    "mode": "system",  # light | dark | system
    "motion": "full",  # full | reduced
    # What the Overview shows while the library is being read
    "readingAnimation": "years",  # years | ring | rain | mosaic | orbit | scan | quiet | stacks | off
    # How a photo or video looks when opened from the grid
    "viewerStyle": "classic",  # classic | glass | sheet | inspector | immersive | ambient
    # Downloads
    "destination": "",
    "concurrency": 6,
    "speedLimitMbps": 0,  # 0 = no limit
    "retries": 5,
    "verify": True,
    "keepAwake": True,
    "pauseOnMetered": False,
    # Files
    "layout": "year-month",  # year-month | year-day | album | flat
    "livePhotos": True,
    "editedVersions": False,
    "jpgCopy": False,
    "keepDates": True,
    "skipExisting": True,
    "includeHidden": False,
    # Batches
    "batchMode": "one",  # one | count | size | month | year
    "batchSize": 500,
    "batchGb": 10,
    "batchOrder": "new",  # new | old
    "pauseEachBatch": False,
    "batchFolders": False,
    # Behaviour
    "closeToTray": True,
    "notifyDone": True,
    "rememberAccount": True,
}


@dataclass(frozen=True)
class AppPaths:
    """All folders the engine writes to. Nothing goes outside ``root``."""

    root: Path

    def __post_init__(self) -> None:
        # The app turns these paths into URLs for previews, which needs them absolute.
        object.__setattr__(self, "root", Path(self.root).resolve())

    @property
    def db(self) -> Path:
        return self.root / "library.db"

    @property
    def session(self) -> Path:
        return self.root / "session"

    @property
    def thumbs(self) -> Path:
        return self.root / "cache" / "thumbs"

    @property
    def media(self) -> Path:
        return self.root / "cache" / "media"

    @property
    def logs(self) -> Path:
        return self.root / "logs"

    @property
    def settings(self) -> Path:
        return self.root / "settings.json"

    def ensure(self) -> "AppPaths":
        for folder in (self.root, self.session, self.thumbs, self.logs):
            folder.mkdir(parents=True, exist_ok=True)
        return self

    @staticmethod
    def default(demo: bool = False) -> "AppPaths":
        base = os.environ.get("ASTRYX_DATA_DIR")
        if base:
            root = Path(base)
        else:
            local = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
            root = Path(local) / "Astryx"
        if demo:
            root = root / "demo"
        return AppPaths(root).ensure()


class Settings:
    """Thread-safe settings stored as JSON next to the database."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()
        self._data: dict[str, Any] = dict(DEFAULT_SETTINGS)
        if path.exists():
            try:
                saved = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(saved, dict):
                    self._data.update({k: v for k, v in saved.items() if k in DEFAULT_SETTINGS})
            except (OSError, ValueError):
                pass  # A damaged settings file falls back to defaults.

    def all(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._data)

    def get(self, key: str, default: Any = None) -> Any:
        with self._lock:
            value = self._data.get(key, DEFAULT_SETTINGS.get(key))
        return default if value is None else value

    def update(self, values: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            for key, value in values.items():
                if key in DEFAULT_SETTINGS:
                    self._data[key] = value
            tmp = self._path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self._data, indent=2), encoding="utf-8")
            os.replace(tmp, self._path)
            return dict(self._data)
