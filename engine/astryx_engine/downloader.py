"""Download jobs: batches, parallel workers, resume, retries and verification.

Reliability rules
-----------------
* Every file is written to ``name.astryx-part`` and renamed only after its size
  is checked, so a finished-looking file is always a complete file.
* A partial file is resumed from where it stopped when the server allows it.
* Dropped connections retry with growing waits. If Apple asks us to slow down
  (HTTP 503/429), every worker pauses and the number of parallel downloads drops
  for a while.
* Expired download links are refreshed and the file retried, without using up
  one of its attempts.
* Progress is saved to the database, so closing the app (or a crash) loses at
  most the files that were in flight, and those resume from their part files.
"""

from __future__ import annotations

import logging
import os
import random
import threading
import time
import uuid
from collections import deque
from pathlib import Path
from typing import Any

from .backends import Backend, BackendError, ExpiredLinkError, TransientError
from .config import Settings
from .db import Database
from .events import EventBus
from .exporters import contacts_to_vcard, events_to_ics, reminders_to_ics
from .library import LibraryIndex, resources_from
from .pathing import long_path, with_suffix_tag
from .planner import Plan, Planner
from .system import KeepAwake, disk_info

log = logging.getLogger(__name__)

PART_SUFFIX = ".astryx-part"
LINK_MAX_AGE = 40 * 60  # refresh signed links older than this before a batch starts
SPACE_MARGIN = 300 * 1024 * 1024
MAX_WORKERS = 16


class Paused(Exception):
    pass


class RateLimiter:
    """A shared token bucket. ``rate`` in bytes per second; 0 means unlimited."""

    def __init__(self) -> None:
        self.rate = 0.0
        self._allowance = 0.0
        self._last = time.monotonic()
        self._lock = threading.Lock()

    def take(self, n: int) -> None:
        if self.rate <= 0:
            return
        while True:
            with self._lock:
                now = time.monotonic()
                self._allowance = min(self.rate, self._allowance + (now - self._last) * self.rate)
                self._last = now
                if self._allowance >= n or n > self.rate:
                    self._allowance -= n
                    return
                wait = (n - self._allowance) / self.rate
            time.sleep(min(wait, 0.5))


class SpeedMeter:
    def __init__(self, window: float = 5.0) -> None:
        self._window = window
        self._samples: deque[tuple[float, int]] = deque()
        self._lock = threading.Lock()

    def add(self, n: int) -> None:
        with self._lock:
            self._samples.append((time.monotonic(), n))

    def rate(self) -> float:
        now = time.monotonic()
        with self._lock:
            while self._samples and now - self._samples[0][0] > self._window:
                self._samples.popleft()
            if not self._samples:
                return 0.0
            span = max(1.0, now - self._samples[0][0])
            return sum(n for _, n in self._samples) / span


