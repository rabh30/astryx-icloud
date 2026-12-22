"""Contacts to vCard and calendars to iCalendar (.ics)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any


def _esc(text: Any) -> str:
    return (str(text or "").replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")
            .replace("\r\n", "\\n").replace("\n", "\\n"))


def _fold(line: str) -> str:
    """RFC 5545/6350 line folding at 75 octets."""
    out, raw = [], line.encode("utf-8")
    while len(raw) > 75:
        cut = 75
        while cut > 0 and (raw[cut] & 0xC0) == 0x80:
            cut -= 1
        out.append(raw[:cut].decode("utf-8"))
        raw = b" " + raw[cut:]
    out.append(raw.decode("utf-8"))
    return "\r\n".join(out)


def contacts_to_vcard(contacts: list[dict[str, Any]]) -> str:
    cards = []
    for c in contacts:
        first, last = c.get("firstName", ""), c.get("lastName", "")
        full = " ".join(p for p in (c.get("prefix"), first, c.get("middleName"), last, c.get("suffix")) if p)
        full = full or c.get("companyName") or c.get("nickName") or "No name"
        lines = ["BEGIN:VCARD", "VERSION:3.0", f"N:{_esc(last)};{_esc(first)};{_esc(c.get('middleName'))};"
                 f"{_esc(c.get('prefix'))};{_esc(c.get('suffix'))}", f"FN:{_esc(full)}"]
        if c.get("nickName"):
            lines.append(f"NICKNAME:{_esc(c['nickName'])}")
        if c.get("companyName"):
            lines.append(f"ORG:{_esc(c['companyName'])}")
        if c.get("jobTitle"):
            lines.append(f"TITLE:{_esc(c['jobTitle'])}")
        for p in c.get("phones") or []:
            lines.append(f"TEL;TYPE={_esc((p.get('label') or 'voice').lower())}:{_esc(p.get('field'))}")
        for e in c.get("emailAddresses") or []:
            lines.append(f"EMAIL;TYPE={_esc((e.get('label') or 'internet').lower())}:{_esc(e.get('field'))}")
        for a in c.get("streetAddresses") or []:
            f = a.get("field") or {}
            lines.append(f"ADR;TYPE={_esc((a.get('label') or 'home').lower())}:;;{_esc(f.get('street'))};"
                         f"{_esc(f.get('city'))};{_esc(f.get('state'))};{_esc(f.get('postalCode'))};"
                         f"{_esc(f.get('country'))}")
        for u in c.get("urls") or []:
            lines.append(f"URL:{_esc(u.get('field'))}")
        if c.get("birthday"):
            lines.append(f"BDAY:{_esc(c['birthday'])}")
        if c.get("notes"):
            lines.append(f"NOTE:{_esc(c['notes'])}")
        lines.append("END:VCARD")
        cards.append("\r\n".join(_fold(line) for line in lines))
    return "\r\n".join(cards) + "\r\n"


def _ics_time(value: Any) -> str:
    if isinstance(value, (int, float)):
        dt = datetime.fromtimestamp(value, timezone.utc)
    elif isinstance(value, datetime):
        dt = value.astimezone(timezone.utc)
    elif isinstance(value, (list, tuple)) and len(value) >= 5:
        # Apple's [yyyymmdd, y, m, d, h, min, ...] format
        dt = datetime(int(value[1]), int(value[2]), int(value[3]), int(value[4]), int(value[5]) if len(value) > 5 else 0,
                      tzinfo=timezone.utc)
    else:
        dt = datetime.now(timezone.utc)
    return dt.strftime("%Y%m%dT%H%M%SZ")


def events_to_ics(calendar_title: str, events: list[dict[str, Any]]) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Astryx//iCloud export//EN", "CALSCALE:GREGORIAN",
             f"X-WR-CALNAME:{_esc(calendar_title)}"]
    for ev in events:
        lines += [
            "BEGIN:VEVENT",
            f"UID:{_esc(ev.get('guid') or ev.get('uid') or id(ev))}@astryx",
            f"DTSTAMP:{stamp}",
            f"DTSTART:{_ics_time(ev.get('start') or ev.get('startDate'))}",
            f"DTEND:{_ics_time(ev.get('end') or ev.get('endDate'))}",
            f"SUMMARY:{_esc(ev.get('title'))}",
        ]
        if ev.get("location"):
            lines.append(f"LOCATION:{_esc(ev['location'])}")
        if ev.get("description"):
            lines.append(f"DESCRIPTION:{_esc(ev['description'])}")
        lines.append("END:VEVENT")
    lines.append("END:VCALENDAR")
    return "\r\n".join(_fold(line) for line in lines) + "\r\n"


def reminders_to_ics(list_title: str, reminders: list[dict[str, Any]]) -> str:
    """A reminder list as iCalendar to-dos, which Outlook, Google and Apple apps can import."""
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Astryx//iCloud export//EN",
             f"X-WR-CALNAME:{_esc(list_title)}"]
    for r in reminders:
        lines += ["BEGIN:VTODO", f"UID:{_esc(r.get('guid') or id(r))}@astryx", f"DTSTAMP:{stamp}",
                  f"SUMMARY:{_esc(r.get('title'))}"]
        if r.get("created"):
            lines.append(f"CREATED:{_ics_time(r['created'])}")
        if r.get("due"):
            lines.append(f"DUE:{_ics_time(r['due'])}")
        if r.get("notes"):
            lines.append(f"DESCRIPTION:{_esc(r['notes'])}")
        if r.get("priority"):
            lines.append(f"PRIORITY:{int(r['priority'])}")
        if r.get("completed"):
            lines.append("STATUS:COMPLETED")
            if r.get("completedAt"):
                lines.append(f"COMPLETED:{_ics_time(r['completedAt'])}")
        else:
            lines.append("STATUS:NEEDS-ACTION")
        lines.append("END:VTODO")
    lines.append("END:VCALENDAR")
    return "\r\n".join(_fold(line) for line in lines) + "\r\n"
