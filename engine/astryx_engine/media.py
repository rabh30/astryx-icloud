"""Full-size views for the in-app viewer.

Opening a photo or video gives the interface a file it can show: a display copy of a photo (JPEG,
at most 2560 px, made from the copy already on this PC when there is one) or a playable video
(iCloud's medium version). Files live in a small cache in the app's data folder, which is the only
place the interface may read from; the oldest are removed once it passes its size limit.

A Live Photo's motion is opened separately, with the id "<asset id>#live": it is iCloud's playable
version of the clip (the original is often HEVC, which Windows may not play), or the original when
that is all iCloud has.

Work happens in the background: open() answers at once, and media.progress / media.ready /
media.failed events follow.
"""
from __future__ import annotations

import logging
import threading
import time
from pathlib import Path
from typing import Any

from .backends import Backend, BackendError, Resource
from .db import Database
from .events import EventBus

log = logging.getLogger(__name__)

DISPLAY_MAX = 2560
CACHE_LIMIT = 2 * 1024 ** 3
# Originals bigger than this aren't fetched just to look at them.
ORIGINAL_FALLBACK_MAX = 400 * 1024 ** 2
SHOWABLE_VIDEO = (".mp4", ".m4v", ".mov", ".webm")


def _safe(asset_id: str) -> str:
    return "".join(ch for ch in asset_id if ch.isalnum() or ch in "-_")[:80] or "x"


