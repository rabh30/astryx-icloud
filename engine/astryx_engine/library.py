"""The local index of the iCloud Photos library, and the thumbnail cache.

Indexing reads metadata only (names, dates, sizes, album membership), so the
app can browse, select and plan 40,000 items without downloading them.
"""

from __future__ import annotations

import json
from collections import deque
from concurrent.futures import ThreadPoolExecutor, as_completed
import logging
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from .backends import Asset, Backend, BackendError, Resource
from .db import Database
from .events import EventBus

log = logging.getLogger(__name__)

# Smart albums whose membership we can work out from the asset itself.
DERIVED_SMART = {"Videos", "Live"}
SPECIAL_SCOPES = {"Hidden": "hidden", "Recently Deleted": "deleted"}
# What shows outside Hidden and Recently Deleted. "twin": another copy of something in Hidden.
VISIBLE = "hidden=0 AND twin=0 AND deleted=0 AND shared=0"
# The Library's filters. Screenshots also go by Apple's Screenshots album, since the main list
# doesn't say which items are screenshots.
KIND_SQL = {
    "photo": "kind='photo'",  # screenshots are taken out below: they have their own filter
    "video": "kind='video'",
    "live": "subtype='live'",
    "favorite": "(favorite=1 OR id IN (SELECT m.asset_id FROM album_assets m JOIN albums a "
                "ON a.id=m.album_id WHERE a.kind='smart' AND a.name='Favorites'))",
    "screenshot": "(subtype='screenshot' OR id IN (SELECT m.asset_id FROM album_assets m JOIN albums a "
                  "ON a.id=m.album_id WHERE a.kind='smart' AND a.name='Screenshots'))",
    "noalbum": "id NOT IN (SELECT m.asset_id FROM album_assets m JOIN albums a ON a.id=m.album_id "
               "WHERE a.kind='user')",
}
KIND_SQL["photo"] = f"(kind='photo' AND NOT {KIND_SQL['screenshot']})"
# An asset counts as "on this PC" once its original has been saved by Astryx.
ON_PC = "id IN (SELECT ref FROM ledger WHERE source='photo' AND variant='original')"


def ym_of(ts: int) -> int:
    d = datetime.fromtimestamp(ts) if ts > 0 else datetime(1970, 1, 1)
    return d.year * 100 + d.month


def resources_json(asset: Asset) -> str:
    return json.dumps({k: {"filename": r.filename, "size": r.size, "url": r.url, "checksum": r.checksum}
                       for k, r in asset.resources.items()})


def _checksum(raw: str | None) -> str | None:
    """The original file's content fingerprint, the same for every copy of the same file."""
    try:
        return (json.loads(raw or "{}").get("original") or {}).get("checksum") or None
    except (ValueError, AttributeError):
        return None


def resources_from(raw: str | None) -> dict[str, Resource]:
    out: dict[str, Resource] = {}
    for key, value in json.loads(raw or "{}").items():
        out[key] = Resource(key, value.get("filename", ""), int(value.get("size") or 0), value.get("url"),
                            value.get("checksum"))
    return out


# A full read (which also notices deletions) at least this often; quick checks in between.
FULL_EVERY = 7 * 86400
# The quick check stops after this many known items in a row...
QUICK_STOP_AFTER = 100
# ...and hands over to a full read when this much is new.
QUICK_MAX_NEW = 3000


