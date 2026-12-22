"""Turning iCloud names into safe Windows paths."""

from __future__ import annotations

import os
import re
from datetime import datetime
from pathlib import Path

_BAD = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
          "November", "December"]


def safe_name(name: str, fallback: str = "Untitled") -> str:
    """A single path component Windows will accept."""
    cleaned = _BAD.sub("_", name).strip().rstrip(". ")
    if not cleaned:
        cleaned = fallback
    stem = cleaned.split(".", 1)[0].upper()
    if stem in _RESERVED:
        cleaned = f"_{cleaned}"
    if len(cleaned) > 120:
        base, dot, ext = cleaned.rpartition(".")
        cleaned = (base[: 120 - len(ext) - 1] + dot + ext) if dot and len(ext) <= 8 else cleaned[:120]
    return cleaned


def long_path(path: Path) -> str:
    """Windows needs the \\\\?\\ prefix for paths longer than 260 characters."""
    text = str(path.resolve() if not path.is_absolute() else path)
    if os.name == "nt" and len(text) >= 240 and not text.startswith("\\\\?\\"):
        if text.startswith("\\\\"):
            return "\\\\?\\UNC\\" + text[2:]
        return "\\\\?\\" + text
    return text


def with_suffix_tag(rel_path: str, tag: str) -> str:
    """IMG_0001.HEIC + ab12 -> IMG_0001_ab12.HEIC"""
    head, sep, tail = rel_path.rpartition("/")
    stem, dot, ext = tail.rpartition(".")
    if not dot:
        stem, ext = tail, ""
    new_tail = f"{stem}_{tag}{'.' + ext if ext else ''}"
    return f"{head}{sep}{new_tail}" if sep else new_tail


def photo_folder(layout: str, created: int, album: str | None, special: str | None) -> str:
    if special == "hidden":
        return "Photos/Hidden"
    if special == "deleted":
        return "Photos/Recently Deleted"
    d = datetime.fromtimestamp(created) if created > 0 else datetime(1970, 1, 1)
    if layout == "flat":
        return "Photos"
    if layout == "album" and album:
        return f"Photos/Albums/{safe_name(album)}"
    if layout == "year-day":
        return f"Photos/{d.year}/{d:%Y-%m-%d}"
    return f"Photos/{d.year}/{d:%Y-%m}"


def month_label(ym: int) -> str:
    return f"{MONTHS[ym % 100 - 1]} {ym // 100}" if 1 <= ym % 100 <= 12 else str(ym)


def short_month(ym: int) -> str:
    return f"{MONTHS[ym % 100 - 1][:3]} {ym // 100}" if 1 <= ym % 100 <= 12 else str(ym)
