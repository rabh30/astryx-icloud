"""Deleting photos, videos and iCloud Drive files from iCloud.

Nothing is erased outright: like deleting on an iPhone, items go to Recently Deleted in iCloud, where
Apple keeps them for 30 days (they can be restored on any device until then). Two ways in:

* plain delete: whatever is selected goes to Recently Deleted.
* free up space: only items whose copy on this PC checks out go. The original must be in the ledger,
  the file must still exist with the size Astryx saved, and that size must match iCloud's. A Live
  Photo also needs its video on this PC. Everything else is left in iCloud and counted, so the person
  sees why.

Items already in Recently Deleted are never touched (Astryx doesn't erase for good).

iCloud Drive works the same way, through the Files app's Recently Deleted. A plain delete moves each
picked file or folder as it is (a folder goes as one item). Free up space looks at every file inside
the picks and moves only the files whose copy on this PC checks out; folders themselves stay.
Logs record counts and error type names only, never file names or paths.
"""
from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any

from .backends.base import Backend, BackendError
from .db import Database
from .events import EventBus
from .library import resources_from

log = logging.getLogger("astryx.remove")
CHUNK = 100  # iCloud takes up to 100 changes per request


class Remover:
    def __init__(self, db: Database, planner: Any, backend_getter, bus: EventBus) -> None:
        self.db = db
        self.planner = planner
        self._backend = backend_getter
        self.bus = bus
        self._lock = threading.Lock()
        self.running = False

    @property
    def backend(self) -> Backend:
        return self._backend()

    # ---- what would go ------------------------------------------------------
    def _candidates(self, selection: dict[str, Any]) -> list[dict[str, Any]]:
        ids = list(self.planner.resolve_asset_ids(selection.get("photos") or {}))
        rows: list[dict[str, Any]] = []
        for start in range(0, len(ids), 900):
            chunk = ids[start:start + 900]
            marks = ",".join("?" * len(chunk))
            rows += [dict(r) for r in self.db.query(
                f"SELECT id, size, extra_size, deleted, shared, resources FROM assets WHERE id IN ({marks})", chunk)]
        return rows

    def _on_pc(self, ids: list[str]) -> dict[tuple[str, str], tuple[str, int]]:
        found: dict[tuple[str, str], tuple[str, int]] = {}
        for start in range(0, len(ids), 900):
            chunk = ids[start:start + 900]
            marks = ",".join("?" * len(chunk))
            for r in self.db.query(f"SELECT ref, variant, path, size FROM ledger WHERE source='photo' "
                                   f"AND variant IN ('original','live','edited') AND ref IN ({marks})", chunk):
                found[(r["ref"], r["variant"])] = (r["path"], int(r["size"]))
        return found

    @staticmethod
    def _file_ok(entry: tuple[str, int] | None, icloud_size: int) -> bool:
        if not entry:
            return False
        path, saved = entry
        try:
            size = Path(path).stat().st_size
        except OSError:
            return False
        return size == saved and (icloud_size <= 0 or size == icloud_size)

    def _drive_check(self, selection: dict[str, Any], free_up: bool, out: dict[str, Any]) -> None:
        entries = (selection.get("drive") or {}).get("items", [])
        if not entries:
            return
        if free_up:
            self.planner.forget_drive()  # compare with iCloud as it is now, not as it was when browsed
        files = self.planner.drive_files(entries)
        out["selected"] += len(files)
        if not free_up:
            # Whole picks go as they are; count and size come from the files inside.
            out["drive"] = [{"path": e["path"], "files": sum(1 for f in files if f[3] == e["path"])} for e in entries]
            out["driveFiles"] = len(files)
            out["bytes"] += sum(f[2] for f in files)
            return
        found: dict[str, tuple[str, int]] = {}
        saved_at: dict[str, float] = {}
        refs = [f[0] for f in files]
        for start in range(0, len(refs), 900):
            chunk = refs[start:start + 900]
            marks = ",".join("?" * len(chunk))
            for r in self.db.query(f"SELECT ref, path, size, done_at FROM ledger WHERE source='drive' AND variant='file' "
                                   f"AND ref IN ({marks})", chunk):
                found[r["ref"]] = (r["path"], int(r["size"]))
                saved_at[r["ref"]] = float(r["done_at"] or 0)
        for ref, path, size, _top, modified in files:
            entry = found.get(ref)
            if entry is None:
                out["notOnPc"] += 1
            elif not self._file_ok(entry, size) or (modified and saved_at.get(ref) and modified > saved_at[ref] + 2):
                # Changed in iCloud after it was downloaded: the PC copy is older.
                out["changed"] += 1
            else:
                out["drive"].append({"path": path, "files": 1})
                out["driveFiles"] += 1
                out["bytes"] += size

    def check(self, selection: dict[str, Any], free_up: bool) -> dict[str, Any]:
        """Sort the selection into what would go and what would stay (and why)."""
        rows = self._candidates(selection)
        others = [r for r in rows if r.get("shared") and not r["deleted"]]
        live_rows = [r for r in rows if not r["deleted"] and not r.get("shared")]
        out: dict[str, Any] = {"selected": len(rows), "alreadyDeleted": len(rows) - len(live_rows) - len(others),
                               "sharedByOthers": len(others),
                               "notOnPc": 0, "changed": 0, "liveMissing": 0, "editsMissing": 0, "ids": [], "bytes": 0,
                               "drive": [], "driveFiles": 0}
        local = self._on_pc([r["id"] for r in live_rows]) if free_up else {}
        for r in live_rows:
            if free_up:
                res = resources_from(r["resources"])
                orig = local.get((r["id"], "original"))
                if orig is None:
                    out["notOnPc"] += 1
                    continue
                if not self._file_ok(orig, res["original"].size if "original" in res else int(r["size"])):
                    out["changed"] += 1
                    continue
                if "live" in res and not self._file_ok(local.get((r["id"], "live")), res["live"].size):
                    out["liveMissing"] += 1
                    continue
                # Edited on the iPhone: the edit lives only in iCloud until its edited copy is here.
                if "edited" in res and not self._file_ok(local.get((r["id"], "edited")), res["edited"].size):
                    out["editsMissing"] += 1
                    continue
            out["ids"].append(r["id"])
            out["bytes"] += int(r["size"] or 0) + int(r["extra_size"] or 0)
        self._drive_check(selection, free_up, out)
        out["photos"] = len(out["ids"])
        out["count"] = out["photos"] + out["driveFiles"]
        return out

    def preview(self, selection: dict[str, Any], free_up: bool) -> dict[str, Any]:
        result = self.check(selection, free_up)
        result.pop("ids")
        result.pop("drive")
        return result

    # ---- doing it -------------------------------------------------------------
    def start(self, selection: dict[str, Any], free_up: bool) -> dict[str, Any]:
        with self._lock:
            if self.running:
                raise BackendError("busy", "Astryx is already moving items to Recently Deleted.")
            plan = self.check(selection, free_up)  # checked again here, right before anything goes
            if not plan["ids"] and not plan["drive"]:
                raise BackendError("nothing", "Nothing in this selection can be deleted."
                                   if not free_up else "None of these are safely on this PC yet.")
            self.running = True
        threading.Thread(target=self._run, args=(plan, free_up), name="astryx-remove", daemon=True).start()
        result = dict(plan)
        result.pop("ids")
        result.pop("drive")
        return result

    def _run(self, plan: dict[str, Any], free_up: bool) -> None:
        ids: list[str] = plan["ids"]
        drive: list[dict[str, Any]] = plan["drive"]
        total = plan["count"]
        done: list[str] = []
        drive_done = 0
        failed = 0
        error = None
        self.bus.emit("delete.progress", {"done": 0, "failed": 0, "total": total})
        try:
            for start in range(0, len(ids), CHUNK):
                chunk = ids[start:start + CHUNK]
                try:
                    ok = self.backend.delete_assets(chunk)
                except BackendError as err:
                    error = err.message
                    log.warning("Delete stopped (%s)", err.code)
                    failed += len(ids) - start
                    break
                except Exception as err:  # noqa: BLE001
                    error = "iCloud didn't accept the change. Try again in a minute."
                    log.warning("Delete stopped (%s)", type(err).__name__)
                    failed += len(ids) - start
                    break
                failed += len(chunk) - len(ok)
                if ok:
                    marks = ",".join("?" * len(ok))
                    self.db.execute(f"UPDATE assets SET deleted=1 WHERE id IN ({marks})", list(ok))
                    done += ok
                self.bus.emit("delete.progress", {"done": len(done), "failed": failed, "total": total})
            if drive and error is None:
                for start in range(0, len(drive), 20):
                    chunk = drive[start:start + 20]
                    try:
                        gone = set(self.backend.drive_trash([d["path"] for d in chunk]))
                    except BackendError as err:
                        error = err.message
                        log.warning("Drive delete stopped (%s)", err.code)
                        failed += sum(d["files"] for d in drive[start:])
                        break
                    except Exception as err:  # noqa: BLE001
                        error = "iCloud didn't accept the change. Try again in a minute."
                        log.warning("Drive delete stopped (%s)", type(err).__name__)
                        failed += sum(d["files"] for d in drive[start:])
                        break
                    for d in chunk:
                        if d["path"] in gone:
                            drive_done += d["files"]
                        else:
                            failed += d["files"]
                    self.bus.emit("delete.progress", {"done": len(done) + drive_done, "failed": failed, "total": total})
            elif drive:
                failed += sum(d["files"] for d in drive)
        finally:
            with self._lock:
                self.running = False
            log.info("Delete finished: %d photos and %d Drive files moved, %d failed", len(done), drive_done, failed)
            if drive:
                self.planner.forget_drive()
                self.bus.emit("drive.changed", {})
            self.bus.emit("library.changed", {})
            self.bus.emit("delete.done", {"deleted": len(done) + drive_done, "failed": failed, "freeUp": free_up,
                                          "bytes": plan["bytes"] if not failed else None, "error": error})