class LibraryIndex:
    def __init__(self, db: Database, backend_getter, bus: EventBus) -> None:
        self.db = db
        self._backend = backend_getter
        self.bus = bus
        self._sync_thread: threading.Thread | None = None
        self._cancel = threading.Event()
        self.state: dict[str, Any] = {"running": False, "phase": "idle", "done": 0, "total": 0, "error": None}
        self._album_busy: set[str] = set()
        self._album_lock = threading.Lock()
        try:
            self.mark_twins()
        except Exception as err:  # noqa: BLE001
            log.warning("Couldn't check for copies of hidden items (%s)", type(err).__name__)

    @property
    def backend(self) -> Backend:
        return self._backend()

    # ---- indexing ------------------------------------------------------
    def start_sync(self, mode: str = "full") -> dict[str, Any]:
        """Read the library from iCloud.

        "full" lists everything, which also notices deletions and album changes. "quick" lists the
        most recently added items only, stops once it reaches items it already knows, and falls back
        to a full read when the totals don't add up (something was deleted, or more is new than a
        quick look should take on). "auto" is quick, unless there's been no full read for a week.
        """
        if self._sync_thread and self._sync_thread.is_alive():
            return self.state
        if mode == "auto":
            last_full = self.db.get_kv("library.lastFull") or self.db.get_kv("library.lastSync")
            mode = "quick" if last_full and time.time() - last_full < FULL_EVERY else "full"
        if mode not in ("quick", "full"):
            mode = "full"
        self._cancel.clear()
        self.state = {"running": True, "phase": "starting", "done": 0, "total": 0, "error": None, "mode": mode}
        self._sync_thread = threading.Thread(target=self._sync, name="library-sync", daemon=True)
        self._sync_thread.start()
        return self.state

    def cancel_sync(self) -> None:
        self._cancel.set()

    def _quick(self, backend: Backend, started: float) -> bool:
        """The quick check. True when it settled things; False when a full read is needed."""
        try:
            recent = backend.iter_recent()
            total = backend.count_library()
        except NotImplementedError:
            return False
        known = self.db.scalar("SELECT COUNT(*) FROM assets WHERE hidden=0 AND deleted=0 AND shared=0") or 0
        self._progress("library", 0, total, force=True)
        new: list[Asset] = []
        run = scanned = 0
        try:
            for asset in recent:
                if self._cancel.is_set():
                    raise InterruptedError
                scanned += 1
                if self.db.scalar("SELECT 1 FROM assets WHERE id=?", (asset.id,)):
                    run += 1
                    if run >= QUICK_STOP_AFTER:
                        break
                    continue
                run = 0
                new.append(asset)
                if len(new) > QUICK_MAX_NEW:
                    log.info("Quick check found more than %d new items; reading everything", QUICK_MAX_NEW)
                    return False
                self._progress("library", known + len(new), total)
        except NotImplementedError:
            return False
        if new:
            self._upsert(new, started)
            # New favourites belong in Favorites straight away, not only after its next refresh.
            fav = self.db.scalar("SELECT id FROM albums WHERE kind='smart' AND name='Favorites'")
            if fav:
                with self.db.tx() as c:
                    c.executemany("INSERT OR IGNORE INTO album_assets(album_id, asset_id) VALUES(?,?)",
                                  [(fav, a.id) for a in new if a.favorite])
            self._derive_smart(started)
        now_known = self.db.scalar("SELECT COUNT(*) FROM assets WHERE hidden=0 AND deleted=0 AND shared=0") or 0
        if now_known != total:
            log.info("Quick check: %d items here, %d in iCloud; reading everything", now_known, total)
            return False
        log.info("Quick check: %d new, %d looked at", len(new), scanned)
        self.db.set_kv("library.lastSync", time.time())
        self.state = {"running": False, "phase": "done", "done": total, "total": total, "error": None,
                      "mode": "quick", "found": len(new)}
        self.bus.emit("library.sync", dict(self.state))
        if new:
            self.bus.emit("library.changed", {})
        return True

    def _progress(self, phase: str, done: int, total: int, force: bool = False) -> None:
        self.state.update({"phase": phase, "done": done, "total": total})
        data = dict(self.state)
        if force:
            self.bus.emit("library.sync", data)
        else:
            self.bus.emit_throttled("library.sync", data, every=0.3)

    def _sync(self) -> None:
        started = time.time()
        try:
            backend = self.backend
            # Hidden and Recently Deleted first, every time: iCloud's recently-added list (the quick
            # check) includes hidden items, so the marks must be right before anything is shown, and
            # must not depend on a long full read finishing.
            self._refresh_marks()
            if self.state.get("mode") == "quick":
                if self._quick(backend, started):
                    self._repair_marks_once()
                    return
                self.state["mode"] = "full"
            total = backend.count_library()
            self._progress("library", 0, total, force=True)
            buf: list[Asset] = []
            done = 0
            for asset in backend.iter_library():
                if self._cancel.is_set():
                    raise InterruptedError
                buf.append(asset)
                if len(buf) >= 400:
                    self._upsert(buf, started)
                    done += len(buf)
                    buf.clear()
                    self._progress("library", done, max(total, done))
            if buf:
                self._upsert(buf, started)
                done += len(buf)
            self._progress("library", done, max(total, done), force=True)

            albums = backend.list_albums()
            self._progress("albums", 0, len(albums), force=True)
            with self.db.tx() as c:
                for sort, album in enumerate(albums):
                    c.execute(
                        "INSERT INTO albums(id,name,kind,parent_id,count,sort,seen_at) VALUES(?,?,?,?,?,?,?) "
                        "ON CONFLICT(id) DO UPDATE SET name=excluded.name, kind=excluded.kind, "
                        "parent_id=excluded.parent_id, count=excluded.count, sort=excluded.sort, seen_at=excluded.seen_at",
                        (album.id, album.name, album.kind, album.parent_id, album.count, sort, started))
            special_members: dict[str, set[str]] = {}
            for n, album in enumerate(albums):
                if self._cancel.is_set():
                    raise InterruptedError
                self._progress("albums", n, len(albums))
                if album.kind == "smart" and album.name in DERIVED_SMART:
                    continue
                special = SPECIAL_SCOPES.get(album.name) if album.kind == "smart" else None
                members: list[str] = []
                extra: list[Asset] = []
                try:
                    for asset in backend.iter_album(album.id):
                        members.append(asset.id)
                        if album.kind == "shared":
                            extra.append(asset)
                        elif special:
                            if special == "hidden":
                                asset.hidden = True
                            else:
                                asset.deleted = True
                            extra.append(asset)
                except BackendError as err:
                    log.warning("Skipping an album (%s)", err.code)
                    if special:
                        # Couldn't read Hidden or Recently Deleted this time: keep what we had, rather
                        # than letting the sweep below drop those items.
                        self.db.execute(f"UPDATE assets SET seen_at=? WHERE {special}=1", (started,))
                    continue
                if extra:
                    self._upsert(extra, started, shared=album.kind == "shared")
                if special:
                    special_members[special] = set(members)
                with self.db.tx() as c:
                    c.execute("DELETE FROM album_assets WHERE album_id=?", (album.id,))
                    c.executemany("INSERT OR IGNORE INTO album_assets(album_id, asset_id) VALUES(?,?)",
                                  [(album.id, m) for m in members])
                    cover = members[0] if members else None
                    c.execute("UPDATE albums SET count=?, cover_id=? WHERE id=?", (len(members), cover, album.id))
            self._apply_marks(special_members)
            self._derive_smart(started)

            with self.db.tx() as c:
                c.execute("DELETE FROM assets WHERE seen_at < ?", (started,))
                c.execute("DELETE FROM albums WHERE seen_at < ?", (started,))
                c.execute("DELETE FROM album_assets WHERE album_id NOT IN (SELECT id FROM albums)")
                c.execute("DELETE FROM album_assets WHERE asset_id NOT IN (SELECT id FROM assets)")
            self.db.set_kv("library.lastSync", time.time())
            self.db.set_kv("library.lastFull", time.time())
            self.state = {"running": False, "phase": "done", "done": done, "total": done, "error": None,
                          "mode": "full"}
            self.db.set_kv("library.marksFixed", 1)
            self.bus.emit("library.sync", dict(self.state))
            self.bus.emit("library.changed", {})
        except InterruptedError:
            self.state = {"running": False, "phase": "cancelled", "done": 0, "total": 0, "error": None}
            self.bus.emit("library.sync", dict(self.state))
        except BackendError as err:
            self.state = {"running": False, "phase": "error", "done": 0, "total": 0,
                          "error": {"code": err.code, "message": err.message}}
            self.bus.emit("library.sync", dict(self.state))
        except Exception as err:  # noqa: BLE001
            log.exception("Library sync failed")
            self.state = {"running": False, "phase": "error", "done": 0, "total": 0,
                          "error": {"code": "unexpected",
                                    "message": "Astryx couldn't finish reading your library. Try Check again in a minute."}}
            self.bus.emit("library.sync", dict(self.state))

    def check_on_pc(self) -> int:
        """Forget saved files that are no longer on disk (deleted, moved, or on a drive that's gone),
        so they show as not on this PC and are offered again. Returns how many were missing."""
        from pathlib import Path

        rows = self.db.query("SELECT rowid, path, size FROM ledger")
        gone = []
        mounted: dict[str, bool] = {}
        for r in rows:
            anchor = Path(r["path"]).anchor
            if anchor not in mounted:
                mounted[anchor] = bool(anchor) and Path(anchor).exists()
            if not mounted[anchor]:
                continue  # an external drive that isn't plugged in right now: not proof of anything
            try:
                if Path(r["path"]).stat().st_size != int(r["size"] or 0) and int(r["size"] or 0) > 0:
                    gone.append(r["rowid"])
            except OSError:
                gone.append(r["rowid"])
        if gone:
            with self.db.tx() as c:
                c.executemany("DELETE FROM ledger WHERE rowid=?", [(i,) for i in gone])
            log.info("%d saved files are no longer on this PC", len(gone))
            self.bus.emit("library.changed", {})
        return len(gone)

    def _apply_marks(self, members: dict[str, set[str]]) -> None:
        """Make the Hidden and Recently Deleted marks match those two lists exactly (for each list
        that was read): restored and unhidden items lose the mark, and nothing else has it."""
        with self.db.tx() as c:
            for flag in ("hidden", "deleted"):
                if flag not in members:
                    continue
                ids = members[flag]
                marked = {r[0] for r in c.execute(f"SELECT id FROM assets WHERE {flag}=1").fetchall()}
                c.executemany(f"UPDATE assets SET {flag}=0 WHERE id=?", [(i,) for i in marked - ids])
                c.executemany(f"UPDATE assets SET {flag}=1 WHERE id=?", [(i,) for i in ids - marked])

    def _refresh_marks(self) -> None:
        for scope in ("hidden", "deleted"):
            if self._cancel.is_set():
                raise InterruptedError
            album = self._album_for(scope)
            if album is None:
                continue  # never read yet: the full read below reads them
            with self._album_lock:
                if album["id"] in self._album_busy:
                    continue
                self._album_busy.add(album["id"])
            self._refresh_album(scope, dict(album))

    def _repair_marks_once(self) -> None:
        """1.10.1 to 1.11.0 cleared Hidden marks wrongly. Read Hidden and Recently Deleted again, once."""
        if self.db.get_kv("library.marksFixed"):
            return
        for scope in ("hidden", "deleted"):
            album = self._album_for(scope)
            if album is None:
                continue
            with self._album_lock:
                self._album_busy.add(album["id"])
            self._refresh_album(scope, dict(album))
        self.db.set_kv("library.marksFixed", 1)

    # ---- one category at a time -------------------------------------------
    def _album_for(self, scope: str) -> Any:
        if scope.startswith("album:"):
            row = self.db.one("SELECT id, name, kind FROM albums WHERE id=?", (scope[6:],))
        elif scope in ("hidden", "deleted"):
            name = "Hidden" if scope == "hidden" else "Recently Deleted"
            row = self.db.one("SELECT id, name, kind FROM albums WHERE kind='smart' AND name=?", (name,))
        else:
            row = None
        return row

    def scope_info(self, scope: str) -> dict[str, Any]:
        """Item count, size and when this category was last read from iCloud."""
        where, params = self._scope_sql(scope)
        r = self.db.one(f"SELECT COUNT(*) n, COALESCE(SUM(size+extra_size),0) b FROM assets WHERE {where}", params)
        album = self._album_for(scope)
        whole = max(self.db.get_kv("library.lastFull") or 0, 0)
        if album is not None and album["kind"] == "smart" and album["name"] in DERIVED_SMART:
            album = None  # Videos and Live Photos are worked out from the library itself
        if album is None:
            synced = self.db.get_kv("library.lastSync")
            busy = bool(self.state.get("running"))
        else:
            # A full read covers every album too; whichever happened last counts.
            synced = max(self.db.get_kv(f"album.synced.{album['id']}") or 0, whole) or None
            busy = album["id"] in self._album_busy or bool(self.state.get("running"))
        return {"count": r["n"], "bytes": r["b"], "syncedAt": synced, "running": busy}

    def refresh_scope(self, scope: str) -> dict[str, Any]:
        """Bring one category up to date. The library itself gets the quick check."""
        album = self._album_for(scope)
        if album is not None and album["kind"] == "smart" and album["name"] in DERIVED_SMART:
            album = None  # Videos and Live Photos: checking the library brings them up to date
        if album is None:
            self.start_sync("quick")
            return self.scope_info(scope)
        with self._album_lock:
            if album["id"] in self._album_busy:
                return self.scope_info(scope)
            self._album_busy.add(album["id"])
        threading.Thread(target=self._refresh_album, args=(scope, dict(album)), name="album-sync", daemon=True).start()
        self.bus.emit("scope.sync", {"scope": scope, "running": True})
        return self.scope_info(scope)

    def _refresh_album(self, scope: str, album: dict[str, Any]) -> None:
        started = time.time()
        error = None
        added = 0
        try:
            backend = self.backend
            special = SPECIAL_SCOPES.get(album["name"]) if album["kind"] == "smart" else None
            members: list[str] = []
            seen: list[Asset] = []
            for asset in backend.iter_album(album["id"]):
                members.append(asset.id)
                if special == "hidden":
                    asset.hidden = True
                elif special == "deleted":
                    asset.deleted = True
                seen.append(asset)
                if len(seen) >= 400:
                    added += self._count_new(seen)
                    # Other people's photos are kept for their album only, never your Library.
                    self._upsert(seen, started, shared=album["kind"] == "shared")
                    seen.clear()
                    self.bus.emit_throttled("scope.sync", {"scope": scope, "running": True, "done": len(members)}, every=0.4)
            if seen:
                added += self._count_new(seen)
                self._upsert(seen, started, shared=album["kind"] == "shared")
            ids = set(members)
            with self.db.tx() as c:
                if special == "hidden":
                    # Unhidden on another device: back in the main library.
                    stale = [r[0] for r in c.execute("SELECT id FROM assets WHERE hidden=1").fetchall() if r[0] not in ids]
                    c.executemany("UPDATE assets SET hidden=0 WHERE id=?", [(i,) for i in stale])
                elif special == "deleted":
                    # Gone from Recently Deleted: erased, or put back (the next library check finds those again).
                    stale = [r[0] for r in c.execute("SELECT id FROM assets WHERE deleted=1").fetchall() if r[0] not in ids]
                    c.executemany("DELETE FROM assets WHERE id=?", [(i,) for i in stale])
                    c.executemany("DELETE FROM album_assets WHERE asset_id=?", [(i,) for i in stale])
                elif album["kind"] == "smart" and album["name"] == "Favorites":
                    c.execute("UPDATE assets SET favorite=0 WHERE favorite=1")
                    c.executemany("UPDATE assets SET favorite=1 WHERE id=?", [(i,) for i in ids])
                if not (album["kind"] == "smart" and album["name"] in DERIVED_SMART):
                    c.execute("DELETE FROM album_assets WHERE album_id=?", (album["id"],))
                    c.executemany("INSERT OR IGNORE INTO album_assets(album_id, asset_id) VALUES(?,?)",
                                  [(album["id"], m) for m in members])
                    c.execute("UPDATE albums SET count=?, cover_id=? WHERE id=?",
                              (len(members), members[0] if members else None, album["id"]))
            self._derive_smart(started)
            self.db.set_kv(f"album.synced.{album['id']}", time.time())
            log.info("Category refreshed: %d items, %d new", len(members), added)
        except BackendError as err:
            error = err.message
            log.warning("Category refresh failed (%s)", err.code)
        except Exception as err:  # noqa: BLE001
            error = "Astryx couldn't read this from iCloud. Try again in a minute."
            log.warning("Category refresh failed (%s)", type(err).__name__)
        finally:
            with self._album_lock:
                self._album_busy.discard(album["id"])
            self.bus.emit("library.changed", {})
            self.bus.emit("scope.sync", {"scope": scope, "running": False, "error": error, "found": added})

    def _count_new(self, assets: list[Asset]) -> int:
        n = 0
        for a in assets:
            if not self.db.scalar("SELECT 1 FROM assets WHERE id=?", (a.id,)):
                n += 1
        return n

    def mark_twins(self) -> int:
        """Keep every copy of a hidden item out of view, not only the one in Hidden.

        iCloud can hold the same photo more than once (a duplicate, or an import of the same
        file): each copy has its own record, and hiding one leaves the others in the library.
        A copy is the same original (same master record), or the same file name, size and date."""
        cols = "id, master_id, filename, size, created, resources"
        hidden = self.db.query(f"SELECT {cols} FROM assets WHERE hidden=1")
        masters = {r["master_id"] for r in hidden if r["master_id"]}
        keys = {(str(r["filename"] or "").lower(), r["size"], r["created"]) for r in hidden if r["size"]}
        sums = {s for s in (_checksum(r["resources"]) for r in hidden) if s}
        twins: list[str] = []
        if hidden:
            for r in self.db.query(f"SELECT {cols} FROM assets WHERE hidden=0"):
                if (r["master_id"] and r["master_id"] in masters) or \
                        (r["size"] and (str(r["filename"] or "").lower(), r["size"], r["created"]) in keys) or \
                        (sums and _checksum(r["resources"]) in sums):
                    twins.append(r["id"])
        with self.db.tx() as c:
            c.execute("UPDATE assets SET twin=0 WHERE twin=1")
            c.executemany("UPDATE assets SET twin=1 WHERE id=?", [(i,) for i in twins])
        if twins:
            log.info("%d copies of hidden items kept out of view", len(twins))
        return len(twins)

    def _derive_smart(self, started: float) -> None:
        self.mark_twins()
        rows = self.db.query("SELECT id, name FROM albums WHERE kind='smart' AND name IN ('Videos','Live')")
        with self.db.tx() as c:
            for row in rows:
                cond = "kind='video'" if row["name"] == "Videos" else "subtype='live'"
                c.execute("DELETE FROM album_assets WHERE album_id=?", (row["id"],))
                c.execute(f"INSERT INTO album_assets(album_id, asset_id) SELECT ?, id FROM assets "
                          f"WHERE {cond} AND {VISIBLE}", (row["id"],))
                count = c.execute("SELECT COUNT(*) FROM album_assets WHERE album_id=?", (row["id"],)).fetchone()[0]
                cover = c.execute(f"SELECT id FROM assets WHERE {cond} AND {VISIBLE} "
                                  f"ORDER BY created DESC LIMIT 1").fetchone()
                c.execute("UPDATE albums SET count=?, cover_id=? WHERE id=?",
                          (count, cover[0] if cover else None, row["id"]))

    def _upsert(self, assets: list[Asset], seen: float, shared: bool = False) -> None:
        """Hidden and Recently Deleted marks are only ever added here. Only reading those two lists
        themselves clears them (iCloud's other lists can include hidden items)."""
        now = time.time()
        rows = []
        for a in assets:
            extra = sum(r.size for k, r in a.resources.items() if k != "original")
            rows.append((a.id, a.master_id, a.filename, a.kind, a.subtype, a.size, extra, a.created, a.added,
                         ym_of(a.created), a.width, a.height, a.duration, int(a.favorite), int(a.hidden),
                         int(a.deleted), resources_json(a), a.thumb_url, now, seen, int(shared)))
        # Something that is in your own library is never "shared only", whichever list saw it first.
        flags = ("hidden=MAX(assets.hidden, excluded.hidden), deleted=MAX(assets.deleted, excluded.deleted), "
                 "shared=MIN(assets.shared, excluded.shared),")
        with self.db.tx() as c:
            c.executemany(
                "INSERT INTO assets(id,master_id,filename,kind,subtype,size,extra_size,created,added,ym,width,height,"
                "duration,favorite,hidden,deleted,resources,thumb_url,links_at,seen_at,shared) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET "
                "master_id=excluded.master_id, filename=excluded.filename, kind=excluded.kind, subtype=excluded.subtype,"
                "size=excluded.size, extra_size=excluded.extra_size, created=excluded.created, added=excluded.added,"
                "ym=excluded.ym, width=excluded.width, height=excluded.height, duration=excluded.duration,"
                "favorite=excluded.favorite, " + flags + " resources=excluded.resources,"
                "thumb_url=excluded.thumb_url, links_at=excluded.links_at, seen_at=excluded.seen_at",
                rows)

    def update_links(self, assets: dict[str, Asset]) -> None:
        now = time.time()
        with self.db.tx() as c:
            c.executemany("UPDATE assets SET resources=?, thumb_url=?, links_at=? WHERE id=?",
                          [(resources_json(a), a.thumb_url, now, aid) for aid, a in assets.items()])

    # ---- reading -------------------------------------------------------
    def summary(self) -> dict[str, Any]:
        base = f"FROM assets WHERE {VISIBLE}"
        totals = self.db.one(f"SELECT COUNT(*) n, COALESCE(SUM(size+extra_size),0) b, "
                             f"SUM(kind='photo') p, SUM(kind='video') v, SUM(subtype='live') l, "
                             f"SUM({KIND_SQL['screenshot']}) s {base}")
        years: dict[int, dict[str, Any]] = {}
        for row in self.db.query(f"SELECT ym, COUNT(*) n, SUM(size+extra_size) b, SUM(kind='video') v, "
                                 f"MIN(id) sample {base} GROUP BY ym ORDER BY ym DESC"):
            y = row["ym"] // 100
            entry = years.setdefault(y, {"year": y, "count": 0, "bytes": 0, "videos": 0, "months": []})
            entry["count"] += row["n"]
            entry["bytes"] += row["b"] or 0
            entry["videos"] += row["v"] or 0
            entry["months"].append({"ym": row["ym"], "month": row["ym"] % 100, "count": row["n"],
                                    "bytes": row["b"] or 0})
        for y, entry in years.items():
            covers = self.db.query(f"SELECT id {base} AND ym/100=? ORDER BY favorite DESC, created DESC LIMIT 4", (y,))
            entry["covers"] = [r["id"] for r in covers]
        hidden = self.db.one("SELECT COUNT(*) n, COALESCE(SUM(size+extra_size),0) b FROM assets WHERE hidden=1 AND deleted=0")
        deleted = self.db.one("SELECT COUNT(*) n, COALESCE(SUM(size+extra_size),0) b FROM assets WHERE deleted=1")
        return {
            "count": totals["n"] or 0, "bytes": totals["b"] or 0,
            "photos": totals["p"] or 0, "videos": totals["v"] or 0,
            "live": totals["l"] or 0, "screenshots": totals["s"] or 0,
            "years": [years[y] for y in sorted(years, reverse=True)],
            "hidden": {"count": hidden["n"], "bytes": hidden["b"]},
            "deleted": {"count": deleted["n"], "bytes": deleted["b"]},
            "lastSync": self.db.get_kv("library.lastSync"),
            "fresh": self.fresh_summary(),
            "sync": dict(self.state),
        }

    def _scope_sql(self, scope: str, kind: str = "all", year: int | None = None, ym: int | None = None,
                   search: str = "", fresh: bool = False) -> tuple[str, list[Any]]:
        where: list[str] = []
        if fresh:
            where.append(f"NOT ({ON_PC})")
        params: list[Any] = []
        if scope.startswith("album:"):
            where.append("id IN (SELECT asset_id FROM album_assets WHERE album_id=?)")
            params.append(scope[6:])
            album = self.db.one("SELECT name, kind FROM albums WHERE id=?", (scope[6:],))
            if album and album["kind"] == "shared":
                where.append("deleted=0")
            elif not (album and album["kind"] == "smart" and album["name"] in SPECIAL_SCOPES):
                where.append(VISIBLE)
        elif scope == "hidden":
            where.append("hidden=1 AND deleted=0")  # deleted ones are in Recently Deleted only, as in Photos
        elif scope == "deleted":
            where.append("deleted=1")
        else:
            where.append(VISIBLE)
        # kind is one filter or a comma-separated mix ("video,favorite"): an item shows when it
        # matches any of them.
        parts = [KIND_SQL[k] for k in dict.fromkeys(str(kind or "all").split(",")) if k in KIND_SQL]
        if parts:
            where.append("(" + " OR ".join(parts) + ")")
        if year:
            where.append("ym/100=?")
            params.append(year)
        if ym:
            where.append("ym=?")
            params.append(ym)
        if search:
            where.append("filename LIKE ?")
            params.append(f"%{search}%")
        return " AND ".join(where) or "1=1", params

    def timeline(self, scope: str = "library", kind: str = "all", search: str = "",
                 fresh: bool = False, order: str = "desc", sort: str = "date") -> dict[str, Any]:
        """Months with photos. order "asc" is oldest first, as the grid shows them (newest at the bottom).
        sort "size" gives one section, biggest first, instead of months."""
        where, params = self._scope_sql(scope, kind, search=search, fresh=fresh)
        if sort in ("size", "size-asc"):
            r = self.db.one(f"SELECT COUNT(*) n, SUM(size+extra_size) b, SUM({ON_PC}) d FROM assets WHERE {where}", params)
            sections = [{"ym": 0, "count": r["n"], "bytes": r["b"] or 0, "onPc": r["d"] or 0}] if r and r["n"] else []
            return {"sections": sections, "count": r["n"] if r else 0, "bytes": (r["b"] or 0) if r else 0}
        direction = "ASC" if order == "asc" else "DESC"
        rows = self.db.query(f"SELECT ym, COUNT(*) n, SUM(size+extra_size) b, SUM({ON_PC}) d FROM assets "
                             f"WHERE {where} GROUP BY ym ORDER BY ym {direction}", params)
        sections = [{"ym": r["ym"], "count": r["n"], "bytes": r["b"] or 0, "onPc": r["d"] or 0} for r in rows]
        return {"sections": sections, "count": sum(s["count"] for s in sections),
                "bytes": sum(s["bytes"] for s in sections)}

    def assets(self, scope: str = "library", kind: str = "all", offset: int = 0, limit: int = 300,
               year: int | None = None, ym: int | None = None, search: str = "",
               fresh: bool = False, order: str = "desc", sort: str = "date") -> dict[str, Any]:
        where, params = self._scope_sql(scope, kind, year, ym, search, fresh)
        if sort in ("size", "size-asc"):
            sort = "(size+extra_size) ASC, id" if sort == "size-asc" else "(size+extra_size) DESC, id"
        else:
            sort = "created ASC, id ASC" if order == "asc" else "created DESC, id"
        rows = self.db.query(
            f"SELECT id, filename, kind, subtype, size, extra_size, created, ym, width, height, duration, favorite, "
            f"deleted, added FROM assets WHERE {where} ORDER BY {sort} LIMIT ? OFFSET ?",
            [*params, limit, offset])
        return {"offset": offset, "items": [asset_row(r) for r in rows]}

    def asset_ids(self, scope: str, kind: str = "all", year: int | None = None, ym: int | None = None,
                  fresh: bool = False, search: str = "") -> list[str]:
        where, params = self._scope_sql(scope, kind, year, ym, search=search, fresh=fresh)
        return [r[0] for r in self.db.query(f"SELECT id FROM assets WHERE {where}", params)]

    def status_all(self) -> dict[str, list[str]]:
        """Where each asset stands: on this PC, waiting in a download, or failed in one.

        Assets with no entry have never been downloaded by Astryx."""
        done = [r[0] for r in self.db.query(f"SELECT id FROM assets WHERE {ON_PC}")]
        # Waiting: in a download that hasn't finished. Failed: failed in any download
        # still in History, until a later one saves it (then it's in the ledger).
        rows = self.db.query(
            "SELECT i.ref, i.status, j.status AS job FROM job_items i JOIN jobs j ON j.id=i.job_id "
            "WHERE i.source='photo' AND i.variant='original' AND i.status IN ('pending','failed') "
            "AND j.status != 'cancelled'")
        done_set = set(done)
        queued = sorted({r["ref"] for r in rows if r["status"] == "pending" and r["job"] != "done"} - done_set)
        failed = sorted({r["ref"] for r in rows if r["status"] == "failed"} - done_set - set(queued))
        return {"done": done, "queued": queued, "failed": failed}

    def fresh_summary(self) -> dict[str, Any]:
        """Library items not yet on this PC, and when Astryx last saved a photo."""
        row = self.db.one(f"SELECT COUNT(*) n, COALESCE(SUM(size+extra_size),0) b FROM assets "
                          f"WHERE {VISIBLE} AND NOT ({ON_PC})")
        last = self.db.one("SELECT MAX(done_at) t, COUNT(*) n FROM ledger WHERE source='photo' AND variant='original'")
        return {"count": row["n"] or 0, "bytes": row["b"] or 0, "lastDownload": last["t"],
                "everDownloaded": bool(last["n"])}

    def albums(self) -> list[dict[str, Any]]:
        # Counted from what's here, by the same rule the album's page uses, so the sidebar and the
        # page always agree. (iCloud's own number is kept as "icloud": it can be stale or include
        # items already deleted.)
        special = ",".join(f"'{n}'" for n in SPECIAL_SCOPES)
        visible = f"(a.kind='smart' AND a.name IN ({special})) OR (s.hidden=0 AND s.twin=0 AND s.deleted=0)"
        rows = self.db.query("SELECT a.id, a.name, a.kind, a.count AS icloud, a.cover_id, "
                             "(SELECT COUNT(*) FROM album_assets m JOIN assets s ON s.id=m.asset_id "
                             f" WHERE m.album_id=a.id AND ({visible})) AS n, "
                             "(SELECT COALESCE(SUM(s.size+s.extra_size),0) FROM album_assets m "
                             f" JOIN assets s ON s.id=m.asset_id WHERE m.album_id=a.id AND ({visible})) AS bytes, "
                             "(SELECT m.asset_id FROM album_assets m JOIN assets s ON s.id=m.asset_id "
                             f" WHERE m.album_id=a.id AND ({visible}) ORDER BY s.created DESC LIMIT 1) AS cover "
                             "FROM albums a ORDER BY a.sort")
        return [{"id": r["id"], "name": r["name"], "kind": r["kind"], "count": r["n"], "icloud": r["icloud"],
                 "cover": r["cover"] or r["cover_id"], "bytes": r["bytes"]} for r in rows]


