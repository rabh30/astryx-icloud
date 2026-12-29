"""Count-only check of how Hidden items relate to what shows elsewhere. Read-only.

Prints numbers only: no file names, ids, dates or anything else from the library.
Run:  engine\\.venv\\Scripts\\python -I scripts\\check-hidden.py
"""
import json
import os
import sqlite3
import time
from pathlib import Path

import sys
db = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(os.environ.get("LOCALAPPDATA", "")) / "Astryx" / "library.db"
c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
c.row_factory = sqlite3.Row
one = lambda q, *p: c.execute(q, p).fetchone()[0]  # noqa: E731
cols = {r[1] for r in c.execute("PRAGMA table_info(assets)")}
twin = "AND twin=0" if "twin" in cols else ""
vis = f"hidden=0 {twin} AND deleted=0 AND shared=0"


def checksum(raw):
    try:
        return (json.loads(raw or "{}").get("original") or {}).get("checksum")
    except ValueError:
        return None


print("twin column:", "twin" in cols)
print("items:", one("SELECT COUNT(*) FROM assets"))
print("hidden (marked):", one("SELECT COUNT(*) FROM assets WHERE hidden=1"),
      " of them videos:", one("SELECT COUNT(*) FROM assets WHERE hidden=1 AND kind='video'"))
print("copies kept out:", one("SELECT COUNT(*) FROM assets WHERE twin=1") if "twin" in cols else "-")
row = c.execute("SELECT id, count FROM albums WHERE kind='smart' AND name='Hidden'").fetchone()
print("Hidden album known:", bool(row), " iCloud says:", row["count"] if row else "-",
      " members stored:", one("SELECT COUNT(*) FROM album_assets WHERE album_id=?", row["id"]) if row else "-")
for k in ("library.lastSync", "library.lastFull"):
    v = c.execute("SELECT value FROM kv WHERE key=?", (k,)).fetchone()
    try:
        print(k, "minutes ago:", round((time.time() - float(json.loads(v[0]))) / 60) if v else "never")
    except Exception:  # noqa: BLE001
        print(k, "unreadable")
print("visible videos:", one(f"SELECT COUNT(*) FROM assets WHERE {vis} AND kind='video'"))

hid = c.execute("SELECT master_id, filename, size, created, duration, width, height, resources FROM assets WHERE hidden=1").fetchall()
keys = {
    "same master": lambda r: r["master_id"],
    "same file name": lambda r: (r["filename"] or "").lower(),
    "same size": lambda r: r["size"] or None,
    "same date": lambda r: r["created"] or None,
    "same size+date": lambda r: (r["size"], r["created"]) if r["size"] else None,
    "same name+size": lambda r: ((r["filename"] or "").lower(), r["size"]) if r["size"] else None,
    "same length+size": lambda r: (round(r["duration"] or 0), r["size"]) if r["size"] else None,
    "same contents": lambda r: checksum(r["resources"]),
    "same w/h+date": lambda r: (r["width"], r["height"], r["created"]) if r["created"] else None,
}
sets = {name: {f(r) for r in hid} - {None, ""} for name, f in keys.items()}
shown = c.execute(f"SELECT master_id, filename, size, created, duration, width, height, resources FROM assets "
                  f"WHERE {vis} AND kind='video'").fetchall()
print("visible videos that match a hidden item by:")
for name, f in keys.items():
    print(f"  {name}: {sum(1 for r in shown if f(r) in sets[name])}")
