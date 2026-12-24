"""The engine's public methods. Each is callable from the app as ``"group.name"``."""

from __future__ import annotations

import logging
import threading
import time
from pathlib import Path
from typing import Any

from . import __version__
from .backends import Backend, BackendError
from .config import AppPaths, Settings
from .db import Database
from .downloader import JobManager
from .events import EventBus
from .library import LibraryIndex, ThumbCache
from .media import MediaCache
from .remove import Remover
from .planner import Planner
from .system import disk_info

log = logging.getLogger(__name__)


class Engine:
    def __init__(self, paths: AppPaths, demo: bool = False, backend: Backend | None = None) -> None:
        self.paths = paths
        self.demo = demo
        self.bus = EventBus()
        self.settings = Settings(paths.settings)
        self.db = Database(paths.db)
        self._backend = backend or self._make_backend()
        self._auth_lock = threading.Lock()
        self.signed_in = False
        getter = lambda: self._backend  # noqa: E731
        if hasattr(self._backend, "master_of"):
            self._backend.master_of = lambda aid: self.db.scalar("SELECT master_id FROM assets WHERE id=?", (aid,))
        self.index = LibraryIndex(self.db, getter, self.bus)
        if not demo and not self.db.get_kv("fix.videoDurationMs"):
            # Before 1.4.0 iCloud's millisecond video lengths were saved as seconds (a 44 s clip showed
            # as 12 hours). Put the saved ones right once; new reads store seconds.
            self.db.execute("UPDATE assets SET duration = duration / 1000.0 WHERE kind='video' AND duration > 0")
            self.db.set_kv("fix.videoDurationMs", True)
        self.thumbs = ThumbCache(paths.thumbs, self.db, getter, self.bus, self.index)
        self.media = MediaCache(paths.media, self.db, getter, self.bus)
        self.planner = Planner(self.db, self.index, getter)
        self.remover = Remover(self.db, self.planner, getter, self.bus)
        self.jobs = JobManager(self.db, self.settings, self.bus, self.index, self.planner, getter)
        # Files deleted or moved on this PC since last time are no longer "on this PC".
        threading.Thread(target=self.index.check_on_pc, name="check-on-pc", daemon=True).start()
        self.methods = {
            "app.hello": self.hello,
            "auth.restore": self.auth_restore,
            "auth.signIn": self.auth_sign_in,
            "auth.verify2fa": self.auth_verify,
            "auth.resend2fa": self.auth_resend,
            "auth.signOut": self.auth_sign_out,
            "library.sync": self.library_sync,
            "library.cancelSync": self.library_cancel,
            "library.summary": lambda: self.index.summary(),
            "library.scopeInfo": lambda scope="library": self.index.scope_info(scope),
            "library.checkOnPc": lambda: {"missing": self.index.check_on_pc()},
            "library.refreshScope": self.library_refresh_scope,
            "library.timeline": self.library_timeline,
            "library.assets": self.library_assets,
            "library.ids": self.library_ids,
            "library.status": lambda: self.index.status_all(),
            "library.albums": lambda: self.index.albums(),
            "thumbs.request": self.thumbs_request,
            "media.open": self.media_open,
            "drive.list": self.drive_list,
            "extras.summary": self.extras_summary,
            "plan.preview": self.plan_preview,
            "photos.deletePreview": self.delete_preview,
            "photos.delete": self.delete_start,
            "jobs.start": self.jobs_start,
            "jobs.list": lambda: self.jobs.list(),
            "jobs.get": lambda id: self.jobs.snapshot(id),
            "jobs.batches": lambda id: self.jobs.batches(id),
            "jobs.failures": lambda id: self.jobs.failures(id),
            "jobs.pause": lambda id: self.jobs.pause(id),
            "jobs.resume": lambda id: self.jobs.resume(id),
            "jobs.cancel": lambda id: self.jobs.cancel(id),
            "jobs.retryFailed": lambda id: self.jobs.retry_failed(id),
            "jobs.setPauseEach": lambda id, on: self.jobs.set_pause_each(id, bool(on)),
            "jobs.remove": lambda id: self.jobs.remove(id),
            "jobs.exportReport": lambda id, path: self.jobs.report_csv(id, path),
            "settings.get": lambda: self.settings.all(),
            "settings.set": self.settings_set,
            "system.disk": lambda path="": disk_info(path),
            "system.defaultDestination": self.default_destination,
            "app.resetLibrary": self.reset_library,
        }

    def _make_backend(self) -> Backend:
        if self.demo:
            from .backends.demo import DemoBackend

            return DemoBackend(self.paths.session)
        from .backends.icloud import ICloudBackend

        return ICloudBackend(self.paths.session)

    # ---- app -------------------------------------------------------------
    def hello(self) -> dict[str, Any]:
        return {"version": __version__, "demo": self.demo, "backend": self._backend.name,
                "dataDir": str(self.paths.root), "thumbDir": str(self.paths.thumbs),
                "settings": self.settings.all(), "signedIn": self.signed_in}

    def default_destination(self) -> dict[str, Any]:
        """Pick the non-system drive with the most free space.

        In demo mode downloads stay inside the engine's own data folder.
        """
        import string

        if self.demo:
            path = str(self.paths.root / "Downloads")
            return {**disk_info(path), "path": path}

        best = None
        for letter in string.ascii_uppercase[2:]:
            root = f"{letter}:\\"
            if not Path(root).exists():
                continue
            info = disk_info(root)
            if not info["ok"]:
                continue
            if best is None or info["free"] > best[1]:
                best = (root, info["free"])
        home = Path.home() / "Pictures"
        system_drive = (Path.home().anchor or "C:\\").upper()
        if best and best[0].upper() != system_drive:
            path = str(Path(best[0]) / "iCloud Backup")
        else:
            path = str(home / "iCloud Backup")
        return {**disk_info(path), "path": path}

    def settings_set(self, values: dict[str, Any]) -> dict[str, Any]:
        out = self.settings.update(values)
        self.jobs.apply_settings()
        self.jobs.awake_update()
        self.bus.emit("settings.changed", out)
        return out

    def _stop_reading(self) -> None:
        """Stop anything still writing into the library before it's cleared."""
        self.index.cancel_sync()
        t = self.index._sync_thread
        if t and t.is_alive():
            t.join(timeout=30)
        if self.remover.running:
            raise BackendError("busy", "Wait until Astryx has finished moving items to Recently Deleted.")

    def reset_library(self) -> dict[str, Any]:
        self._stop_reading()
        self.db.clear_library()
        self.media.clear()
        return {"ok": True}

    # ---- auth ------------------------------------------------------------
    def _signed(self, result) -> dict[str, Any]:
        self.signed_in = result.status == "signedIn"
        out = {"status": result.status, "delivery": result.delivery, "account": result.account}
        if self.signed_in:
            self.db.set_kv("account", result.account)
        return out

    def auth_restore(self) -> dict[str, Any]:
        with self._auth_lock:
            try:
                return self._signed(self._backend.restore())
            except BackendError as err:
                log.info("Session restore failed: %s", err.message)
                return {"status": "signedOut", "account": self.db.get_kv("account", {}), "reason": err.message}

    def auth_sign_in(self, appleId: str, password: str) -> dict[str, Any]:  # noqa: N803 - JSON field names
        with self._auth_lock:
            return self._signed(self._backend.sign_in(appleId, password))

    def auth_verify(self, code: str) -> dict[str, Any]:
        with self._auth_lock:
            return self._signed(self._backend.verify_2fa(code))

    def auth_resend(self) -> dict[str, Any]:
        with self._auth_lock:
            return self._signed(self._backend.resend_2fa())

    def auth_sign_out(self, forget: bool = True) -> dict[str, Any]:
        for job in self.jobs.list():
            if job["status"] in ("running", "queued"):
                self.jobs.pause(job["id"])
        self._backend.sign_out()
        self.signed_in = False
        if forget:
            self._stop_reading()
            self.db.clear_library()
            self.media.clear()
            self.db.set_kv("account", {})
        return {"status": "signedOut"}

    # ---- library ---------------------------------------------------------
    def _need_auth(self) -> None:
        if not self.signed_in:
            raise BackendError("signed_out", "Sign in to your Apple ID first.")

    def delete_preview(self, selection: dict[str, Any], freeUp: bool = False) -> dict[str, Any]:  # noqa: N803
        return self.remover.preview(selection, freeUp)

    def delete_start(self, selection: dict[str, Any], freeUp: bool = False) -> dict[str, Any]:  # noqa: N803
        self._need_auth()
        return self.remover.start(selection, freeUp)

    def library_sync(self, mode: str = "full") -> dict[str, Any]:
        self._need_auth()
        return self.index.start_sync(mode)

    def library_refresh_scope(self, scope: str = "library") -> dict[str, Any]:
        self._need_auth()
        return self.index.refresh_scope(scope)

    def library_cancel(self) -> dict[str, Any]:
        self.index.cancel_sync()
        return {"ok": True}

    def library_timeline(self, scope: str = "library", kind: str = "all", search: str = "",
                         fresh: bool = False, order: str = "desc", sort: str = "date") -> dict[str, Any]:
        return self.index.timeline(scope, kind, search, fresh, order, sort)

    def library_assets(self, scope: str = "library", kind: str = "all", offset: int = 0, limit: int = 300,
                       search: str = "", fresh: bool = False, order: str = "desc", sort: str = "date") -> dict[str, Any]:
        return self.index.assets(scope, kind, offset, min(int(limit), 2000), search=search, fresh=fresh, order=order,
                                 sort=sort)

    def library_ids(self, scope: str = "library", kind: str = "all", year: int | None = None,
                    ym: int | None = None, fresh: bool = False, search: str = "") -> list[str]:
        """Every asset id in a scope, as filtered on screen; the interface uses it to turn a month,
        a year or a filtered view into single picks."""
        return self.index.asset_ids(scope, kind, year, ym, fresh, search)

    def thumbs_request(self, ids: list[str], drop: list[str] | None = None) -> dict[str, Any]:
        """Previews for tiles on screen now (front of the line); `drop` lists tiles scrolled away."""
        if not self.signed_in:
            return {"ready": {}}
        return {"ready": self.thumbs.request(ids, drop)}

    def media_open(self, id: str) -> dict[str, Any]:  # noqa: A002 - JSON field name
        """A file the viewer can show for this photo or video; see media.py."""
        self._need_auth()
        return self.media.open(id)

    # ---- drive & extras ----------------------------------------------------
    def drive_list(self, path: str = "", refresh: bool = False) -> dict[str, Any]:
        self._need_auth()
        entries = self.planner.drive_list(path, refresh)
        return {"path": path, "items": [
            {"id": e.id, "name": e.name, "path": e.path, "isFolder": e.is_folder, "size": e.size,
             "modified": e.modified, "ext": e.ext} for e in entries]}

    def extras_summary(self) -> dict[str, Any]:
        self._need_auth()
        out: dict[str, Any] = {"contacts": None, "calendars": [], "reminders": [], "errors": []}
        try:
            out["contacts"] = len(self._backend.contacts())
        except BackendError as err:
            out["errors"].append({"what": "contacts", "message": err.message})
        try:
            out["calendars"] = self._backend.calendars()
        except BackendError as err:
            out["errors"].append({"what": "calendars", "message": err.message})
        try:
            out["reminders"] = self._backend.reminder_lists()
        except BackendError as err:
            out["errors"].append({"what": "reminders", "message": err.message})
        return out

    # ---- planning & jobs -------------------------------------------------
    def plan_preview(self, selection: dict[str, Any], options: dict[str, Any], dest: str = "",
                     checkExisting: bool = False) -> dict[str, Any]:  # noqa: N803
        started = time.monotonic()
        plan = self.planner.build(selection, options, dest if checkExisting and dest else None)
        out = plan.summary()
        out["disk"] = disk_info(dest) if dest else None
        out["ms"] = round((time.monotonic() - started) * 1000)
        return out

    def jobs_start(self, selection: dict[str, Any], options: dict[str, Any], dest: str, title: str) -> dict[str, Any]:
        self._need_auth()
        self.settings.update({"destination": dest})
        return self.jobs.create(selection, options, dest, title)

    def shutdown(self) -> None:
        self.jobs.shutdown()
        self.db.close()
