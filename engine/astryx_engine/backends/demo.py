"""A made-up iCloud account for development, tests and the in-app demo.

Everything is generated from a fixed seed, so the same id always produces the
same photo, size and date. Photos are real JPEGs (painted landscapes) padded to
their declared size; videos are filler bytes. The stream is throttled and
occasionally fails, so retries, slow-downs and expired links all get exercised.
"""

from __future__ import annotations

import hashlib
import io
import os
import random
import threading
import time
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .base import (
    Album,
    Asset,
    AuthResult,
    Backend,
    BackendError,
    Download,
    DriveEntry,
    ExpiredLinkError,
    Resource,
    TransientError,
)

DEMO_2FA_CODE = "123456"
LINK_LIFETIME = float(os.environ.get("ASTRYX_DEMO_LINK_LIFETIME", "900"))
# Seconds per page of 200 items while listing; raise it to watch the reading animation.
PAGE_DELAY = float(os.environ.get("ASTRYX_DEMO_PAGE_DELAY", "0.05"))
# Preview timing, to try the preview queue under real-world delays.
THUMB_DELAY = float(os.environ.get("ASTRYX_DEMO_THUMB_DELAY", "0"))
LOOKUP_DELAY = float(os.environ.get("ASTRYX_DEMO_LOOKUP_DELAY", "0.02"))
THUMB_LINKS_EXPIRE = os.environ.get("ASTRYX_DEMO_THUMB_LINKS_EXPIRE", "0") == "1"

USER_ALBUMS = [
    "Ananya & Rohit Wedding", "Ladakh Road Trip", "Goa 2025", "Family", "Diwali 2026",
    "Concerts", "Bruno", "Hyderabad Food Walk", "Recipes", "Document Scans",
]
SMART = ["Favorites", "Panoramas", "Screenshots", "Slo-mo", "Time-lapse", "Bursts", "Live", "Videos"]
SPECIAL = ["Hidden", "Recently Deleted"]
SHARED_COUNT = 24


def _rng(*parts: Any) -> random.Random:
    seed = hashlib.blake2b("|".join(map(str, parts)).encode(), digest_size=8).digest()
    return random.Random(int.from_bytes(seed, "big"))