def asset_row(r: Any) -> dict[str, Any]:
    return {"id": r["id"], "name": r["filename"], "kind": r["kind"], "subtype": r["subtype"],
            "size": r["size"] + r["extra_size"], "created": r["created"], "ym": r["ym"],
            "w": r["width"], "h": r["height"], "duration": r["duration"], "fav": bool(r["favorite"]),
            "deleted": bool(r["deleted"]), "added": r["added"]}


class ThumbCache:
    """Fetches small previews in the background and keeps them on disk.

    What's on screen comes first: each request goes to the front of the line, in the order the
    tiles appeared, and tiles that scroll away are dropped from the line. Work happens in batches:
    stale links for up to BATCH items are renewed with one request to iCloud, then the previews
    download side by side.
    """

    BATCH = 48
    # Links younger than this are tried as they are; older ones are renewed in bulk first.
    FRESH_LINKS = 20 * 60
    QUEUE_MAX = 4000

    def __init__(self, folder: Path, db: Database, backend_getter, bus: EventBus, index: LibraryIndex,
                 workers: int = 3, downloads: int = 16) -> None:
        self.folder = folder
        self.db = db
        self._backend = backend_getter
        self.bus = bus
        self.index = index
        self._line: deque[str] = deque()  # front = wanted most
        self._queued: set[str] = set()
        self._busy: set[str] = set()
        self._cond = threading.Condition()
        self._pool = ThreadPoolExecutor(max_workers=downloads, thread_name_prefix="thumb-get")
        self._ready: list[dict[str, str]] = []
        self._ready_lock = threading.Lock()
        self._ready_event = threading.Event()
        for n in range(workers):
            threading.Thread(target=self._worker, name=f"thumb-{n}", daemon=True).start()
        threading.Thread(target=self._flusher, name="thumb-flush", daemon=True).start()

    def path_for(self, asset_id: str) -> Path:
        safe = "".join(ch for ch in asset_id if ch.isalnum() or ch in "-_")[:80] or "x"
        return self.folder / safe[:2] / f"{safe}.jpg"

    def request(self, ids: list[str], drop: list[str] | None = None) -> dict[str, str]:
        """Previews on disk now; the rest join the front of the line. `drop`: tiles no longer on screen."""
        found: dict[str, str] = {}
        wanted: list[str] = []
        for aid in ids[:600]:
            p = self.path_for(aid)
            if p.exists():
                found[aid] = str(p)
            else:
                wanted.append(aid)
        with self._cond:
            for aid in drop or ():
                self._queued.discard(aid)  # left in the deque; skipped when reached
            for aid in reversed(wanted):
                if aid in self._busy:
                    continue
                self._line.appendleft(aid)
                self._queued.add(aid)
            while len(self._line) > self.QUEUE_MAX:
                self._queued.discard(self._line.pop())
            self._cond.notify_all()
        return found

    def _take(self) -> list[str]:
        with self._cond:
            while True:
                batch: list[str] = []
                while self._line and len(batch) < self.BATCH:
                    aid = self._line.popleft()
                    if aid in self._queued:
                        self._queued.discard(aid)
                        self._busy.add(aid)
                        batch.append(aid)
                if batch:
                    return batch
                self._cond.wait()

    def _worker(self) -> None:
        while True:
            batch = self._take()
            try:
                self._fetch_batch(batch)
            except Exception as err:  # noqa: BLE001
                log.warning("Previews: a batch of %d failed (%s)", len(batch), type(err).__name__)
            finally:
                with self._cond:
                    self._busy.difference_update(batch)

    def _fetch_batch(self, batch: list[str]) -> None:
        backend = self._backend()
        marks = ",".join("?" * len(batch))
        rows = {r["id"]: r for r in self.db.query(
            f"SELECT id, thumb_url, links_at FROM assets WHERE id IN ({marks})", batch)}
        now = time.time()
        stale = [a for a in batch if a not in rows or not rows[a]["thumb_url"]
                 or now - (rows[a]["links_at"] or 0) > self.FRESH_LINKS]
        urls = {a: rows[a]["thumb_url"] for a in batch if a not in stale}
        if stale:
            urls.update(self._renew(backend, stale))
        failed = self._download(backend, urls)
        again = [a for a in failed if a not in stale]  # looked fresh but wasn't
        if again:
            self._download(backend, self._renew(backend, again))

    def _renew(self, backend: Backend, ids: list[str]) -> dict[str, str]:
        try:
            fresh = backend.refresh_assets(ids, thorough=False)
        except BackendError as err:
            log.warning("Previews: couldn't renew links for %d items (%s)", len(ids), err.code)
            return {}
        if fresh:
            self.index.update_links(fresh)
        if len(fresh) < len(ids):
            log.info("Previews: iCloud gave links for %d of %d items", len(fresh), len(ids))
        return {a: x.thumb_url for a, x in fresh.items() if x.thumb_url}

    def _download(self, backend: Backend, urls: dict[str, str]) -> list[str]:
        """Fetch previews side by side; returns the ids that failed."""
        jobs = {self._pool.submit(backend.fetch_thumb, None, aid, url): aid for aid, url in urls.items()}
        failed: list[str] = []
        for job in as_completed(jobs):
            aid = jobs[job]
            try:
                data = job.result()
            except Exception:  # noqa: BLE001
                data = None
            if not data:
                failed.append(aid)
                continue
            path = self.path_for(aid)
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(f".{threading.get_ident()}.part")
            tmp.write_bytes(data)
            tmp.replace(path)
            with self._ready_lock:
                self._ready.append({"id": aid, "path": str(path)})
            self._ready_event.set()
        return failed

    def _flusher(self) -> None:
        while True:
            self._ready_event.wait()
            time.sleep(0.04)  # gather previews that land together into one message
            self._ready_event.clear()
            with self._ready_lock:
                items, self._ready = self._ready, []
            if items:
                self.bus.emit("thumbs.ready", {"items": items})
