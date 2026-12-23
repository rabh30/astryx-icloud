"""Turns a selection into a download plan: every file, where it goes, and which batch it's in.

Batching works on "units": one photo with its Live Photo video and edited copy
is one unit, so a batch never splits a photo from its video.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from .backends import Backend, DriveEntry
from .db import Database
from .library import LibraryIndex, resources_from
from .pathing import month_label, photo_folder, safe_name, short_month, with_suffix_tag

MAX_BATCHES_LISTED = 2000


@dataclass
class PlanItem:
    source: str  # photo | drive | extra
    ref: str
    variant: str
    rel_path: str
    size: int
    created: int


@dataclass
class Unit:
    key: str
    created: int
    ym: int
    group: str  # photos | other
    items: list[PlanItem] = field(default_factory=list)

    @property
    def bytes(self) -> int:
        return sum(i.size for i in self.items)


@dataclass
class Batch:
    n: int
    label: str
    range_label: str
    units: list[Unit] = field(default_factory=list)
    folder: str = ""

    @property
    def items(self) -> int:
        return len(self.units)

    @property
    def bytes(self) -> int:
        return sum(u.bytes for u in self.units)

    def as_dict(self) -> dict[str, Any]:
        return {"n": self.n, "label": self.label, "range": self.range_label, "items": self.items,
                "bytes": self.bytes, "folder": self.folder}


@dataclass
class Plan:
    batches: list[Batch]
    units: int
    files: int
    bytes: int
    have_units: int = 0
    have_bytes: int = 0
    warnings: list[str] = field(default_factory=list)

    def summary(self, dest: str | None = None) -> dict[str, Any]:
        out = {
            "units": self.units, "files": self.files, "bytes": self.bytes,
            "haveUnits": self.have_units, "haveBytes": self.have_bytes,
            "batchCount": len(self.batches),
            "batches": [b.as_dict() for b in self.batches[:MAX_BATCHES_LISTED]],
            "warnings": self.warnings,
        }
        return out


def span_label(a: int, b: int) -> str:
    """Month range, always written oldest first: "Nov – Dec 2026", "Dec 2025 – Jan 2026"."""
    lo, hi = min(a, b), max(a, b)
    if lo == hi:
        return short_month(lo)
    if lo // 100 == hi // 100:
        return f"{short_month(lo).split()[0]} – {short_month(hi)}"
    return f"{short_month(lo)} – {short_month(hi)}"


class Planner:
    def __init__(self, db: Database, index: LibraryIndex, backend_getter) -> None:
        self.db = db
        self.index = index
        self._backend = backend_getter
        self._drive_cache: dict[str, list[DriveEntry]] = {}

    @property
    def backend(self) -> Backend:
        return self._backend()

    # ---- selection -> units ----------------------------------------------
    def resolve_asset_ids(self, photos: dict[str, Any]) -> set[str]:
        ids: set[str] = set()
        kind = photos.get("kind", "all")
        if photos.get("all"):
            ids.update(self.index.asset_ids("library", kind))
        if photos.get("fresh"):
            # "New since last download": everything in the library Astryx hasn't saved yet.
            ids.update(self.index.asset_ids("library", kind, fresh=True))
        for year in photos.get("years", []):
            ids.update(self.index.asset_ids("library", kind, year=int(year)))
        for ym in photos.get("months", []):
            ids.update(self.index.asset_ids("library", kind, ym=int(ym)))
        for album in photos.get("albums", []):
            ids.update(self.index.asset_ids(f"album:{album}", kind))
        if photos.get("hidden"):
            ids.update(self.index.asset_ids("hidden"))
        if photos.get("deleted"):
            ids.update(self.index.asset_ids("deleted"))
        ids.update(photos.get("assets", []))
        return ids

    def _photo_units(self, ids: set[str], photos: dict[str, Any], options: dict[str, Any]) -> list[Unit]:
        if not ids:
            return []
        layout = options.get("layout", "year-month")
        want_live = options.get("livePhotos", True)
        want_edited = options.get("editedVersions", False)
        chosen_albums = set(photos.get("albums", []))
        album_names = {r["id"]: (r["name"], r["kind"]) for r in self.db.query("SELECT id, name, kind FROM albums")}
        membership: dict[str, str] = {}
        if layout == "album":
            for row in self.db.query("SELECT album_id, asset_id FROM album_assets"):
                if row["asset_id"] not in ids:
                    continue
                name, kind = album_names.get(row["album_id"], ("", ""))
                if row["album_id"] in chosen_albums or (kind == "user" and row["asset_id"] not in membership):
                    if kind in ("user", "shared") or row["album_id"] in chosen_albums:
                        membership[row["asset_id"]] = name
        units: list[Unit] = []
        id_list = list(ids)
        for start in range(0, len(id_list), 900):
            chunk = id_list[start:start + 900]
            marks = ",".join("?" * len(chunk))
            for row in self.db.query(f"SELECT id, filename, created, ym, hidden, deleted, resources, size "
                                     f"FROM assets WHERE id IN ({marks})", chunk):
                special = "hidden" if row["hidden"] else ("deleted" if row["deleted"] else None)
                folder = photo_folder(layout, row["created"], membership.get(row["id"]), special)
                unit = Unit(key=f"p:{row['id']}", created=row["created"], ym=row["ym"], group="photos")
                res = resources_from(row["resources"])
                orig = res.get("original")
                name = safe_name(orig.filename if orig and orig.filename else row["filename"])
                unit.items.append(PlanItem("photo", row["id"], "original", f"{folder}/{name}",
                                           orig.size if orig else row["size"], row["created"]))
                if want_live and "live" in res:
                    unit.items.append(PlanItem("photo", row["id"], "live", f"{folder}/{safe_name(res['live'].filename)}",
                                               res["live"].size, row["created"]))
                if want_edited and "edited" in res:
                    unit.items.append(PlanItem("photo", row["id"], "edited",
                                               f"{folder}/{safe_name(res['edited'].filename)}", res["edited"].size,
                                               row["created"]))
                units.append(unit)
        return units

    def _drive_units(self, entries: list[dict[str, Any]]) -> list[Unit]:
        units: list[Unit] = []
        seen: set[str] = set()

        def add_file(e: DriveEntry) -> None:
            if e.path in seen:
                return
            seen.add(e.path)
            rel = "iCloud Drive/" + "/".join(safe_name(p) for p in e.path.split("/"))
            dt = datetime.fromtimestamp(e.modified) if e.modified else datetime(1970, 1, 1)
            unit = Unit(key=f"d:{e.path}", created=e.modified, ym=dt.year * 100 + dt.month, group="other")
            unit.items.append(PlanItem("drive", e.id + "|" + e.path, "file", rel, e.size, e.modified))
            units.append(unit)

        def walk(path: str, depth: int = 0) -> None:
            if depth > 40:
                return
            for child in self._drive_children(path):
                if child.is_folder:
                    walk(child.path, depth + 1)
                else:
                    add_file(child)

        for raw in entries:
            if raw.get("isFolder"):
                walk(raw["path"])
            else:
                add_file(DriveEntry(raw.get("id", ""), raw.get("name", ""), raw["path"], False,
                                    int(raw.get("size") or 0), int(raw.get("modified") or 0)))
        return units

    def _drive_children(self, path: str) -> list[DriveEntry]:
        key = path.strip("/")
        if key not in self._drive_cache:
            self._drive_cache[key] = self.backend.drive_list(key)
        return self._drive_cache[key]

    def forget_drive(self) -> None:
        self._drive_cache.clear()

    def drive_files(self, entries: list[dict[str, Any]]) -> list[tuple[str, str, int, str, int]]:
        """Every file a Drive pick covers (folders walked):
        (ledger ref, path, size, top picked path, modified in iCloud)."""
        out: list[tuple[str, str, int, str, int]] = []
        for raw in entries:
            for unit in self._drive_units([raw]):
                for item in unit.items:
                    out.append((item.ref, item.ref.split("|", 1)[1], int(item.size or 0), raw["path"],
                                int(item.created or 0)))
        return out

    def drive_list(self, path: str, refresh: bool = False) -> list[DriveEntry]:
        if refresh:
            self._drive_cache.pop(path.strip("/"), None)
        return self._drive_children(path)

    def _extra_units(self, extras: dict[str, Any]) -> list[Unit]:
        units: list[Unit] = []
        if extras.get("contacts"):
            u = Unit("x:contacts", 0, 0, "other")
            u.items.append(PlanItem("extra", "contacts", "vcf", "Contacts & Calendars/Contacts.vcf", 0, 0))
            units.append(u)
        cal_titles = {}
        if extras.get("calendars"):
            try:
                cal_titles = {c["guid"]: c["title"] for c in self.backend.calendars()}
            except Exception:  # noqa: BLE001
                cal_titles = {}
        for guid in extras.get("calendars", []):
            title = safe_name(cal_titles.get(guid, guid))
            u = Unit(f"x:cal:{guid}", 0, 0, "other")
            u.items.append(PlanItem("extra", f"calendar|{guid}", "ics", f"Contacts & Calendars/{title}.ics", 0, 0))
            units.append(u)
        list_titles: dict[str, str] = {}
        if extras.get("reminders"):
            try:
                list_titles = {r["guid"]: r["title"] for r in self.backend.reminder_lists()}
            except Exception:  # noqa: BLE001
                list_titles = {}
        for guid in extras.get("reminders", []):
            title = safe_name(list_titles.get(guid, guid))
            u = Unit(f"x:rem:{guid}", 0, 0, "other")
            u.items.append(PlanItem("extra", f"reminders|{guid}", "ics", f"Reminders/{title}.ics", 0, 0))
            units.append(u)
        return units

    # ---- units -> batches ------------------------------------------------
    def build(self, selection: dict[str, Any], options: dict[str, Any], dest: str | None = None) -> Plan:
        photos = selection.get("photos") or {}
        ids = self.resolve_asset_ids(photos)
        units = self._photo_units(ids, photos, options)
        units += self._drive_units((selection.get("drive") or {}).get("items", []))
        units += self._extra_units(selection.get("extras") or {})
        newest_first = (options.get("batch") or {}).get("order", "new") != "old"
        photo_units = sorted((u for u in units if u.group == "photos"), key=lambda u: u.created,
                             reverse=newest_first)
        other_units = [u for u in units if u.group != "photos"]
        batches = self._batch(photo_units, other_units, options.get("batch") or {})
        self._dedupe_paths(batches)
        files = sum(len(u.items) for u in units)
        plan = Plan(batches=batches, units=len(units), files=files, bytes=sum(u.bytes for u in units))
        if dest:
            self._count_existing(plan, dest)
        return plan

    def _batch(self, photos: list[Unit], others: list[Unit], cfg: dict[str, Any]) -> list[Batch]:
        mode = cfg.get("mode", "one")
        folders = bool(cfg.get("folders"))
        batches: list[Batch] = []

        def new(label: str, rng: str) -> Batch:
            b = Batch(len(batches) + 1, label, rng)
            batches.append(b)
            return b

        if mode in ("month", "year"):
            key = (lambda u: u.ym) if mode == "month" else (lambda u: u.ym // 100)
            current: Batch | None = None
            current_key = None
            for u in photos:
                k = key(u)
                if current is None or k != current_key:
                    label = month_label(k) if mode == "month" else str(k)
                    current = new(label, label)
                    current.folder = f"{k // 100}-{k % 100:02d}" if mode == "month" else str(k)
                    current_key = k
                current.units.append(u)
        elif mode in ("count", "size"):
            limit_items = max(1, int(cfg.get("size") or 500))
            limit_bytes = max(0.01, float(cfg.get("gb") or 10)) * 1_000_000_000
            current = None
            for u in photos:
                full = current is not None and (
                    len(current.units) >= limit_items if mode == "count"
                    else current.bytes + u.bytes > limit_bytes and current.units)
                if current is None or full:
                    current = new(f"Batch {len(batches) + 1}", "")
                current.units.append(u)
            for b in batches:
                b.folder = f"Batch {b.n:03d}"
                b.range_label = span_label(b.units[0].ym, b.units[-1].ym)
        else:
            if photos:
                b = new("Everything", "")
                b.units.extend(photos)
                if len(photos) > 0:
                    b.range_label = span_label(photos[0].ym, photos[-1].ym)
        if others:
            if mode == "one" and batches:
                batches[0].units.extend(others)
            else:
                b = new("iCloud Drive & more", "Files, contacts, calendars and reminders")
                b.folder = "Files"
                b.units.extend(others)
        if folders and mode != "one":
            for b in batches:
                if not b.folder:
                    continue
                for u in b.units:
                    if u.group != "photos":
                        continue
                    for item in u.items:
                        item.rel_path = f"{safe_name(b.folder)}/{item.rel_path}"
        return batches

    @staticmethod
    def _dedupe_paths(batches: list[Batch]) -> None:
        """Two different photos called IMG_0001.HEIC in one folder get distinct names."""
        taken: dict[str, str] = {}
        for b in batches:
            for u in b.units:
                for item in u.items:
                    key = item.rel_path.lower()
                    owner = taken.get(key)
                    if owner is None:
                        taken[key] = u.key
                        continue
                    if owner == u.key:
                        continue
                    tag = "".join(ch for ch in item.ref.split("|")[0] if ch.isalnum())[-6:] or str(b.n)
                    item.rel_path = with_suffix_tag(item.rel_path, tag)
                    taken[item.rel_path.lower()] = u.key

    def _count_existing(self, plan: Plan, dest: str) -> None:
        root = Path(dest)
        have_units, have_bytes = 0, 0
        for b in plan.batches:
            for u in b.units:
                if not u.items or u.items[0].source == "extra":
                    continue
                ok = True
                for item in u.items:
                    p = root / item.rel_path
                    try:
                        if os.stat(p).st_size != item.size:
                            ok = False
                            break
                    except OSError:
                        ok = False
                        break
                if ok:
                    have_units += 1
                    have_bytes += u.bytes
        plan.have_units, plan.have_bytes = have_units, have_bytes