class JobRunner:
    def __init__(self, manager: "JobManager", job_id: str) -> None:
        self.m = manager
        self.id = job_id
        self.thread: threading.Thread | None = None
        self.pause_flag = threading.Event()
        self.cancel_flag = threading.Event()
        self.resume_event = threading.Event()
        self.lock = threading.Lock()
        self.active: dict[int, dict[str, Any]] = {}
        self.speed = SpeedMeter()
        self.history: deque[tuple[float, float]] = deque(maxlen=90)
        self.backoff_until = 0.0
        self.penalty_until = 0.0
        self.penalty = 0
        self.inflight_bytes = 0
        self.recent_errors: deque[dict[str, Any]] = deque(maxlen=20)

    # ---- helpers ---------------------------------------------------------
    @property
    def db(self) -> Database:
        return self.m.db

    @property
    def backend(self) -> Backend:
        return self.m.backend

    def job(self) -> dict[str, Any]:
        row = self.db.one("SELECT * FROM jobs WHERE id=?", (self.id,))
        return dict(row) if row else {}

    def set_status(self, status: str, note: str | None = None) -> None:
        self.db.execute("UPDATE jobs SET status=?, note=? WHERE id=?", (status, note, self.id))
        self.m.emit_progress(self.id, force=True)

    def limit(self) -> int:
        base = int(self.m.settings.get("concurrency") or 6)
        if time.monotonic() < self.penalty_until:
            base = max(2, base - self.penalty)
        return max(1, min(MAX_WORKERS, base))

    # ---- main loop -------------------------------------------------------
    def start(self) -> None:
        self.thread = threading.Thread(target=self.run, name=f"job-{self.id[:6]}", daemon=True)
        self.thread.start()

    def run(self) -> None:
        job = self.job()
        if not job:
            return
        started = time.monotonic()
        prior = job["elapsed"] or 0.0
        self.db.execute("UPDATE jobs SET status='running', note=NULL, started=COALESCE(started, ?) WHERE id=?",
                        (time.time(), self.id))
        try:
            self.m.awake_update()
            self.m.emit_progress(self.id, force=True)
            batch_count = job["batch_count"]
            n = job["current_batch"]
            while n <= batch_count:
                self.db.execute("UPDATE jobs SET current_batch=? WHERE id=?", (n, self.id))
                self._run_batch(n)
                if self.cancel_flag.is_set():
                    raise Paused
                if self.pause_flag.is_set():
                    raise Paused
                n += 1
                if n <= batch_count:
                    self.db.execute("UPDATE jobs SET current_batch=? WHERE id=?", (n, self.id))
                    self.m.bus.emit("job.batchDone", {"id": self.id, "batch": n - 1, "of": batch_count})
                    if self.job().get("pause_each"):
                        self.db.execute("UPDATE jobs SET status='paused', note=? WHERE id=?",
                                        (f"Paused after batch {n - 1} of {batch_count}", self.id))
                        self._wait_for_resume()
            self._finish()
        except Paused:
            if self.cancel_flag.is_set():
                self.db.execute("UPDATE jobs SET status='cancelled', finished=?, note=NULL WHERE id=?",
                                (time.time(), self.id))
                self.m.bus.emit("job.finished", {"id": self.id, "status": "cancelled"})
            else:
                note = self.job().get("note")
                self.db.execute("UPDATE jobs SET status='paused' WHERE id=?", (self.id,))
                if not note:
                    self.db.execute("UPDATE jobs SET note=? WHERE id=?", ("Paused", self.id))
        except Exception as err:  # noqa: BLE001
            log.exception("Job %s stopped", self.id)
            self.db.execute("UPDATE jobs SET status='paused', note=? WHERE id=?",
                            ("Stopped by an unexpected problem. Press Resume to try again.", self.id))
            self.m.bus.emit("job.stopped", {"id": self.id, "title": self.job().get("title")})
        finally:
            elapsed = prior + (time.monotonic() - started)
            self.db.execute("UPDATE jobs SET elapsed=? WHERE id=?", (elapsed, self.id))
            self._sync_counts()
            self.m.runner_stopped(self)

    def _wait_for_resume(self) -> None:
        self.m.emit_progress(self.id, force=True)
        self.m.awake_update()
        self.resume_event.clear()
        while not self.resume_event.wait(0.5):
            if self.cancel_flag.is_set() or self.pause_flag.is_set():
                raise Paused
        self.db.execute("UPDATE jobs SET status='running', note=NULL WHERE id=?", (self.id,))
        self.m.awake_update()
        self.m.emit_progress(self.id, force=True)

    def _finish(self) -> None:
        self._sync_counts()
        job = self.job()
        status = "done"
        note = None
        if job["failed_items"]:
            note = f"{job['failed_items']} file{'s' if job['failed_items'] != 1 else ''} couldn’t be downloaded"
        self.db.execute("UPDATE jobs SET status=?, finished=?, note=? WHERE id=?", (status, time.time(), note, self.id))
        self.m.bus.emit("job.finished", {"id": self.id, "status": status, "failed": job["failed_items"],
                                         "title": job["title"]})

    def _sync_counts(self) -> None:
        """Write the true totals to the jobs row and reset the in-memory deltas, atomically."""
        with self.m._lock:
            row = self.db.one(
                "SELECT SUM(status='done') d, SUM(status='skipped') s, SUM(status='failed') f, "
                "COALESCE(SUM(CASE WHEN status IN ('done','skipped') THEN size ELSE 0 END),0) b "
                "FROM job_items WHERE job_id=?", (self.id,))
            if row:
                self.db.execute("UPDATE jobs SET done_items=?, skipped_items=?, failed_items=?, done_bytes=? WHERE id=?",
                                ((row["d"] or 0) + (row["s"] or 0), row["s"] or 0, row["f"] or 0, row["b"] or 0,
                                 self.id))
            self.m._counters.pop(self.id, None)

    # ---- one batch ---------------------------------------------------------
    def _run_batch(self, n: int) -> None:
        pending = [dict(r) for r in self.db.query(
            "SELECT * FROM job_items WHERE job_id=? AND batch=? AND status='pending' ORDER BY seq", (self.id, n))]
        if not pending:
            return
        job = self.job()
        # Only what still has to come down counts: files already there at full size are skipped.
        need = 0
        for i in pending:
            try:
                if i["size"] and self._target(i).stat().st_size == i["size"]:
                    continue
            except OSError:
                pass
            need += int(i["size"] or 0)
        space = disk_info(job["dest"])
        if need and space["ok"] and space["free"] < need + SPACE_MARGIN:
            self.pause_flag.set()
            short = need + SPACE_MARGIN - space["free"]
            self.db.execute("UPDATE jobs SET note=? WHERE id=?", (
                f"Not enough space on {space['drive'] or 'the drive'}. Free up {fmt_bytes(short)} "
                f"or choose another drive, then press Resume.", self.id))
            self.m.bus.emit("job.attention", {"id": self.id, "reason": "space"})
            raise Paused
        self._refresh_links([i for i in pending if i["source"] == "photo"])
        work: deque[dict[str, Any]] = deque(pending)
        work_lock = threading.Lock()
        running = [0]
        gate = threading.Condition()

        def worker(slot: int) -> None:
            while True:
                if self.pause_flag.is_set() or self.cancel_flag.is_set():
                    return
                with gate:
                    while running[0] >= self.limit():
                        if self.pause_flag.is_set() or self.cancel_flag.is_set():
                            return
                        gate.wait(0.3)
                    with work_lock:
                        if not work:
                            return
                        item = work.popleft()
                    running[0] += 1
                try:
                    self._process(item, slot)
                finally:
                    with gate:
                        running[0] -= 1
                        gate.notify_all()

        threads = [threading.Thread(target=worker, args=(s,), name=f"dl-{s}", daemon=True) for s in range(MAX_WORKERS)]
        for t in threads:
            t.start()
        while any(t.is_alive() for t in threads):
            self.m.emit_progress(self.id)
            time.sleep(0.25)
            self.history.append((time.time(), self.speed.rate()))
        self._sync_counts()
        self.m.emit_progress(self.id, force=True)
        if self.pause_flag.is_set() or self.cancel_flag.is_set():
            raise Paused

    def _refresh_links(self, items: list[dict[str, Any]]) -> None:
        refs = sorted({i["ref"] for i in items})
        if not refs:
            return
        stale = set()
        now = time.time()
        for start in range(0, len(refs), 900):
            chunk = refs[start:start + 900]
            marks = ",".join("?" * len(chunk))
            for row in self.db.query(f"SELECT id, links_at FROM assets WHERE id IN ({marks})", chunk):
                if now - (row["links_at"] or 0) > LINK_MAX_AGE:
                    stale.add(row["id"])
        stale_list = sorted(stale)
        for start in range(0, len(stale_list), 100):
            if self.pause_flag.is_set() or self.cancel_flag.is_set():
                return
            chunk = stale_list[start:start + 100]
            for attempt in range(4):
                try:
                    fresh = self.backend.refresh_assets(chunk)
                    self.m.index.update_links(fresh)
                    break
                except TransientError as err:
                    time.sleep(err.retry_after or 2 ** attempt)
                except BackendError as err:
                    log.warning("Could not refresh links: %s", err.message)
                    break

    # ---- one file --------------------------------------------------------
    def _process(self, item: dict[str, Any], slot: int) -> None:
        retries = int(self.m.settings.get("retries") or 5)
        refreshed = 0
        while True:
            if self.pause_flag.is_set() or self.cancel_flag.is_set():
                return
            wait = self.backoff_until - time.monotonic()
            if wait > 0:
                time.sleep(min(wait, 1.0))
                continue
            try:
                status = self._download(item, slot)
                self._mark(item, status)
                return
            except Paused:
                return
            except ExpiredLinkError:
                refreshed += 1
                if refreshed > 3:
                    self._fail(item, "The download link kept expiring.")
                    return
                if item["source"] == "photo":
                    fresh = self.backend.refresh_assets([item["ref"]])
                    self.m.index.update_links(fresh)
            except TransientError as err:
                item["attempts"] += 1
                if err.code == "throttled":
                    delay = err.retry_after or 30
                    self.backoff_until = time.monotonic() + delay
                    self.penalty = min(self.penalty + 1, 4)
                    self.penalty_until = time.monotonic() + 120
                    self.m.bus.emit("job.throttled", {"id": self.id, "seconds": round(delay)})
                if item["attempts"] > retries:
                    self._fail(item, err.message)
                    return
                self.db.execute("UPDATE job_items SET attempts=? WHERE job_id=? AND seq=?",
                                (item["attempts"], self.id, item["seq"]))
                self.recent_errors.append({"name": Path(item["rel_path"]).name, "message": err.message,
                                           "retrying": True, "at": time.time()})
                time.sleep(min(60, 2 ** item["attempts"]) * (0.7 + random.random() * 0.6))
            except BackendError as err:
                self._fail(item, err.message)
                return
            except OSError as err:
                item["attempts"] += 1
                if item["attempts"] > retries:
                    self._fail(item, f"Couldn’t write the file: {err.strerror or err}")
                    return
                time.sleep(2)

    def _target(self, item: dict[str, Any]) -> Path:
        return Path(self.job_dest) / item["rel_path"]

    def _saved_elsewhere(self, item: dict[str, Any], target: Path, expected: int) -> bool:
        root = Path(self.job_dest).resolve()
        for r in self.db.query("SELECT path FROM ledger WHERE source=? AND ref=? AND variant=?",
                               (item["source"], item["ref"], item["variant"])):
            other = Path(r["path"])
            try:
                if other.resolve() == target.resolve() or root not in other.resolve().parents:
                    continue
                if other.stat().st_size == expected:
                    return True
            except OSError:
                continue
        return False

    @property
    def job_dest(self) -> str:
        if not hasattr(self, "_dest"):
            self._dest = self.job()["dest"]
        return self._dest

    def _download(self, item: dict[str, Any], slot: int) -> str:
        target = self._target(item)
        expected = int(item["size"] or 0)
        if item["source"] == "extra":
            # Contacts, calendars and reminders change all the time and have no size to compare:
            # always write a fresh export.
            target.parent.mkdir(parents=True, exist_ok=True)
            self._write_extra(item, target)
            return "done"
        # Already there? Same size means it's ours (or identical); keep it.
        if target.exists():
            existing = target.stat().st_size
            if expected and existing == expected:
                if self.m.settings.get("skipExisting", True):
                    self._ledger(item, target)
                    return "skipped"
            elif self._ledger_says_ours(item, target):
                return "skipped"
            elif expected:
                # A different file has this name: save ours next to it.
                tag = "".join(ch for ch in item["ref"].split("|")[0] if ch.isalnum())[-6:]
                item["rel_path"] = with_suffix_tag(item["rel_path"], tag)
                self.db.execute("UPDATE job_items SET rel_path=? WHERE job_id=? AND seq=?",
                                (item["rel_path"], self.id, item["seq"]))
                target = self._target(item)
                if target.exists() and target.stat().st_size == expected:
                    return "skipped"
        # Already saved in this folder under another name (layout or batch folders changed, or it
        # was hidden or in Recently Deleted then): don't download a second copy.
        if expected and self._saved_elsewhere(item, target, expected):
            return "skipped"
        target.parent.mkdir(parents=True, exist_ok=True)
        part = Path(str(target) + PART_SUFFIX)
        offset = part.stat().st_size if part.exists() else 0
        if expected and offset >= expected:
            offset = 0
            part.unlink(missing_ok=True)
        download = self._open(item, offset)
        if download.offset != offset:
            offset = 0  # the server ignored our range request: start over
        if expected and download.total and download.total != expected and item["source"] in ("photo", "drive"):
            # Changed in iCloud since it was listed: take the size iCloud sends now.
            expected = download.total
            self.db.execute("UPDATE job_items SET size=? WHERE job_id=? AND seq=?", (expected, self.id, item["seq"]))
            item["size"] = expected
        name = target.name
        mode = "ab" if offset else "wb"
        written = offset
        info = {"name": name, "size": expected or download.total, "done": written, "started": time.monotonic(),
                "rel": item["rel_path"], "ref": item["ref"] if item["source"] == "photo" else None}
        with self.lock:
            self.active[slot] = info
        try:
            with open(long_path(part), mode) as handle:
                for chunk in download.chunks:
                    if self.pause_flag.is_set() or self.cancel_flag.is_set():
                        raise Paused
                    self.m.limiter.take(len(chunk))
                    handle.write(chunk)
                    written += len(chunk)
                    info["done"] = written
                    self.speed.add(len(chunk))
                handle.flush()
                os.fsync(handle.fileno())
        finally:
            download.close()
            with self.lock:
                self.active.pop(slot, None)
        size = os.path.getsize(long_path(part))
        want = expected or download.total
        if want and size != want:
            part.unlink(missing_ok=True)
            raise TransientError("incomplete", f"The file arrived incomplete ({fmt_bytes(size)} of {fmt_bytes(want)}).")
        os.replace(long_path(part), long_path(target))
        if self.m.settings.get("keepDates", True) and item["created"]:
            try:
                os.utime(long_path(target), (item["created"], item["created"]))
            except OSError:
                pass
        if item["source"] == "photo" and item["variant"] == "original" and self.m.settings.get("jpgCopy"):
            self._jpg_copy(target, item["created"])
        if want != item["size"]:
            item["size"] = want
            self.db.execute("UPDATE job_items SET size=? WHERE job_id=? AND seq=?", (want, self.id, item["seq"]))
        self._ledger(item, target)
        return "done"

    def _open(self, item: dict[str, Any], offset: int):
        if item["source"] == "drive":
            entry_id, _, path = item["ref"].partition("|")
            return self.backend.drive_open(entry_id, path)
        row = self.db.one("SELECT resources FROM assets WHERE id=?", (item["ref"],))
        if row is None:
            raise BackendError("missing", "This item is no longer in your iCloud library.")
        res = resources_from(row["resources"]).get(item["variant"])
        if res is None:
            raise BackendError("missing", "This version of the item is no longer available.")
        return self.backend.open_resource(item["ref"], res, offset)

    def _write_extra(self, item: dict[str, Any], target: Path) -> None:
        if item["ref"] == "contacts":
            text = contacts_to_vcard(self.backend.contacts())
        elif item["ref"].startswith("reminders|"):
            guid = item["ref"].split("|", 1)[1]
            lst = next((r for r in self.backend.reminder_lists() if r.get("guid") == guid), {"title": guid})
            text = reminders_to_ics(lst.get("title", guid), self.backend.reminders(guid))
        else:
            guid = item["ref"].split("|", 1)[1]
            cal = next((c for c in self.backend.calendars() if c.get("guid") == guid), {"title": guid})
            text = events_to_ics(cal.get("title", guid), self.backend.calendar_events(guid))
        data = text.encode("utf-8")
        part = Path(str(target) + PART_SUFFIX)
        part.write_bytes(data)
        os.replace(part, target)
        item["size"] = len(data)
        self.db.execute("UPDATE job_items SET size=? WHERE job_id=? AND seq=?", (len(data), self.id, item["seq"]))
        self._ledger(item, target)

    def _jpg_copy(self, target: Path, created: int) -> None:
        if target.suffix.lower() not in (".heic", ".heif"):
            return
        jpg = target.with_suffix(".JPG")
        if jpg.exists():
            return
        try:
            import pillow_heif
            from PIL import Image

            pillow_heif.register_heif_opener()
            with Image.open(target) as img:
                exif = img.info.get("exif")
                img.convert("RGB").save(jpg, "JPEG", quality=92, **({"exif": exif} if exif else {}))
            if created:
                os.utime(jpg, (created, created))
        except Exception as err:  # noqa: BLE001
            log.warning("JPG copy failed for %s: %s", target.name, err)

    # ---- bookkeeping -----------------------------------------------------
    def _ledger_says_ours(self, item: dict[str, Any], target: Path) -> bool:
        row = self.db.one("SELECT path, size FROM ledger WHERE source=? AND ref=? AND variant=?",
                          (item["source"], item["ref"], item["variant"]))
        return bool(row and Path(row["path"]) == target and target.stat().st_size == row["size"])

    def _ledger(self, item: dict[str, Any], target: Path) -> None:
        try:
            size = target.stat().st_size
        except OSError:
            return
        self.db.execute("INSERT INTO ledger(source, ref, variant, path, size, done_at) VALUES(?,?,?,?,?,?) "
                        "ON CONFLICT(source, ref, variant) DO UPDATE SET path=excluded.path, size=excluded.size, "
                        "done_at=excluded.done_at", (item["source"], item["ref"], item["variant"], str(target), size,
                                                     time.time()))

    def _mark(self, item: dict[str, Any], status: str) -> None:
        with self.m._lock:
            self.db.execute("UPDATE job_items SET status=?, error=NULL WHERE job_id=? AND seq=?",
                            (status, self.id, item["seq"]))
            self.m.counters_add(self.id, item["size"], status)
            if item["source"] == "photo" and item["variant"] == "original":
                self.m.asset_changes[item["ref"]] = "done"

    def _fail(self, item: dict[str, Any], message: str) -> None:
        with self.m._lock:
            self.db.execute("UPDATE job_items SET status='failed', error=?, attempts=? WHERE job_id=? AND seq=?",
                            (message, item["attempts"], self.id, item["seq"]))
            self.m.counters_add(self.id, 0, "failed")
            if item["source"] == "photo" and item["variant"] == "original":
                self.m.asset_changes[item["ref"]] = "failed"
        self.recent_errors.append({"name": Path(item["rel_path"]).name, "message": message, "retrying": False,
                                   "at": time.time()})


