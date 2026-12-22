"""Pure functions: names, paths, exports."""

from astryx_engine.exporters import contacts_to_vcard, events_to_ics
from astryx_engine.pathing import month_label, safe_name, with_suffix_tag


def test_safe_name_strips_windows_illegal_characters():
    assert safe_name('Goa: "Day 1"?') == "Goa_ _Day 1__"
    assert safe_name("trailing dots...") == "trailing dots"
    assert safe_name("CON.txt") == "_CON.txt"
    assert safe_name("   ") == "Untitled"


def test_safe_name_keeps_extension_when_shortening():
    name = "x" * 300 + ".HEIC"
    out = safe_name(name)
    assert len(out) <= 120 and out.endswith(".HEIC")


def test_suffix_tag():
    assert with_suffix_tag("Photos/2024/IMG_1.HEIC", "ab12") == "Photos/2024/IMG_1_ab12.HEIC"
    assert with_suffix_tag("README", "x") == "README_x"


def test_month_label():
    assert month_label(202406) == "June 2024"


def test_vcard_and_ics_are_well_formed():
    vcf = contacts_to_vcard([{"firstName": "Diya", "lastName": "Rao", "phones": [{"label": "MOBILE", "field": "+91 1"}]}])
    assert vcf.startswith("BEGIN:VCARD") and "FN:Diya Rao" in vcf and vcf.rstrip().endswith("END:VCARD")
    ics = events_to_ics("Home", [{"guid": "1", "title": "Dinner, late", "start": 1700000000, "end": 1700003600}])
    assert "SUMMARY:Dinner\\, late" in ics and "DTSTART:20231114T221320Z" in ics
    assert all(len(line.encode()) <= 75 for line in ics.split("\r\n"))


def test_batch_ranges_read_oldest_first():
    from astryx_engine.planner import span_label

    assert span_label(202612, 202611) == "Nov – Dec 2026"
    assert span_label(202601, 202512) == "Dec 2025 – Jan 2026"
    assert span_label(202406, 202406) == "Jun 2024"