class MediaCache:
    def __init__(self, folder: Path, db: Database, backend_getter, bus: EventBus, limit: int = CACHE_LIMIT) -> None:
        self.folder = folder
        self.db = db
        self._backend = backend_getter
        self.bus = bus
        self.limit = limit
        self._busy: set[str] = set()
        self._lock = threading.Lock()

    # ---- paths -----------------------------------------------------------
    @staticmethod
    def _base(asset_id: str) -> str:
        real, _, part = asset_id.partition("#")
        return _safe(real) + ("-live" if part == "live" else "")

    def _cached(self, asset_id: str) -> Path | None:
        for ext in (".jpg", ".mp4", ".mov", ".m4v", ".webm"):
            p = self.folder / f"{self._base(asset_id)}{ext}"
            if p.is_file():
                return p
        return None

    def local_original(self, asset_id: str) -> Path | None:
        row = self.db.one("SELECT path FROM ledger WHERE source='photo' AND ref=? AND variant='original'", (asset_id,))
        if row and row["path"]:
            p = Path(row["path"])
            if p.is_file():
                return p
        return None

    # ---- public ----------------------------------------------------------
    def open(self, asset_id: str) -> dict[str, Any]:
        real, _, part = asset_id.partition("#")
        row = self.db.one("SELECT kind, subtype, filename, size FROM assets WHERE id=?", (real,))
        if row is None:
            raise BackendError("missing", "This item isn't in your library any more.")
        if part == "live":
            if row["subtype"] != "live":
                raise BackendError("not_live", "This isn't a Live Photo.")
            row = {"kind": "motion"}
            local = None
        else:
            local = self.local_original(asset_id)
        hit = self._cached(asset_id)
        if hit is not None:
            try:
                hit.touch()
            except OSError:
                pass
            return {"state": "ready", "path": str(hit), "kind": row["kind"], "local": str(local) if local else None}
        with self._lock:
            started = asset_id not in self._busy
            self._busy.add(asset_id)
        if started:
            threading.Thread(target=self._work, args=(asset_id, row["kind"], local), name="media", daemon=True).start()
        return {"state": "loading", "kind": row["kind"], "local": str(local) if local else None}

    def clear(self) -> None:
        """Remove every cached view (after signing out, or resetting the library)."""
        if not self.folder.is_dir():
            return
        for p in self.folder.iterdir():
            try:
                p.unlink()
            except OSError:
                pass

    # ---- work ------------------------------------------------------------
    def _work(self, asset_id: str, kind: str, local: Path | None) -> None:
        try:
            self.folder.mkdir(parents=True, exist_ok=True)
            if kind == "photo" and local is not None:
                path = self._display_copy(asset_id, local.read_bytes())
            else:
                path = self._fetch(asset_id, kind)
            self.bus.emit("media.ready", {"id": asset_id, "path": str(path), "kind": kind})
            self._prune(keep=path)
        except BackendError as err:
            log.info("Viewer: couldn't open an item (%s)", err.code)
            self.bus.emit("media.failed", {"id": asset_id, "message": err.message})
        except Exception as err:  # noqa: BLE001
            log.warning("Viewer: couldn't open an item (%s)", type(err).__name__)
            self.bus.emit("media.failed", {"id": asset_id, "message": "Astryx couldn't open this item."})
        finally:
            with self._lock:
                self._busy.discard(asset_id)

    def _pick(self, asset_id: str, kind: str) -> Resource:
        backend: Backend = self._backend()
        real = asset_id.partition("#")[0]
        fresh = backend.refresh_assets([real])
        asset = fresh.get(real)
        if asset is None:
            raise BackendError("missing", "iCloud didn't send this item. It may have been deleted.")
        if kind == "motion":
            if asset.motion is not None and asset.motion.url:
                return asset.motion
            live = asset.resources.get("live")
            if live is not None and live.url and live.size <= ORIGINAL_FALLBACK_MAX:
                return live
            raise BackendError("no_preview", "iCloud has no playable version of this Live Photo's motion.")
        if asset.preview is not None and asset.preview.url:
            return asset.preview
        original = asset.resources.get("original")
        if original is not None and original.url and original.size <= ORIGINAL_FALLBACK_MAX:
            if kind == "photo" or original.filename.lower().endswith(SHOWABLE_VIDEO):
                return original
        raise BackendError("no_preview", "iCloud has no viewable version of this item.")

    def _fetch(self, asset_id: str, kind: str) -> Path:
        backend: Backend = self._backend()
        res = self._pick(asset_id, kind)
        dl = backend.open_resource(asset_id.partition("#")[0], res)
        chunks: list[bytes] = []
        got, last = 0, 0.0
        try:
            for piece in dl.chunks:
                chunks.append(piece)
                got += len(piece)
                now = time.monotonic()
                if now - last > 0.25:
                    last = now
                    self.bus.emit("media.progress", {"id": asset_id, "done": got, "total": dl.total or res.size})
        finally:
            if dl.close:
                dl.close()
        data = b"".join(chunks)
        if kind == "photo":
            return self._display_copy(asset_id, data)
        ext = Path(res.filename).suffix.lower()
        path = self.folder / f"{self._base(asset_id)}{ext if ext in SHOWABLE_VIDEO else '.mp4'}"
        tmp = path.with_suffix(path.suffix + ".part")
        tmp.write_bytes(data)
        tmp.replace(path)
        return path

    def _display_copy(self, asset_id: str, data: bytes) -> Path:
        """A JPEG the interface can show: HEIC and others converted, turned upright, at most 2560 px."""
        import io

        import pillow_heif
        from PIL import Image, ImageOps

        pillow_heif.register_heif_opener()
        try:
            with Image.open(io.BytesIO(data)) as img:
                img = ImageOps.exif_transpose(img)
                img.thumbnail((DISPLAY_MAX, DISPLAY_MAX))
                buf = io.BytesIO()
                img.convert("RGB").save(buf, "JPEG", quality=88)
        except Exception as err:  # noqa: BLE001
            raise BackendError("unreadable", "This photo's format can't be shown here.") from err
        path = self.folder / f"{_safe(asset_id)}.jpg"
        tmp = path.with_suffix(".jpg.part")
        tmp.write_bytes(buf.getvalue())
        tmp.replace(path)
        return path

    def _prune(self, keep: Path | None = None) -> None:
        try:
            files = [p for p in self.folder.iterdir() if p.is_file() and not p.name.endswith(".part")]
        except OSError:
            return
        total = sum(p.stat().st_size for p in files)
        if total <= self.limit:
            return
        for p in sorted(files, key=lambda f: f.stat().st_mtime):
            if total <= self.limit * 0.8:
                break
            if keep is not None and p == keep:
                continue
            try:
                size = p.stat().st_size
                p.unlink()
                total -= size
            except OSError:
                pass