class DemoBackend(Backend):
    name = "demo"

    def __init__(self, session_dir: Path, total: int | None = None, speed_mbps: float | None = None,
                 fail_rate: float | None = None) -> None:
        self._session_file = session_dir / "demo-session.txt"
        self._total = total or int(os.environ.get("ASTRYX_DEMO_ASSETS", "4800"))
        self._speed = (speed_mbps if speed_mbps is not None else float(os.environ.get("ASTRYX_DEMO_SPEED", "6"))) * 1024 * 1024
        self._fail_rate = fail_rate if fail_rate is not None else float(os.environ.get("ASTRYX_DEMO_FAIL_RATE", "0.01"))
        self._apple_id = ""
        self._pending_2fa = False
        self._signed_in = False
        self._assets: list[Asset] | None = None
        self._by_id: dict[str, Asset] = {}
        self._membership: dict[str, list[str]] = {}
        self._issued: dict[str, float] = {}
        self.lookups = 0  # link renewals asked for, for tests
        self._lock = threading.Lock()
        self._throttle_until = 0.0

    # ---- account -------------------------------------------------------
    def restore(self) -> AuthResult:
        if self._session_file.exists():
            self._apple_id = self._session_file.read_text(encoding="utf-8").strip()
            self._signed_in = True
            return AuthResult("signedIn", account=self.account())
        return AuthResult("signedOut")

    def sign_in(self, apple_id: str, password: str) -> AuthResult:
        time.sleep(0.8)
        if not apple_id or "@" not in apple_id and not apple_id.replace("+", "").isdigit():
            raise BackendError("bad_credentials", "Enter the email or phone number of your Apple ID.")
        if password.lower() == "wrong":
            raise BackendError("bad_credentials", "That Apple ID or password isn’t right.")
        self._apple_id = apple_id.strip().lower()
        self._pending_2fa = True
        return AuthResult("needs2fa", delivery="trusted_device")

    def verify_2fa(self, code: str) -> AuthResult:
        time.sleep(0.6)
        if not self._pending_2fa:
            raise BackendError("no_challenge", "Sign in again to get a new code.")
        if code.strip() != DEMO_2FA_CODE:
            raise BackendError("bad_code", "That code isn’t right. Check your device and try again.")
        self._pending_2fa = False
        self._signed_in = True
        self._session_file.write_text(self._apple_id, encoding="utf-8")
        return AuthResult("signedIn", account=self.account())

    def resend_2fa(self) -> AuthResult:
        self._pending_2fa = True
        return AuthResult("needs2fa", delivery="sms")

    def sign_out(self) -> None:
        self._signed_in = False
        self._session_file.unlink(missing_ok=True)

    def account(self) -> dict[str, Any]:
        return {
            "appleId": self._apple_id or "demo@icloud.com",
            "name": "Demo Account",
            "storageTotal": 200 * 1024**3,
            "storageUsed": 180 * 1024**3,
            "demo": True,
        }

    # ---- library generation --------------------------------------------
    def _build(self) -> None:
        with self._lock:
            if self._assets is not None:
                return
            assets: list[Asset] = []
            start = datetime(2019, 1, 1, tzinfo=timezone.utc).timestamp()
            end = datetime(2026, 12, 20, tzinfo=timezone.utc).timestamp()
            span = end - start
            membership: dict[str, list[str]] = {f"album-{i}": [] for i in range(len(USER_ALBUMS))}
            for name in SMART + SPECIAL:
                membership[f"smart-{name}"] = []
            for i in range(self._total):
                r = _rng("asset", i)
                # More photos in recent years, like a real library.
                t = start + span * (r.random() ** 0.62)
                created = int(t)
                video = r.random() < 0.08
                subtype = ""
                roll = r.random()
                if not video and roll < 0.35:
                    subtype = "live"
                elif not video and roll < 0.38:
                    subtype = "panorama"
                elif not video and roll < 0.45:
                    subtype = "screenshot"
                elif video and roll < 0.2:
                    subtype = "slomo"
                elif video and roll < 0.28:
                    subtype = "timelapse"
                aid = f"A{i:06d}"
                num = 1000 + (i * 7) % 8999
                if video:
                    filename, size = f"IMG_{num:04d}.MOV", r.randint(900_000, 3_600_000)
                elif subtype == "screenshot":
                    filename, size = f"IMG_{num:04d}.PNG", r.randint(700_000, 1_300_000)
                else:
                    filename, size = f"IMG_{num:04d}.JPG", r.randint(140_000, 520_000)
                w, h = (1920, 1080) if video else ((4032, 1100) if subtype == "panorama" else (4032, 3024))
                if r.random() < 0.3 and not video:
                    w, h = h, w
                asset = Asset(
                    id=aid, master_id=f"M{i:06d}", filename=filename, kind="video" if video else "photo",
                    size=size, created=created, added=created + r.randint(0, 86400 * 3), width=w, height=h,
                    favorite=r.random() < 0.06, duration=round(r.uniform(3, 95), 1) if video else 0.0,
                    subtype=subtype,
                )
                asset.resources["original"] = Resource("original", filename, size)
                if subtype == "live":
                    lsize = r.randint(600_000, 1_600_000)
                    asset.resources["live"] = Resource("live", filename.rsplit(".", 1)[0] + ".MOV", lsize)
                if not video and r.random() < 0.12:
                    esize = r.randint(120_000, 400_000)
                    asset.resources["edited"] = Resource("edited", filename.rsplit(".", 1)[0] + "-edited.JPG", esize)
                assets.append(asset)
            # A handful are hidden or recently deleted; those leave the main library.
            for asset in assets:
                r = _rng("flags", asset.id)
                if r.random() < 0.004:
                    asset.hidden = True
                    membership["smart-Hidden"].append(asset.id)
                elif r.random() < 0.006:
                    asset.deleted = True
                    membership["smart-Recently Deleted"].append(asset.id)
            assets.sort(key=lambda a: a.created, reverse=True)
            for asset in assets:
                if asset.hidden or asset.deleted:
                    continue
                r = _rng("albums", asset.id)
                if asset.favorite:
                    membership["smart-Favorites"].append(asset.id)
                if asset.kind == "video":
                    membership["smart-Videos"].append(asset.id)
                for sub, name in (("live", "Live"), ("panorama", "Panoramas"), ("screenshot", "Screenshots"),
                                  ("slomo", "Slo-mo"), ("timelapse", "Time-lapse")):
                    if asset.subtype == sub:
                        membership[f"smart-{name}"].append(asset.id)
                if r.random() < 0.01 and asset.kind == "photo":
                    membership["smart-Bursts"].append(asset.id)
                if r.random() < 0.22:
                    album = r.randrange(len(USER_ALBUMS))
                    membership[f"album-{album}"].append(asset.id)
            # An album a friend shares: their photos, not part of this library.
            shared: list[Asset] = []
            for i in range(SHARED_COUNT):
                r = _rng("shared", i)
                created = int(end - 86400 * (40 + i))
                size = r.randint(180_000, 480_000)
                a = Asset(id=f"S{i:05d}", master_id=f"SM{i:05d}", filename=f"Shared_{i + 1:03d}.JPG", kind="photo",
                          size=size, created=created, added=created, width=4032, height=3024)
                a.resources["original"] = Resource("original", a.filename, size)
                shared.append(a)
            membership["shared-trip"] = [a.id for a in shared]
            self._assets = assets
            self._shared = shared
            self._by_id = {a.id: a for a in assets + shared}
            self._membership = membership

    def _visible(self) -> list[Asset]:
        self._build()
        assert self._assets is not None
        return [a for a in self._assets if not a.hidden and not a.deleted]

    def _issue(self, asset: Asset) -> Asset:
        """Give each resource a fresh 'signed' link, like Apple does."""
        now = time.time()
        self._issued[asset.id] = now
        for res in asset.resources.values():
            res.url = f"demo://{asset.id}/{res.variant}?t={int(now)}"
        asset.thumb_url = f"demo://{asset.id}/thumb?t={int(now)}"
        asset.preview = Resource("preview", "preview.mp4" if asset.kind == "video" else "preview.jpg", 0,
                                 f"demo://{asset.id}/preview?t={int(now)}")
        asset.motion = (Resource("motion", "motion.mp4", 0, f"demo://{asset.id}/motion?t={int(now)}")
                        if asset.subtype == "live" else None)
        return asset

    @staticmethod
    def _link_ok(url: str | None) -> bool:
        try:
            return bool(url) and time.time() - int(url.rsplit("t=", 1)[1]) <= LINK_LIFETIME
        except (IndexError, ValueError):
            return False

    def count_library(self) -> int:
        return len(self._visible())

    def iter_library(self) -> Iterator[Asset]:
        for n, asset in enumerate(self._visible()):
            if n % 200 == 0:
                time.sleep(PAGE_DELAY)  # a page request
            yield self._issue(asset)

    def iter_recent(self) -> Iterator[Asset]:
        for n, asset in enumerate(sorted(self._visible(), key=lambda a: a.added, reverse=True)):
            if n % 200 == 0:
                time.sleep(PAGE_DELAY)
            yield self._issue(asset)

    def list_albums(self) -> list[Album]:
        self._build()
        albums = [Album(f"album-{i}", name, "user", len(self._membership[f"album-{i}"]))
                  for i, name in enumerate(USER_ALBUMS)]
        albums += [Album(f"smart-{name}", name, "smart", len(self._membership[f"smart-{name}"]))
                   for name in SMART + SPECIAL]
        albums.append(Album("shared-trip", "Lake weekend", "shared", 0))  # iCloud gives no count for these
        return albums

    def iter_album(self, album_id: str) -> Iterator[Asset]:
        self._build()
        for aid in self._membership.get(album_id, []):
            yield self._issue(self._by_id[aid])

    def delete_assets(self, ids: list[str]) -> list[str]:
        self._build()
        time.sleep(PAGE_DELAY)  # one request per 100, like iCloud
        gone = []
        for aid in ids:
            asset = self._by_id.get(aid)
            if asset is None or asset.deleted:
                continue
            asset.deleted = True
            for members in self._membership.values():
                if aid in members:
                    members.remove(aid)
            self._membership["smart-Recently Deleted"].append(aid)
            gone.append(aid)
        self.deleted_calls = getattr(self, "deleted_calls", 0) + 1
        return gone

    def refresh_assets(self, ids: list[str], thorough: bool = True) -> dict[str, Asset]:
        self._build()
        self.lookups += 1
        time.sleep(LOOKUP_DELAY)  # one request to iCloud, however many ids
        return {i: self._issue(self._by_id[i]) for i in ids if i in self._by_id}

    # ---- bytes ---------------------------------------------------------
    def _check_transient(self, key: str) -> None:
        now = time.monotonic()
        if now < self._throttle_until:
            raise TransientError("throttled", "iCloud asked us to slow down.", retry_after=self._throttle_until - now)
        r = random.random()
        if r < self._fail_rate * 0.15:
            self._throttle_until = now + 4
            raise TransientError("throttled", "iCloud asked us to slow down (HTTP 503).", retry_after=4)
        if r < self._fail_rate:
            raise TransientError("network", "The connection dropped.")

    def open_resource(self, asset_id: str, resource: Resource, offset: int = 0) -> Download:
        self._build()
        asset = self._by_id.get(asset_id)
        if asset is None:
            raise BackendError("missing", "This item is no longer in iCloud.")
        if asset.id.endswith("0777"):
            raise BackendError("unavailable", "Apple returned an error for this file (HTTP 410).")
        issued = self._issued.get(asset_id, 0.0)
        if time.time() - issued > LINK_LIFETIME:
            raise ExpiredLinkError("expired", "The download link expired.")
        self._check_transient(asset_id)
        data = self._resource_bytes(asset, resource)
        total = len(data)
        speed = self._speed

        def chunks() -> Iterator[bytes]:
            pos = offset
            step = 64 * 1024
            started = time.monotonic()
            sent = 0
            while pos < total:
                piece = data[pos:pos + step]
                pos += len(piece)
                sent += len(piece)
                # Throttle to the simulated line speed.
                due = started + sent / speed
                delay = due - time.monotonic()
                if delay > 0:
                    time.sleep(delay)
                if random.random() < self._fail_rate * 0.02:
                    raise TransientError("network", "The connection dropped mid-file.")
                yield piece

        return Download(chunks(), total, offset)

    def _resource_bytes(self, asset: Asset, resource: Resource) -> bytes:
        if resource.variant in ("preview", "motion"):
            if asset.kind == "video" or resource.variant == "motion":
                sample = Path(__file__).with_name("demo_media") / "sample.mp4"
                if not sample.is_file():
                    raise BackendError("unavailable", "The sample video isn't installed.")
                body = sample.read_bytes()
            else:
                wide = asset.width >= asset.height
                img = paint(asset.id, 1600 if wide else 1200, 1200 if wide else 1600)
                buf = io.BytesIO()
                img.save(buf, "JPEG", quality=86)
                body = buf.getvalue()
            resource.size = len(body)
            return body
        if resource.variant in ("original", "edited") and asset.kind == "photo" and not resource.filename.endswith(".PNG"):
            img = paint(asset.id, 1200, 900 if asset.width >= asset.height else 1600, edited=resource.variant == "edited")
            buf = io.BytesIO()
            img.save(buf, "JPEG", quality=82)
            body = buf.getvalue()
        elif resource.filename.endswith(".PNG"):
            img = paint(asset.id, 390, 844)
            buf = io.BytesIO()
            img.save(buf, "PNG", optimize=False)
            body = buf.getvalue()
        else:
            seed = hashlib.sha256(f"{asset.id}{resource.variant}".encode()).digest()
            body = seed * 64
        if len(body) >= resource.size:
            resource.size = len(body)
            return body
        pad = (hashlib.sha256(asset.id.encode()).digest() * (resource.size // 32 + 1))[: resource.size - len(body)]
        return body + pad

    def fetch_thumb(self, asset: Asset | None, asset_id: str, thumb_url: str | None) -> bytes | None:
        time.sleep(THUMB_DELAY)
        if THUMB_LINKS_EXPIRE and not self._link_ok(thumb_url):
            return None  # like Apple's expired links
        img = paint(asset_id, 360, 360)
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=80)
        return buf.getvalue()

    # ---- drive ---------------------------------------------------------
    _TREE: dict[str, list[tuple[str, int]]] = {
        "": [("Documents", -1), ("Desktop", -1), ("Work", -1), ("Scans", -1), ("Music Projects", -1),
             ("Resume 2026.pdf", 248_000), ("Taxes FY25-26.xlsx", 92_000)],
        "Documents": [("Bills", -1), ("Passport copy.pdf", 1_820_000), ("Lease agreement.pdf", 2_400_000),
                      ("Wedding guest list.numbers", 340_000), ("Notes.txt", 4_200)],
        "Documents/Bills": [(f"Electricity {m} 2026.pdf", 180_000 + m * 911) for m in range(1, 12)],
        "Desktop": [("Screenshot 2026-11-02.png", 640_000), ("Moodboard.key", 18_400_000)],
        "Work": [("Q4 Plan.pages", 1_200_000), ("Pitch deck.key", 34_000_000), ("Budget.numbers", 610_000),
                 ("Archive", -1)],
        "Work/Archive": [(f"Report {y}.pdf", 2_200_000 + y) for y in range(2019, 2026)],
        "Scans": [(f"Scan {i:03d}.pdf", 400_000 + i * 3001) for i in range(1, 41)],
        "Music Projects": [("Demo track.logicx", 120_000_000), ("Stems.zip", 410_000_000)],
    }

    def _trashed(self, path: str) -> bool:
        gone = getattr(self, "_drive_gone", set())
        parts = path.strip("/").split("/")
        return any("/".join(parts[:i]) in gone for i in range(1, len(parts) + 1))

    def drive_trash(self, paths: list[str]) -> list[str]:
        time.sleep(0.15)
        if not hasattr(self, "_drive_gone"):
            self._drive_gone: set[str] = set()
        out = []
        for p in paths:
            p = p.strip("/")
            if not self._trashed(p):
                self._drive_gone.add(p)
                out.append(p)
        return out

    def drive_list(self, path: str) -> list[DriveEntry]:
        time.sleep(0.15)
        path = path.strip("/")
        if path not in self._TREE or (path and self._trashed(path)):
            raise BackendError("missing", "That folder isn’t in iCloud Drive any more.")
        out = []
        for name, size in self._TREE[path]:
            full = f"{path}/{name}" if path else name
            if self._trashed(full):
                continue
            folder = size < 0
            r = _rng("drive", full)
            out.append(DriveEntry(
                id=f"D-{hashlib.md5(full.encode()).hexdigest()[:10]}", name=name, path=full, is_folder=folder,
                size=0 if folder else size,
                modified=int(datetime(2024, 1, 1, tzinfo=timezone.utc).timestamp()) + r.randint(0, 86400 * 1000),
                ext="" if folder else name.rsplit(".", 1)[-1].lower(),
            ))
        return out

    def drive_open(self, entry_id: str, path: str) -> Download:
        parent, _, name = path.strip("/").rpartition("/")
        size = next((s for n, s in self._TREE.get(parent, []) if n == name), None)
        if size is None or size < 0:
            raise BackendError("missing", "This file isn’t in iCloud Drive any more.")
        self._check_transient(path)
        seed = hashlib.sha256(path.encode()).digest()
        speed = self._speed

        def chunks() -> Iterator[bytes]:
            sent, step, started = 0, 256 * 1024, time.monotonic()
            block = seed * (step // 32)
            while sent < size:
                n = min(step, size - sent)
                sent += n
                delay = started + sent / speed - time.monotonic()
                if delay > 0:
                    time.sleep(delay)
                yield block[:n]

        return Download(chunks(), size, 0)

    # ---- contacts & calendars -------------------------------------------
    def contacts(self) -> list[dict[str, Any]]:
        first = ["Aarav", "Diya", "Kabir", "Meera", "Rohan", "Isha", "Vihaan", "Anika", "Arjun", "Saanvi",
                 "Neel", "Tara", "Dev", "Zoya", "Ira"]
        last = ["Sharma", "Reddy", "Iyer", "Kapoor", "Mehta", "Nair", "Rao", "Gupta", "Das", "Khan"]
        out = []
        for i in range(146):
            r = _rng("contact", i)
            f, l = r.choice(first), r.choice(last)
            out.append({
                "contactId": f"C{i}", "firstName": f, "lastName": l,
                "phones": [{"label": "MOBILE", "field": f"+91 9{r.randint(100000000, 999999999)}"}],
                "emailAddresses": [{"label": "HOME", "field": f"{f.lower()}.{l.lower()}{i}@example.com"}],
                "companyName": r.choice(["", "", "Infosys", "Zomato", "Freelance"]),
            })
        return out

    def calendars(self) -> list[dict[str, Any]]:
        return [
            {"guid": "cal-home", "title": "Home", "color": "#34C759", "events": 212},
            {"guid": "cal-work", "title": "Work", "color": "#0A84FF", "events": 480},
            {"guid": "cal-birthdays", "title": "Birthdays", "color": "#FF9F0A", "events": 64},
        ]

    def reminder_lists(self) -> list[dict[str, Any]]:
        return [
            {"guid": "rem-groceries", "title": "Groceries", "color": "#34C759", "count": 34},
            {"guid": "rem-work", "title": "Work", "color": "#FF9500", "count": 88},
            {"guid": "rem-ideas", "title": "Ideas", "color": "#FF2D55", "count": 51},
        ]

    def reminders(self, list_id: str) -> list[dict[str, Any]]:
        count = next((r["count"] for r in self.reminder_lists() if r["guid"] == list_id), 0)
        out = []
        for i in range(count):
            r = _rng("reminder", list_id, i)
            due = datetime(2025, 1, 1, tzinfo=timezone.utc).timestamp() + r.randint(0, 86400 * 700)
            out.append({"guid": f"{list_id}-{i}", "title": r.choice(
                ["Buy milk", "Call the bank", "Renew passport", "Book train tickets", "Water the plants",
                 "Send invoice", "Pick up laundry", "Try the new cafe"]),
                "notes": "", "due": int(due) if r.random() < 0.6 else None, "completed": r.random() < 0.4,
                "completedAt": None, "priority": r.choice([0, 0, 1, 5, 9]), "created": int(due) - 86400 * 7})
        return out

    def calendar_events(self, calendar_id: str) -> list[dict[str, Any]]:
        count = next((c["events"] for c in self.calendars() if c["guid"] == calendar_id), 0)
        out = []
        for i in range(count):
            r = _rng("event", calendar_id, i)
            start = datetime(2024, 1, 1, tzinfo=timezone.utc).timestamp() + r.randint(0, 86400 * 1000)
            out.append({"guid": f"{calendar_id}-{i}", "title": r.choice(
                ["Dentist", "Standup", "Dinner with Meera", "Flight to Goa", "Gym", "Rent due", "1:1", "Movie night"]),
                "start": int(start), "end": int(start + 3600 * r.randint(1, 3)), "location": ""})
        return out


# ---- painting ------------------------------------------------------------

def paint(seed: str, width: int, height: int, edited: bool = False):
    """A small painted landscape: sky gradient, sun and two hills."""
    from PIL import Image, ImageDraw, ImageFilter

    r = _rng("paint", seed)
    hue = r.random()
    import colorsys

    def col(h: float, s: float, v: float) -> tuple[int, int, int]:
        rr, gg, bb = colorsys.hsv_to_rgb(h % 1.0, s, v)
        return int(rr * 255), int(gg * 255), int(bb * 255)

    top = col(hue, 0.45, 0.95)
    bottom = col(hue + 0.08, 0.65, 0.75)
    # Paint at a small size and scale up: smooth, fast, and compresses well.
    sw, sh = 160, max(90, int(160 * height / width))
    img = Image.new("RGB", (sw, sh))
    px = img.load()
    for y in range(sh):
        t = y / sh
        c = tuple(int(top[k] * (1 - t) + bottom[k] * t) for k in range(3))
        for x in range(sw):
            px[x, y] = c
    d = ImageDraw.Draw(img)
    sx, sy, sr = r.randint(20, sw - 20), r.randint(10, sh // 3), r.randint(6, 13)
    d.ellipse([sx - sr, sy - sr, sx + sr, sy + sr], fill=col(hue + 0.12, 0.15, 1.0))
    for k, (dark, lift) in enumerate(((0.5, 0.62), (0.32, 0.74))):
        cx = r.randint(-20, sw + 20)
        d.ellipse([cx - sw, int(sh * lift), cx + sw, int(sh * lift) + sh], fill=col(hue + 0.4 + k * 0.1, 0.5, dark))
    img = img.filter(ImageFilter.GaussianBlur(1.2)).resize((width, height), Image.BICUBIC)
    if edited:
        from PIL import ImageEnhance
        img = ImageEnhance.Color(img).enhance(1.5)
    return img
