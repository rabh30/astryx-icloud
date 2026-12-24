"""SQLite storage: the library index, download jobs, and the ledger of files already saved.

One connection is shared behind a lock. SQLite in WAL mode handles this
workload (tens of thousands of rows, a few writes per second) comfortably.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  master_id TEXT,
  filename TEXT NOT NULL,
  kind TEXT NOT NULL,
  subtype TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  extra_size INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  added INTEGER NOT NULL DEFAULT 0,
  ym INTEGER NOT NULL,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  duration REAL NOT NULL DEFAULT 0,
  favorite INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  resources TEXT NOT NULL DEFAULT '{}',
  thumb_url TEXT,
  links_at REAL NOT NULL DEFAULT 0,
  seen_at REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS assets_created ON assets(created DESC);
CREATE INDEX IF NOT EXISTS assets_ym ON assets(ym);
CREATE TABLE IF NOT EXISTS albums (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  parent_id TEXT,
  count INTEGER NOT NULL DEFAULT 0,
  cover_id TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  seen_at REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS album_assets (
  album_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  PRIMARY KEY (album_id, asset_id)
);
CREATE INDEX IF NOT EXISTS album_assets_asset ON album_assets(asset_id);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created REAL NOT NULL,
  started REAL,
  finished REAL,
  status TEXT NOT NULL,
  dest TEXT NOT NULL,
  options TEXT NOT NULL,
  selection TEXT NOT NULL,
  batch_mode TEXT NOT NULL,
  batch_count INTEGER NOT NULL DEFAULT 1,
  current_batch INTEGER NOT NULL DEFAULT 1,
  pause_each INTEGER NOT NULL DEFAULT 0,
  total_items INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  done_items INTEGER NOT NULL DEFAULT 0,
  done_bytes INTEGER NOT NULL DEFAULT 0,
  skipped_items INTEGER NOT NULL DEFAULT 0,
  failed_items INTEGER NOT NULL DEFAULT 0,
  elapsed REAL NOT NULL DEFAULT 0,
  note TEXT
);
CREATE TABLE IF NOT EXISTS job_batches (
  job_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  label TEXT NOT NULL,
  range_label TEXT NOT NULL DEFAULT '',
  items INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  folder TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (job_id, n)
);
CREATE TABLE IF NOT EXISTS job_items (
  job_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  source TEXT NOT NULL,
  ref TEXT NOT NULL,
  variant TEXT NOT NULL,
  batch INTEGER NOT NULL,
  rel_path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  PRIMARY KEY (job_id, seq)
);
CREATE INDEX IF NOT EXISTS job_items_batch ON job_items(job_id, batch, status);
CREATE TABLE IF NOT EXISTS ledger (
  source TEXT NOT NULL,
  ref TEXT NOT NULL,
  variant TEXT NOT NULL,
  path TEXT NOT NULL,
  size INTEGER NOT NULL,
  done_at REAL NOT NULL,
  PRIMARY KEY (source, ref, variant)
);
"""


class Database:
    def __init__(self, path: Path | str) -> None:
        self._conn = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None, timeout=30)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.execute("PRAGMA foreign_keys=OFF")
            self._conn.executescript(SCHEMA)
            cols = {r[1] for r in self._conn.execute("PRAGMA table_info(assets)")}
            if "shared" not in cols:
                # Photos from albums other people share: shown in that album only, never in your Library.
                self._conn.execute("ALTER TABLE assets ADD COLUMN shared INTEGER NOT NULL DEFAULT 0")
            if "twin" not in cols:
                # Another copy of something in Hidden (same original, its own record): kept out of view.
                self._conn.execute("ALTER TABLE assets ADD COLUMN twin INTEGER NOT NULL DEFAULT 0")
            self.set_kv("schema_version", SCHEMA_VERSION)

    # ---- plumbing ------------------------------------------------------
    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            self._conn.execute("BEGIN")
            try:
                yield self._conn
            except BaseException:
                self._conn.execute("ROLLBACK")
                raise
            else:
                self._conn.execute("COMMIT")

    def query(self, sql: str, params: Iterable[Any] = ()) -> list[sqlite3.Row]:
        with self._lock:
            return self._conn.execute(sql, tuple(params)).fetchall()

    def one(self, sql: str, params: Iterable[Any] = ()) -> sqlite3.Row | None:
        with self._lock:
            return self._conn.execute(sql, tuple(params)).fetchone()

    def scalar(self, sql: str, params: Iterable[Any] = (), default: Any = None) -> Any:
        row = self.one(sql, params)
        return default if row is None or row[0] is None else row[0]

    def execute(self, sql: str, params: Iterable[Any] = ()) -> None:
        with self._lock:
            self._conn.execute(sql, tuple(params))

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ---- key/value -----------------------------------------------------
    def get_kv(self, key: str, default: Any = None) -> Any:
        raw = self.scalar("SELECT value FROM kv WHERE key=?", (key,))
        if raw is None:
            return default
        try:
            return json.loads(raw)
        except ValueError:
            return default

    def set_kv(self, key: str, value: Any) -> None:
        self.execute("INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                     (key, json.dumps(value)))

    # ---- wiping --------------------------------------------------------
    def clear_library(self) -> None:
        with self.tx() as c:
            c.execute("DELETE FROM assets")
            c.execute("DELETE FROM albums")
            c.execute("DELETE FROM album_assets")
            c.execute("DELETE FROM kv WHERE key LIKE 'library.%' OR key LIKE 'album.synced.%'")


def now() -> float:
    return time.time()