class JobManager:
    def __init__(self, db: Database, settings: Settings, bus: EventBus, index: LibraryIndex, planner: Planner,
                 backend_getter) -> None:
        self.db = db
        self.settings = settings
        self.bus = bus
        self.index = index
        self.planner = planner
        self._backend = backend_getter
        self.runners: dict[str, JobRunner] = {}
        self._resume_after: set[str] = set()
        self.limiter = RateLimiter()
        self.apply_settings()
        self.awake = KeepAwake()
        self._lock = threading.RLock()
        self._counters: dict[str, dict[str, int]] = {}
        # Photos whose status changed since the last progress event: id -> "done" | "failed".
        self.asset_changes: dict[str, str] = {}
        self._last_emit: dict[str, float] = {}
        # Anything that was running when the app closed waits for the user.
        self.db.execute("UPDATE jobs SET status='paused', note='Paused when Astryx closed. Press Resume to continue.' "
                        "WHERE status IN ('running','queued')")

    @property
    def backend(self) -> Backend:
        return self._backend()

    def apply_settings(self) -> None:
        mbps = float(self.settings.get("speedLimitMbps") or 0)
        self.limiter.rate = mbps * 1_000_000 / 8  # the setting is in megabits per second

    # ---- creating jobs ---------------------------------------------------
    def create(self, selection: dict[str, Any], options: dict[str, Any], dest: str, title: str) -> dict[str, Any]:
        if not dest:
            raise BackendError("no_destination", "Choose where to save your downloads.")
        Path(dest).mkdir(parents=True, exist_ok=True)
        plan: Plan = self.planner.build(selection, options, dest=None)
        if plan.files == 0:
            raise BackendError("empty", "Nothing is selected yet.")
        job_id = uuid.uuid4().hex
        batch_cfg = options.get("batch") or {}
        rows = []
        seq = 0
        for b in plan.batches:
            for u in b.units:
                for it in u.items:
                    seq += 1
                    rows.append((job_id, seq, it.source, it.ref, it.variant, b.n, it.rel_path, it.size, it.created))
        with self.db.tx() as c:
            c.execute("INSERT INTO jobs(id,title,created,status,dest,options,selection,batch_mode,batch_count,"
                      "current_batch,pause_each,total_items,total_bytes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                      (job_id, title, time.time(), "queued", dest, json_dumps(options), json_dumps(selection),
                       batch_cfg.get("mode", "one"), len(plan.batches), 1, int(bool(batch_cfg.get("pauseEach"))),
                       plan.files, plan.bytes))
            c.executemany("INSERT INTO job_batches(job_id,n,label,range_label,items,bytes,folder) VALUES(?,?,?,?,?,?,?)",
                          [(job_id, b.n, b.label, b.range_label, b.items, b.bytes, b.folder) for b in plan.batches])
            c.executemany("INSERT INTO job_items(job_id,seq,source,ref,variant,batch,rel_path,size,created) "
                          "VALUES(?,?,?,?,?,?,?,?,?)", rows)
        self.bus.emit("jobs.changed", {})
        self.kick()
        return self.snapshot(job_id)

    def kick(self) -> None:
        """Start the oldest queued job if nothing is running."""
        with self._lock:
            if any(r.thread and r.thread.is_alive() for r in self.runners.values()):
                return
            row = self.db.one("SELECT id FROM jobs WHERE status='queued' ORDER BY created LIMIT 1")
            if row:
                self._start_runner(row["id"])

    def _start_runner(self, job_id: str) -> None:
        runner = JobRunner(self, job_id)
        self.runners[job_id] = runner
        self._counters.pop(job_id, None)
        runner.start()

    def runner_stopped(self, runner: JobRunner) -> None:
        with self._lock:
            if self.runners.get(runner.id) is runner:
                self.runners.pop(runner.id, None)
            if runner.id in self._resume_after:
                # Resume was pressed while it was still stopping: start it now.
                self._resume_after.discard(runner.id)
                self.db.execute("UPDATE jobs SET status='queued', note=NULL WHERE id=?", (runner.id,))
        self.emit_progress(runner.id, force=True)
        self.bus.emit("jobs.changed", {})
        self.awake_update()
        self.kick()

    def awake_update(self) -> None:
        running = self.db.scalar("SELECT COUNT(*) FROM jobs WHERE status='running'", default=0)
        self.awake.set(bool(running) and bool(self.settings.get("keepAwake", True)))

    # ---- controls --------------------------------------------------------
    def pause(self, job_id: str) -> dict[str, Any]:
        runner = self.runners.get(job_id)
        if runner:
            self.db.execute("UPDATE jobs SET note='Paused' WHERE id=?", (job_id,))
            runner.pause_flag.set()
        else:
            self.db.execute("UPDATE jobs SET status='paused', note='Paused' WHERE id=? AND status='queued'", (job_id,))
        return self.snapshot(job_id)

    def resume(self, job_id: str) -> dict[str, Any]:
        with self._lock:
            runner = self.runners.get(job_id)
            if runner and runner.thread and runner.thread.is_alive() and not runner.pause_flag.is_set():
                runner.resume_event.set()  # waiting after a batch
                return self.snapshot(job_id)
            busy = any(r.thread and r.thread.is_alive() and r.id != job_id for r in self.runners.values())
            if busy:
                self.db.execute("UPDATE jobs SET status='queued', note='Waiting for the current download to finish' "
                                "WHERE id=?", (job_id,))
            else:
                self.db.execute("UPDATE jobs SET status='queued', note=NULL WHERE id=?", (job_id,))
                if runner and runner.thread and runner.thread.is_alive():
                    runner.thread.join(timeout=10)
                if runner and runner.thread and runner.thread.is_alive():
                    # Still finishing a file: it starts again by itself once it has stopped.
                    self.db.execute("UPDATE jobs SET note='Resuming…' WHERE id=?", (job_id,))
                    self._resume_after.add(job_id)
                else:
                    self._start_runner(job_id)
        self.bus.emit("jobs.changed", {})
        return self.snapshot(job_id)

    def cancel(self, job_id: str) -> dict[str, Any]:
        runner = self.runners.get(job_id)
        if runner and runner.thread and runner.thread.is_alive():
            runner.cancel_flag.set()
        else:
            self.db.execute("UPDATE jobs SET status='cancelled', finished=?, note=NULL WHERE id=?",
                            (time.time(), job_id))
            self.bus.emit("jobs.changed", {})
        return self.snapshot(job_id)

    def set_pause_each(self, job_id: str, on: bool) -> dict[str, Any]:
        self.db.execute("UPDATE jobs SET pause_each=? WHERE id=?", (int(on), job_id))
        return self.snapshot(job_id)

    def retry_failed(self, job_id: str) -> dict[str, Any]:
        first = self.db.scalar("SELECT MIN(batch) FROM job_items WHERE job_id=? AND status='failed'", (job_id,))
        if first is None:
            return self.snapshot(job_id)
        self.db.execute("UPDATE job_items SET status='pending', attempts=0, error=NULL WHERE job_id=? AND status='failed'",
                        (job_id,))
        self.db.execute("UPDATE jobs SET current_batch=MIN(current_batch, ?), finished=NULL WHERE id=?",
                        (first, job_id))
        self.db.execute("UPDATE jobs SET current_batch=? WHERE id=? AND status IN ('done','cancelled')", (first, job_id))
        return self.resume(job_id)

    def remove(self, job_id: str) -> None:
        if job_id in self.runners:
            raise BackendError("busy", "Stop this download before removing it.")
        with self.db.tx() as c:
            c.execute("DELETE FROM jobs WHERE id=?", (job_id,))
            c.execute("DELETE FROM job_batches WHERE job_id=?", (job_id,))
            c.execute("DELETE FROM job_items WHERE job_id=?", (job_id,))
        self.bus.emit("jobs.changed", {})

    # ---- reporting -------------------------------------------------------
    def counters_add(self, job_id: str, size: int, status: str) -> None:
        c = self._counters.setdefault(job_id, {"bytes": 0, "done": 0, "failed": 0, "skipped": 0})
        if status in ("done", "skipped"):
            c["bytes"] += size
            c["done"] += 1
            if status == "skipped":
                c["skipped"] += 1
        else:
            c["failed"] += 1

    def emit_progress(self, job_id: str, force: bool = False) -> None:
        now = time.monotonic()
        last = self._last_emit.get(job_id, 0.0)
        if force or now - last >= 0.25:
            self._last_emit[job_id] = now
            self.bus.emit("job.progress", self.snapshot(job_id))
            with self._lock:
                changes, self.asset_changes = self.asset_changes, {}
            if changes:
                self.bus.emit("assets.status", {"changes": changes})

    def snapshot(self, job_id: str) -> dict[str, Any]:
        row = self.db.one("SELECT * FROM jobs WHERE id=?", (job_id,))
        if not row:
            return {"id": job_id, "missing": True}
        job = dict(row)
        runner = self.runners.get(job_id)
        counters = self._counters.get(job_id)
        done_items, done_bytes = job["done_items"], job["done_bytes"]
        failed, skipped = job["failed_items"], job["skipped_items"]
        if counters and runner:
            done_items += counters["done"]
            done_bytes += counters["bytes"]
            failed += counters["failed"]
            skipped += counters["skipped"]
        active: list[dict[str, Any]] = []
        speed = 0.0
        inflight = 0
        if runner:
            with runner.lock:
                for slot, a in sorted(runner.active.items()):
                    elapsed = max(0.2, time.monotonic() - a["started"])
                    active.append({"slot": slot, "name": a["name"], "rel": a["rel"], "size": a["size"],
                                   "done": a["done"], "speed": a["done"] / elapsed, "ref": a.get("ref")})
                    inflight += a["done"]
            speed = runner.speed.rate()
        cur = job["current_batch"]
        batch = self.db.one("SELECT * FROM job_batches WHERE job_id=? AND n=?", (job_id, cur))
        bstats = self.db.one("SELECT COUNT(*) t, SUM(status IN ('done','skipped')) d, SUM(status='failed') f, "
                             "COALESCE(SUM(size),0) tb, COALESCE(SUM(CASE WHEN status IN ('done','skipped') THEN size END),0) db "
                             "FROM job_items WHERE job_id=? AND batch=?", (job_id, cur))
        total_bytes = job["total_bytes"] or 1
        remaining = max(0, total_bytes - done_bytes - inflight)
        eta = remaining / speed if speed > 1024 else None
        return {
            "id": job_id, "title": job["title"], "status": job["status"], "note": job["note"], "dest": job["dest"],
            "created": job["created"], "started": job["started"], "finished": job["finished"],
            "elapsed": job["elapsed"], "batchMode": job["batch_mode"],
            "totalItems": job["total_items"], "totalBytes": job["total_bytes"],
            "doneItems": done_items, "doneBytes": done_bytes + inflight, "failedItems": failed,
            "skippedItems": skipped, "speed": speed, "eta": eta, "active": active,
            "concurrency": int(self.settings.get("concurrency") or 6),
            "effectiveConcurrency": runner.limit() if runner else 0,
            "pauseEach": bool(job["pause_each"]),
            "throttled": bool(runner and runner.backoff_until > time.monotonic()),
            "batch": {
                "n": cur, "count": job["batch_count"], "label": batch["label"] if batch else "",
                "range": batch["range_label"] if batch else "", "items": bstats["t"] if bstats else 0,
                "doneItems": (bstats["d"] or 0) if bstats else 0,
                "bytes": bstats["tb"] if bstats else 0, "doneBytes": ((bstats["db"] or 0) + inflight) if bstats else 0,
            },
            "speedHistory": [round(s) for _, s in runner.history] if runner else [],
            "recentErrors": list(runner.recent_errors) if runner else [],
        }

    def batches(self, job_id: str) -> list[dict[str, Any]]:
        stats = {r["batch"]: r for r in self.db.query(
            "SELECT batch, COUNT(*) t, SUM(status IN ('done','skipped')) d, SUM(status='failed') f "
            "FROM job_items WHERE job_id=? GROUP BY batch", (job_id,))}
        out = []
        for b in self.db.query("SELECT * FROM job_batches WHERE job_id=? ORDER BY n", (job_id,)):
            s = stats.get(b["n"])
            files, done, failed = (s["t"], s["d"] or 0, s["f"] or 0) if s else (0, 0, 0)
            out.append({"n": b["n"], "label": b["label"], "range": b["range_label"], "items": b["items"],
                        "bytes": b["bytes"], "files": files, "doneFiles": done, "failedFiles": failed,
                        "state": "done" if files and done + failed >= files else ("partial" if done else "waiting")})
        return out

    def list(self) -> list[dict[str, Any]]:
        return [self.snapshot(r["id"]) for r in self.db.query("SELECT id FROM jobs ORDER BY created DESC LIMIT 200")]

    def failures(self, job_id: str) -> list[dict[str, Any]]:
        return [{"seq": r["seq"], "path": r["rel_path"], "error": r["error"], "attempts": r["attempts"],
                 "size": r["size"]} for r in self.db.query(
            "SELECT seq, rel_path, error, attempts, size FROM job_items WHERE job_id=? AND status='failed' ORDER BY seq "
            "LIMIT 1000", (job_id,))]

    def report_csv(self, job_id: str, path: str) -> str:
        import csv

        with open(path, "w", newline="", encoding="utf-8") as fh:
            w = csv.writer(fh)
            w.writerow(["Batch", "File", "Source", "Version", "Size (bytes)", "Status", "Problem"])
            for r in self.db.query("SELECT batch, rel_path, source, variant, size, status, error FROM job_items "
                                   "WHERE job_id=? ORDER BY seq", (job_id,)):
                w.writerow([r["batch"], r["rel_path"], r["source"], r["variant"], r["size"], r["status"], r["error"] or ""])
        return path

    def shutdown(self) -> None:
        for runner in list(self.runners.values()):
            runner.pause_flag.set()
            self.db.execute("UPDATE jobs SET note='Paused when Astryx closed. Press Resume to continue.' WHERE id=?",
                            (runner.id,))
        for runner in list(self.runners.values()):
            if runner.thread:
                runner.thread.join(timeout=5)
        self.awake.set(False)


def json_dumps(value: Any) -> str:
    import json

    return json.dumps(value, separators=(",", ":"))


def fmt_bytes(n: float) -> str:
    for unit in ("bytes", "KB", "MB", "GB", "TB"):
        if abs(n) < 1000 or unit == "TB":
            return f"{n:.0f} {unit}" if unit in ("bytes", "KB") else f"{n:.1f} {unit}"
        n /= 1000
    return f"{n:.1f} TB"
