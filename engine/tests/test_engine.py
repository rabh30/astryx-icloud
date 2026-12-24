"""End-to-end against the demo account: sign-in, indexing, plans, downloads."""

from __future__ import annotations

import os
import time
from pathlib import Path

import pytest

from astryx_engine.backends import BackendError
from astryx_engine.backends.demo import DEMO_2FA_CODE

from .conftest import wait_for

OPTS = {"layout": "year-month", "livePhotos": True, "editedVersions": False}


def run_job(engine, selection, dest: Path, batch=None, title="Test"):
    options = dict(OPTS, batch=batch or {"mode": "one"})
    job = engine.jobs_start(selection, options, str(dest), title)
    return job["id"]


def wait_job(engine, job_id, statuses=("done", "cancelled"), timeout=90):
    def finished() -> bool:
        status = engine.jobs.snapshot(job_id)["status"]
        if status == "paused" and "paused" in statuses:
            return True
        return status in statuses and job_id not in engine.jobs.runners

    wait_for(finished, timeout)
    return engine.jobs.snapshot(job_id)


def test_sign_in_needs_two_factor(engine):
    res = engine.auth_sign_in("tester@example.com", "secret")
    assert res["status"] == "needs2fa"
    with pytest.raises(BackendError):
        engine.auth_verify("000000")
    assert engine.auth_verify(DEMO_2FA_CODE)["status"] == "signedIn"
    # A new engine on the same data folder restores the session without a password.
    assert engine._backend.restore().status == "signedIn"


def test_index_summary_and_albums(synced):
    s = synced.index.summary()
    assert s["count"] > 500
    assert sum(y["count"] for y in s["years"]) == s["count"]
    albums = {a["name"]: a for a in synced.index.albums()}
    assert "Favorites" in albums and "Hidden" in albums
    assert albums["Videos"]["count"] == synced.db.scalar(
        "SELECT COUNT(*) FROM assets WHERE kind='video' AND hidden=0 AND deleted=0")
    # Hidden and deleted items are indexed but kept out of the main library.
    assert s["hidden"]["count"] + s["deleted"]["count"] == synced.db.scalar(
        "SELECT COUNT(*) FROM assets WHERE hidden=1 OR deleted=1")


def test_batches_by_count_size_month_year(synced):
    sel = {"photos": {"all": True}}
    one = synced.planner.build(sel, dict(OPTS, batch={"mode": "one"}))
    assert len(one.batches) == 1
    count = synced.planner.build(sel, dict(OPTS, batch={"mode": "count", "size": 100}))
    assert len(count.batches) == -(-one.units // 100)
    assert all(b.items == 100 for b in count.batches[:-1])
    months = synced.planner.build(sel, dict(OPTS, batch={"mode": "month"}))
    assert len(months.batches) == len({u.ym for b in one.batches for u in b.units})
    years = synced.planner.build(sel, dict(OPTS, batch={"mode": "year", "order": "old"}))
    labels = [b.label for b in years.batches]
    assert labels == sorted(labels)
    size = synced.planner.build(sel, dict(OPTS, batch={"mode": "size", "gb": 0.02}))
    assert all(b.bytes <= 20_000_000 or b.items == 1 for b in size.batches)
    # A Live Photo and its video always share a batch.
    for b in count.batches:
        for u in b.units:
            assert len({i.ref for i in u.items}) == 1


def test_paths_are_unique(synced):
    plan = synced.planner.build({"photos": {"all": True}}, dict(OPTS, layout="flat", batch={"mode": "one"}))
    paths = [i.rel_path.lower() for b in plan.batches for u in b.units for i in u.items]
    assert len(paths) == len(set(paths))


def test_download_job_completes_and_verifies(synced, tmp_path):
    dest = tmp_path / "out"
    job_id = run_job(synced, {"photos": {"years": [2026]}}, dest, {"mode": "count", "size": 40})
    snap = wait_job(synced, job_id)
    assert snap["status"] == "done", snap
    rows = synced.db.query("SELECT rel_path, size, status FROM job_items WHERE job_id=?", (job_id,))
    ok = [r for r in rows if r["status"] == "done"]
    assert len(ok) == snap["totalItems"] - snap["failedItems"]
    for r in ok:
        p = dest / r["rel_path"]
        assert p.stat().st_size == r["size"]
    assert not list(dest.rglob("*.astryx-part"))
    # Dates are kept on the files.
    first = synced.db.one("SELECT rel_path, created FROM job_items WHERE job_id=? AND status='done' LIMIT 1", (job_id,))
    assert abs(os.path.getmtime(dest / first["rel_path"]) - first["created"]) < 2


def test_second_run_skips_existing_files(synced, tmp_path):
    dest = tmp_path / "out"
    sel = {"photos": {"months": [synced.index.summary()["years"][0]["months"][0]["ym"]]}}
    first = wait_job(synced, run_job(synced, sel, dest))
    again = wait_job(synced, run_job(synced, sel, dest))
    assert again["skippedItems"] == first["doneItems"] - first["skippedItems"]


def test_pause_after_each_batch_and_resume(synced, tmp_path):
    dest = tmp_path / "out"
    job_id = run_job(synced, {"photos": {"years": [2025, 2026]}}, dest,
                     {"mode": "count", "size": 25, "pauseEach": True})
    wait_for(lambda: synced.jobs.snapshot(job_id)["status"] == "paused", 60)
    snap = synced.jobs.snapshot(job_id)
    assert snap["note"].startswith("Paused after batch 1 of")
    assert snap["batch"]["n"] == 2
    synced.jobs.set_pause_each(job_id, False)
    synced.jobs.resume(job_id)
    snap = wait_job(synced, job_id)
    assert snap["status"] == "done"


def test_manual_pause_keeps_partial_progress(engine, tmp_path):
    engine._backend._speed = 2 * 1024 * 1024  # slow enough to pause mid-file
    engine.auth_sign_in("t@example.com", "x")
    engine.auth_verify(DEMO_2FA_CODE)
    engine.library_sync()
    wait_for(lambda: not engine.index.state["running"], 60)
    dest = tmp_path / "out"
    job_id = run_job(engine, {"photos": {"kind": "video", "all": True}}, dest)
    wait_for(lambda: engine.jobs.snapshot(job_id)["doneItems"] >= 2, 60)
    engine.jobs.pause(job_id)
    wait_for(lambda: job_id not in engine.jobs.runners, 30)
    assert engine.jobs.snapshot(job_id)["status"] == "paused"
    engine._backend._speed = 400 * 1024 * 1024
    engine.jobs.resume(job_id)
    snap = wait_job(engine, job_id, timeout=120)
    assert snap["status"] == "done"
    assert not list(dest.rglob("*.astryx-part"))


def test_expired_links_are_refreshed(synced, tmp_path, monkeypatch):
    import astryx_engine.backends.demo as demo

    monkeypatch.setattr(demo, "LINK_LIFETIME", 0.0001)
    # Make the index think links are fresh so the downloader hits the expiry path.
    synced.db.execute("UPDATE assets SET links_at=?", (time.time(),))
    original = synced._backend.open_resource
    expired_once: set[str] = set()

    def flaky(asset_id, resource, offset=0):
        # Each file's first link has expired; the refreshed one works. Per file, so
        # it doesn't depend on how the download threads interleave.
        if asset_id not in expired_once:
            expired_once.add(asset_id)
            from astryx_engine.backends import ExpiredLinkError
            raise ExpiredLinkError("expired", "expired")
        monkeypatch.setattr(demo, "LINK_LIFETIME", 900.0)
        return original(asset_id, resource, offset)

    synced._backend.open_resource = flaky
    snap = wait_job(synced, run_job(synced, {"photos": {"assets": [r[0] for r in synced.db.query(
        "SELECT id FROM assets WHERE hidden=0 AND deleted=0 AND id NOT LIKE '%0777' LIMIT 10")]}}, tmp_path / "o"))
    assert len(expired_once) >= 10
    assert snap["status"] == "done" and snap["failedItems"] == 0, synced.jobs.failures(snap["id"])


def test_permanent_failure_is_reported_and_retryable(synced, tmp_path):
    bad = synced.db.scalar("SELECT id FROM assets WHERE id LIKE '%0777'")
    if bad is None:
        pytest.skip("demo library too small for the failing asset")
    snap = wait_job(synced, run_job(synced, {"photos": {"assets": [bad]}}, tmp_path / "o"))
    assert snap["failedItems"] >= 1
    assert synced.jobs.failures(snap["id"])[0]["error"]


def test_drive_and_extras(synced, tmp_path):
    dest = tmp_path / "out"
    sel = {"drive": {"items": [{"path": "Documents", "isFolder": True}]},
           "extras": {"contacts": True, "calendars": ["cal-home"]}}
    snap = wait_job(synced, run_job(synced, sel, dest))
    assert snap["status"] == "done" and snap["failedItems"] == 0, synced.jobs.failures(snap["id"])
    assert (dest / "iCloud Drive" / "Documents" / "Bills" / "Electricity 1 2026.pdf").exists()
    assert (dest / "Contacts & Calendars" / "Contacts.vcf").read_text(encoding="utf-8").count("BEGIN:VCARD") == 146
    assert "BEGIN:VEVENT" in (dest / "Contacts & Calendars" / "Home.ics").read_text(encoding="utf-8")


def test_not_enough_space_pauses_with_a_clear_note(synced, tmp_path, monkeypatch):
    import astryx_engine.downloader as dl

    monkeypatch.setattr(dl, "disk_info", lambda p: {"ok": True, "free": 1000, "drive": "Z:"})
    snap = wait_job(synced, run_job(synced, {"photos": {"years": [2026]}}, tmp_path / "o"), statuses=("paused",))
    assert snap["status"] == "paused" and "Not enough space on Z:" in snap["note"]


def test_ids_for_a_month_match_its_count(synced):
    ym = synced.index.summary()["years"][0]["months"][0]
    ids = synced.library_ids("library", ym=ym["ym"])
    assert len(ids) == ym["count"] == len(set(ids))


def test_demo_downloads_default_inside_the_data_folder(synced):
    dest = synced.default_destination()["path"]
    assert dest.startswith(str(synced.paths.root))


def test_new_since_last_download_and_tile_status(synced, tmp_path):
    ym = synced.index.summary()["years"][0]["months"][0]["ym"]
    before = synced.index.summary()["fresh"]
    assert before["everDownloaded"] is False and before["count"] > 0

    job = synced.jobs_start({"photos": {"months": [ym]}}, {"layout": "year-month", "livePhotos": True,
                            "batch": {"mode": "one"}}, str(tmp_path / "out"), "month")
    wait_for(lambda: synced.jobs.snapshot(job["id"])["status"] == "done", 60)

    month = synced.index.asset_ids("library", ym=ym)
    status = synced.index.status_all()
    assert set(month) <= set(status["done"])
    assert status["queued"] == [] and status["failed"] == []

    after = synced.index.summary()["fresh"]
    assert after["everDownloaded"] and after["count"] == before["count"] - len(month)
    timeline = synced.library_timeline(fresh=True)
    assert all(s["ym"] != ym for s in timeline["sections"])
    full = {s["ym"]: s for s in synced.library_timeline()["sections"]}
    assert full[ym]["onPc"] == full[ym]["count"]

    plan = synced.planner.build({"photos": {"fresh": True}}, {"batch": {"mode": "one"}})
    assert plan.units == after["count"]


def test_reminders_export_as_todos(synced, tmp_path):
    lists = synced.extras_summary()["reminders"]
    assert [r["title"] for r in lists] == ["Groceries", "Work", "Ideas"]
    job = synced.jobs_start({"extras": {"reminders": ["rem-work"]}}, {"batch": {"mode": "one"}},
                            str(tmp_path / "out"), "reminders")
    wait_for(lambda: synced.jobs.snapshot(job["id"])["status"] == "done", 30)
    text = (tmp_path / "out" / "Reminders" / "Work.ics").read_text(encoding="utf-8")
    assert text.count("BEGIN:VTODO") == 88
    assert "STATUS:COMPLETED" in text and "STATUS:NEEDS-ACTION" in text


def test_speed_limit_is_in_megabits(engine):
    engine.settings_set({"speedLimitMbps": 80})
    assert engine.jobs.limiter.rate == 10_000_000  # 80 Mbit/s is 10 MB/s


def test_failed_photos_stay_marked_after_the_download_ends(synced, tmp_path):
    job = synced.jobs_start({"photos": {"assets": ["A000777"]}}, {"batch": {"mode": "one"}}, str(tmp_path / "o"), "x")
    wait_for(lambda: synced.jobs.snapshot(job["id"])["status"] == "done", 120)
    assert synced.index.status_all()["failed"] == ["A000777"]


def _apple_error(status, body):
    """A sign-in failure carrying a made-up Apple reply, shaped the way pyicloud raises it."""
    import json as _json

    import requests
    from pyicloud import exceptions as ex

    resp = requests.Response()
    resp.status_code = status
    resp._content = _json.dumps(body).encode()
    resp.headers["Content-Type"] = "application/json"
    inner = ex.PyiCloudAPIResponseException("refused", status, resp)
    try:
        try:
            raise inner
        except ex.PyiCloudAPIResponseException as e:
            raise ex.PyiCloudFailedLoginException("Invalid email/password combination.", e) from e
    except ex.PyiCloudFailedLoginException as outer:
        return outer


def test_refused_sign_in_says_what_apple_said():
    from astryx_engine.backends.icloud import ICloudBackend

    def reason(status, codes=(), message=None):
        errs = [{"code": c} for c in codes] or [{}]
        if message:
            errs[0]["message"] = message
        return ICloudBackend._translate(_apple_error(status, {"serviceErrors": errs}))

    wrong = reason(401, ["-20101"], "Your Apple Account or password was incorrect.")
    assert wrong.code == "bad_credentials" and "HTTP 401" in wrong.message
    assert reason(403).code == "refused"
    assert reason(412, message="Review your account").code == "account_review"
    assert "Review your account" in reason(412, message="Review your account").message
    assert reason(409, ["-20209"]).code == "locked"
    assert reason(401, ["-20283"]).code == "refused"
    assert reason(400).code == "bad_id"
    odd = reason(418, message="Something new")
    assert odd.code == "sign_in_failed" and "Something new" in odd.message


def test_refused_sign_in_clears_half_finished_session(tmp_path, monkeypatch):
    from astryx_engine.backends.base import BackendError
    from astryx_engine.backends.icloud import ICloudBackend

    backend = ICloudBackend(tmp_path)
    (tmp_path / "testerexamplecom.session").write_text("{}")
    (tmp_path / "testerexamplecom.cookiejar").write_text("")

    def refuse(*_a, **_k):
        raise _apple_error(401, {"serviceErrors": [{"code": "-20101"}]})

    monkeypatch.setattr(backend, "_make", refuse)
    with pytest.raises(BackendError) as caught:
        backend.sign_in("tester@example.com", "not-a-real-password")
    assert caught.value.code == "bad_credentials"
    assert list(tmp_path.iterdir()) == []

    def server_down(*_a, **_k):
        from pyicloud import exceptions as ex
        import requests

        resp = requests.Response()
        resp.status_code = 503
        resp._content = b""
        raise ex.PyiCloudAPIResponseException("Service Unavailable", 503, resp)

    monkeypatch.setattr(backend, "_make", server_down)
    with pytest.raises(BackendError) as caught:
        backend.sign_in("tester@example.com", "not-a-real-password")
    assert caught.value.code == "apple_down" and "keep trying" not in caught.value.message


def test_sign_in_keeps_trusted_sessions_and_drops_others(tmp_path, monkeypatch):
    import json as _json

    from astryx_engine.backends.icloud import ICloudBackend

    backend = ICloudBackend(tmp_path)
    (tmp_path / "trustedexamplecom.session").write_text(_json.dumps({"trust_token": "t"}))
    (tmp_path / "trustedexamplecom.cookiejar").write_text("")
    (tmp_path / "halfexamplecom.session").write_text(_json.dumps({"session_token": "s"}))
    (tmp_path / "halfexamplecom.cookiejar").write_text("")
    seen = {}

    def make(*_a, **_k):
        seen["files"] = sorted(f.name for f in tmp_path.iterdir())
        raise RuntimeError("stop here")

    monkeypatch.setattr(backend, "_make", make)
    with pytest.raises(Exception):
        backend.sign_in("tester@example.com", "not-a-real-password")
    assert seen["files"] == ["trustedexamplecom.cookiejar", "trustedexamplecom.session"]


def test_first_sign_in_start_refused_with_900007_is_sent_once_more(tmp_path, monkeypatch):
    """Apple refuses some accounts' first /signin/init with 400 and -900007 and takes one sent
    straight after with a new key and the refusal's scnt, as icloud.com does. Simulated: no network."""
    import json as _json

    import pyicloud.base as pb
    import requests

    from astryx_engine.backends.icloud import _service

    sent = []

    def fake_post(self, url, json=None, headers=None, **_):
        sent.append({"url": url, "a": json["a"], "scnt": (headers or {}).get("scnt")})
        resp = requests.Response()
        resp.status_code = 200
        resp._content = _json.dumps({"salt": "c2FsdA==", "b": "Yg==", "c": "c", "iteration": 1,
                                     "protocol": "s2k"}).encode()
        resp.headers["Content-Type"] = "application/json"
        return resp

    def refuse_first(self, srp_password):
        self.session.data["scnt"] = "scnt-from-refusal"
        raise _apple_error(400, {"serviceErrors": [{"code": "-900007"}]})

    monkeypatch.setattr(pb.PyiCloudService, "_srp_begin", refuse_first)
    api = _service()("tester@example.com", password="pw", cookie_directory=str(tmp_path), authenticate=False)
    monkeypatch.setattr(type(api.session), "post", fake_post)
    api._srp_begin(pb.SrpPassword("pw"))
    assert len(sent) == 1 and sent[0]["url"].endswith("/signin/init")
    assert sent[0]["scnt"] == "scnt-from-refusal"


def test_other_refusals_are_not_sent_again(tmp_path, monkeypatch):
    import pyicloud.base as pb

    from astryx_engine.backends.icloud import _service

    monkeypatch.setattr(pb.PyiCloudService, "_srp_begin",
                        lambda self, p: (_ for _ in ()).throw(_apple_error(400, {"serviceErrors": [{"code": "-20101"}]})))
    api = _service()("tester@example.com", password="pw", cookie_directory=str(tmp_path), authenticate=False)
    monkeypatch.setattr(type(api), "_srp_init", lambda *a: pytest.fail("must not retry"))
    with pytest.raises(pb.PyiCloudFailedLoginException):
        api._srp_begin(pb.SrpPassword("pw"))


def test_900007_twice_says_so_not_wrong_id():
    from astryx_engine.backends.icloud import _login_refused

    problem = _login_refused(_apple_error(400, {"serviceErrors": [{"code": "-900007"}]}))
    assert problem.code == "sign_in_failed" and "twice" in problem.message


# ---- quick check -----------------------------------------------------------------

def _count_full_reads(engine):
    backend, calls = engine._backend, {"n": 0}
    real = backend.iter_library

    def counted():
        calls["n"] += 1
        yield from real()

    backend.iter_library = counted
    return calls


def _sync(engine, mode):
    engine.library_sync(mode)
    wait_for(lambda: not engine.index.state["running"], 60)
    assert engine.index.state["phase"] == "done", engine.index.state
    return engine.index.state


def _add_photo(engine, new_id):
    import dataclasses

    backend = engine._backend
    newest = max(backend._assets, key=lambda a: a.added)
    asset = dataclasses.replace(newest, id=new_id, added=newest.added + 60, hidden=False, deleted=False,
                                resources={k: dataclasses.replace(r) for k, r in newest.resources.items()})
    backend._assets.append(asset)
    backend._by_id[asset.id] = asset


def test_quick_check_with_nothing_new_skips_the_full_read(synced):
    full = _count_full_reads(synced)
    state = _sync(synced, "quick")
    assert state["mode"] == "quick" and state["found"] == 0 and full["n"] == 0


def test_quick_check_adds_new_photos_without_a_full_read(synced):
    full = _count_full_reads(synced)
    _add_photo(synced, "new-photo-1")
    _add_photo(synced, "new-photo-2")
    state = _sync(synced, "quick")
    assert state["mode"] == "quick" and state["found"] == 2 and full["n"] == 0
    assert synced.index.db.scalar("SELECT COUNT(*) FROM assets WHERE id LIKE 'new-photo-%'") == 2


def test_quick_check_reads_everything_when_something_was_deleted(synced):
    full = _count_full_reads(synced)
    backend = synced._backend
    gone = next(a for a in backend._assets if not a.hidden and not a.deleted)
    backend._assets.remove(gone)
    state = _sync(synced, "quick")
    assert state["mode"] == "full" and full["n"] == 1
    assert synced.index.db.scalar("SELECT COUNT(*) FROM assets WHERE id=?", (gone.id,)) == 0


def test_auto_is_quick_unless_a_week_has_passed(synced):
    import time as _time

    assert _sync(synced, "auto")["mode"] == "quick"
    synced.index.db.set_kv("library.lastFull", _time.time() - 8 * 86400)
    assert _sync(synced, "auto")["mode"] == "full"


def test_auto_reads_everything_the_first_time(engine):
    engine.auth_sign_in("tester@example.com", "secret")
    engine.auth_verify(DEMO_2FA_CODE)
    assert _sync(engine, "auto")["mode"] == "full"


# ---- previews -----------------------------------------------------------------
def _visible_ids(engine, n, offset=0):
    return [r["id"] for r in engine.db.query(
        "SELECT id FROM assets WHERE hidden=0 AND deleted=0 ORDER BY created DESC LIMIT ? OFFSET ?", (n, offset))]


def _age_links(engine):
    engine.db.execute("UPDATE assets SET links_at = 0")


def test_stale_preview_links_are_renewed_in_one_request_per_batch(synced):
    _age_links(synced)
    ids = _visible_ids(synced, 40)
    before = synced._backend.lookups
    assert synced.thumbs_request(ids)["ready"] == {}
    wait_for(lambda: all(synced.thumbs.path_for(i).exists() for i in ids), 20)
    assert synced._backend.lookups - before <= 2  # not 40


def test_tiles_on_screen_now_jump_the_line(synced, monkeypatch):
    import astryx_engine.backends.demo as demo

    monkeypatch.setattr(demo, "THUMB_DELAY", 0.05)
    _age_links(synced)
    earlier = _visible_ids(synced, 300, offset=100)   # scrolled past
    now = _visible_ids(synced, 24)                     # on screen now
    synced.thumbs_request(earlier[:150])
    synced.thumbs_request(earlier[150:], drop=earlier[:150])
    synced.thumbs_request(now, drop=earlier[150:])
    wait_for(lambda: all(synced.thumbs.path_for(i).exists() for i in now), 10)
    fetched = sum(synced.thumbs.path_for(i).exists() for i in earlier)
    assert fetched < 150  # most of the scrolled-past tiles were never fetched


def test_expired_preview_links_that_looked_fresh_are_renewed(synced, monkeypatch):
    import astryx_engine.backends.demo as demo

    monkeypatch.setattr(demo, "THUMB_LINKS_EXPIRE", True)
    monkeypatch.setattr(demo, "LINK_LIFETIME", -1)  # every link already expired…
    ids = _visible_ids(synced, 5)
    synced.db.execute("UPDATE assets SET links_at = ?", (time.time(),))  # …but saved as fresh
    before = synced._backend.lookups
    synced.thumbs_request(ids)
    wait_for(lambda: synced._backend.lookups > before, 10)  # tried, failed, renewed in bulk


# ---- viewer ---------------------------------------------------------------------
def _open_media(engine, aid, timeout=20):
    wait_for(lambda: engine.media_open(aid)["state"] == "ready", timeout)
    return engine.media_open(aid)


def _first(engine, kind):
    return engine.db.scalar("SELECT id FROM assets WHERE kind=? AND hidden=0 AND deleted=0 ORDER BY created LIMIT 1", (kind,))


def test_viewer_gets_a_display_jpeg_for_a_photo(synced):
    from PIL import Image

    r = _open_media(synced, _first(synced, "photo"))
    assert r["kind"] == "photo" and r["path"].endswith(".jpg")
    with Image.open(r["path"]) as img:
        assert img.format == "JPEG" and max(img.size) <= 2560


def test_viewer_gets_a_playable_video(synced):
    from pathlib import Path

    r = _open_media(synced, _first(synced, "video"))
    data = Path(r["path"]).read_bytes()
    assert r["path"].endswith(".mp4") and data[4:8] == b"ftyp"


def test_viewer_uses_the_copy_on_this_pc_without_asking_icloud(synced, tmp_path):
    aid = _first(synced, "photo")
    job = run_job(synced, {"photos": {"assets": [aid]}}, tmp_path / "out")
    wait_job(synced, job)
    before = synced._backend.lookups
    r = _open_media(synced, aid)
    assert r["local"] and r["path"].endswith(".jpg")
    assert synced._backend.lookups == before


def test_signing_out_empties_the_viewer_cache(synced):
    from pathlib import Path

    r = _open_media(synced, _first(synced, "photo"))
    synced.auth_sign_out(forget=True)
    assert not Path(r["path"]).exists()


def _wait_delete(engine, timeout=30):
    wait_for(lambda: not engine.remover.running, timeout)


def test_delete_moves_items_to_recently_deleted(synced):
    ids = [r["id"] for r in synced.db.query(
        "SELECT id FROM assets WHERE hidden=0 AND deleted=0 ORDER BY created LIMIT 3")]
    before = synced.index.summary()["deleted"]["count"]
    res = synced.delete_start({"photos": {"assets": ids}}, freeUp=False)
    assert res["count"] == 3
    _wait_delete(synced)
    assert synced.db.scalar(f"SELECT COUNT(*) FROM assets WHERE deleted=1 AND id IN ('{ids[0]}','{ids[1]}','{ids[2]}')") == 3
    assert synced.index.summary()["deleted"]["count"] == before + 3
    # Already in Recently Deleted: never deleted again (Astryx doesn't erase for good).
    again = synced.delete_preview({"photos": {"assets": ids}}, freeUp=False)
    assert again["count"] == 0 and again["alreadyDeleted"] == 3
    # A full re-read keeps them deleted, the way iCloud would report them.
    assert all(synced._backend._by_id[i].deleted for i in ids)


def test_free_up_only_takes_what_is_safely_on_this_pc(synced, tmp_path):
    rows = synced.db.query("SELECT id, subtype FROM assets WHERE kind='photo' AND hidden=0 AND deleted=0 "
                           "AND subtype='' ORDER BY created LIMIT 4")
    saved, changed, missing, never = [r["id"] for r in rows]
    job = run_job(synced, {"photos": {"assets": [saved, changed, missing]}}, tmp_path / "out")
    wait_job(synced, job)
    path_of = lambda aid: Path(synced.db.scalar(  # noqa: E731
        "SELECT path FROM ledger WHERE ref=? AND variant='original'", (aid,)))
    path_of(changed).write_bytes(b"not the photo any more")
    path_of(missing).unlink()
    sel = {"photos": {"assets": [saved, changed, missing, never]}}
    check = synced.delete_preview(sel, freeUp=True)
    assert (check["count"], check["changed"], check["notOnPc"]) == (1, 2, 1) or \
        (check["count"], check["changed"] + check["notOnPc"]) == (1, 3)
    synced.delete_start(sel, freeUp=True)
    _wait_delete(synced)
    gone = {r["id"] for r in synced.db.query("SELECT id FROM assets WHERE deleted=1")}
    assert saved in gone and not {changed, missing, never} & gone


def test_free_up_keeps_a_live_photo_whose_video_was_not_saved(synced, tmp_path):
    aid = synced.db.scalar("SELECT id FROM assets WHERE subtype='live' AND hidden=0 AND deleted=0 LIMIT 1")
    job = synced.jobs_start({"photos": {"assets": [aid]}}, dict(OPTS, livePhotos=False, batch={"mode": "one"}),
                            str(tmp_path / "out"), "x")
    wait_job(synced, job["id"])
    check = synced.delete_preview({"photos": {"assets": [aid]}}, freeUp=True)
    assert check["count"] == 0 and check["liveMissing"] == 1


def test_delete_moves_a_drive_folder_to_recently_deleted(synced):
    folder = {"id": "x", "name": "Bills", "path": "Documents/Bills", "isFolder": True}
    check = synced.delete_preview({"drive": {"items": [folder]}}, freeUp=False)
    assert check["count"] == 11 and check["bytes"] > 0
    synced.delete_start({"drive": {"items": [folder]}}, freeUp=False)
    _wait_delete(synced)
    names = [e.name for e in synced.planner.drive_list("Documents")]
    assert "Bills" not in names and "Notes.txt" in names


def test_free_up_drive_takes_only_files_saved_on_this_pc(synced, tmp_path):
    folder = {"id": "x", "name": "Archive", "path": "Work/Archive", "isFolder": True}
    saved = [e for e in synced.planner.drive_list("Work/Archive")][:3]
    job = run_job(synced, {"drive": {"items": [{"id": e.id, "name": e.name, "path": e.path, "isFolder": False,
                                                "size": e.size, "modified": e.modified} for e in saved]}},
                  tmp_path / "out")
    wait_job(synced, job)
    check = synced.delete_preview({"drive": {"items": [folder]}}, freeUp=True)
    assert (check["count"], check["notOnPc"]) == (3, 4)
    synced.delete_start({"drive": {"items": [folder]}}, freeUp=True)
    _wait_delete(synced)
    left = {e.name for e in synced.planner.drive_list("Work/Archive")}
    assert len(left) == 4 and not {e.name for e in saved} & left


def test_viewer_plays_a_live_photos_motion(synced):
    aid = synced.db.scalar("SELECT id FROM assets WHERE subtype='live' AND hidden=0 AND deleted=0 LIMIT 1")
    r = _open_media(synced, aid + "#live")
    data = Path(r["path"]).read_bytes()
    assert r["kind"] == "motion" and r["path"].endswith("-live.mp4") and data[4:8] == b"ftyp"
    # The still is kept apart from the motion.
    assert _open_media(synced, aid)["path"].endswith(".jpg")
    plain = _first(synced, "photo")
    if synced.db.scalar("SELECT subtype FROM assets WHERE id=?", (plain,)) != "live":
        with pytest.raises(BackendError):
            synced.media_open(plain + "#live")


def test_quick_check_finds_recently_added_in_this_pyicloud(tmp_path, monkeypatch):
    """pyicloud keeps recently_added on the library (a method), not on the Photos service."""
    from types import SimpleNamespace

    from astryx_engine.backends.icloud import ICloudBackend

    class Library:
        def recently_added(self):
            return SimpleNamespace(photos=iter([]))

    class Service:  # like pyicloud's PhotosService: no recently_added of its own
        def _get_root_library(self):
            return Library()

    backend = ICloudBackend(tmp_path)
    monkeypatch.setattr(ICloudBackend, "_photos", property(lambda self: Service()))
    assert list(backend.iter_recent()) == []
    monkeypatch.setattr(ICloudBackend, "_photos", property(lambda self: SimpleNamespace()))
    with pytest.raises(NotImplementedError):  # then the quick check falls back to a full read
        list(backend.iter_recent())


def _refresh(engine, scope):
    engine.library_refresh_scope(scope)
    wait_for(lambda: not engine.index.scope_info(scope)["running"], 60)
    return engine.index.scope_info(scope)


def test_refreshing_one_album_picks_up_new_photos_without_a_full_read(synced):
    calls = _count_full_reads(synced)
    album = synced.db.one("SELECT id, count FROM albums WHERE kind='user' ORDER BY sort LIMIT 1")
    _add_photo(synced, "NEWALBUM1")
    synced._backend._membership[album["id"]].insert(0, "NEWALBUM1")
    info = _refresh(synced, f"album:{album['id']}")
    assert calls["n"] == 0
    assert info["count"] == album["count"] + 1 and info["bytes"] > 0 and info["syncedAt"]
    assert synced.db.scalar("SELECT 1 FROM album_assets WHERE album_id=? AND asset_id='NEWALBUM1'", (album["id"],))
    # It's in the main library too now.
    assert synced.db.scalar("SELECT hidden=0 AND deleted=0 FROM assets WHERE id='NEWALBUM1'") == 1


def test_refreshing_recently_deleted_drops_what_was_erased(synced):
    gone = synced.db.scalar("SELECT id FROM assets WHERE deleted=1 LIMIT 1")
    before = synced.index.scope_info("deleted")["count"]
    synced._backend._membership["smart-Recently Deleted"].remove(gone)
    info = _refresh(synced, "deleted")
    assert info["count"] == before - 1
    assert not synced.db.scalar("SELECT 1 FROM assets WHERE id=?", (gone,))


def test_library_refresh_is_the_quick_check(synced):
    calls = _count_full_reads(synced)
    synced.library_refresh_scope("library")
    wait_for(lambda: not synced.index.state["running"], 60)
    assert synced.index.state["mode"] == "quick" and calls["n"] == 0


def test_sidebar_album_counts_match_what_the_album_page_shows(synced):
    # Mark some of an album's items as deleted here (as after deleting them in Astryx).
    album = synced.db.one("SELECT id FROM albums WHERE kind='user' ORDER BY sort LIMIT 1")
    some = [r["asset_id"] for r in synced.db.query(
        "SELECT asset_id FROM album_assets WHERE album_id=? LIMIT 3", (album["id"],))]
    with synced.db.tx() as c:
        c.executemany("UPDATE assets SET deleted=1 WHERE id=?", [(i,) for i in some])
    for a in synced.index.albums():
        page = synced.index.scope_info(f"album:{a['id']}")
        assert a["count"] == page["count"], a["name"]
        assert a["bytes"] == page["bytes"], a["name"]


def test_a_photo_restored_on_another_device_leaves_recently_deleted(synced):
    restored = synced.db.scalar("SELECT id FROM assets WHERE deleted=1 LIMIT 1")
    backend = synced._backend
    asset = backend._by_id[restored]
    asset.deleted = False
    backend._membership["smart-Recently Deleted"].remove(restored)
    if asset not in backend._assets:
        backend._assets.append(asset)
    _sync(synced, "full")
    assert synced.db.scalar("SELECT deleted FROM assets WHERE id=?", (restored,)) == 0


def test_library_filters_combine(synced):
    idx = synced.index
    n = lambda kind: idx.timeline("library", kind)["count"]  # noqa: E731
    videos, favs = n("video"), n("favorite")
    both = synced.db.scalar("SELECT COUNT(*) FROM assets WHERE hidden=0 AND deleted=0 AND kind='video' AND favorite=1")
    assert n("video,favorite") == videos + favs - both
    shots = n("screenshot")
    assert shots > 0 and shots == synced.db.scalar(
        "SELECT COUNT(*) FROM assets WHERE hidden=0 AND deleted=0 AND subtype='screenshot'")
    loose = n("noalbum")
    in_album = synced.db.scalar(
        "SELECT COUNT(DISTINCT m.asset_id) FROM album_assets m JOIN albums a ON a.id=m.album_id "
        "JOIN assets s ON s.id=m.asset_id WHERE a.kind='user' AND s.hidden=0 AND s.deleted=0")
    assert loose == n("all") - in_album and loose > 0
    assert n("all") == n("nonsense")  # unknown filters are ignored
    assert len(idx.asset_ids("library", "video,favorite")) == n("video,favorite")


def _leak_hidden(engine, monkeypatch):
    """Make the demo behave like iCloud: hidden items also turn up in the main and recent lists."""
    import dataclasses

    backend = engine._backend
    hidden = [a for a in backend._assets if a.hidden][:5]
    assert hidden
    plain = [dataclasses.replace(a, hidden=False) for a in hidden]  # listed without the flag
    real_lib, real_recent = backend.iter_library, backend.iter_recent

    def lib():
        yield from real_lib()
        yield from plain

    def recent():
        yield from plain
        yield from real_recent()

    monkeypatch.setattr(backend, "iter_library", lib)
    monkeypatch.setattr(backend, "iter_recent", recent)
    return [a.id for a in hidden]


def _shown_outside_hidden(engine, ids):
    q = ",".join("?" * len(ids))
    return engine.db.scalar(f"SELECT COUNT(*) FROM assets WHERE id IN ({q}) AND hidden=0", ids)


def test_hidden_items_stay_only_in_hidden(synced, monkeypatch):
    ids = _leak_hidden(synced, monkeypatch)
    _sync(synced, "full")
    assert _shown_outside_hidden(synced, ids) == 0
    synced.library_sync("quick")
    wait_for(lambda: not synced.index.state["running"], 60)
    assert _shown_outside_hidden(synced, ids) == 0
    album = synced.db.scalar("SELECT id FROM albums WHERE kind='user' ORDER BY sort LIMIT 1")
    _refresh(synced, f"album:{album}")
    assert _shown_outside_hidden(synced, ids) == 0
    library = set(synced.index.asset_ids("library", "all"))
    assert not library & set(ids)
    assert set(ids) <= set(synced.index.asset_ids("hidden", "all"))


def test_hidden_marks_lost_in_older_versions_are_repaired_once(synced):
    ids = [r["id"] for r in synced.db.query("SELECT id FROM assets WHERE hidden=1 LIMIT 4")]
    with synced.db.tx() as c:  # what 1.10.1 to 1.11.0 could leave behind
        c.executemany("UPDATE assets SET hidden=0 WHERE id=?", [(i,) for i in ids])
    synced.db.set_kv("library.marksFixed", None)
    synced.library_sync("quick")
    wait_for(lambda: not synced.index.state["running"], 60)
    wait_for(lambda: synced.db.get_kv("library.marksFixed"), 60)
    assert _shown_outside_hidden(synced, ids) == 0


# ---- found in the 1.11 audit ------------------------------------------------------------------
def test_free_up_keeps_a_photo_whose_edits_were_not_saved(synced, tmp_path):
    import json

    aid = next(r["id"] for r in synced.db.query(
        "SELECT id, resources FROM assets WHERE kind='photo' AND hidden=0 AND deleted=0 AND subtype=''")
        if "edited" in json.loads(r["resources"]))
    wait_job(synced, run_job(synced, {"photos": {"assets": [aid]}}, tmp_path / "out"))  # editedVersions off
    check = synced.delete_preview({"photos": {"assets": [aid]}}, freeUp=True)
    assert check["count"] == 0 and check["editsMissing"] == 1
    job = synced.jobs_start({"photos": {"assets": [aid]}}, dict(OPTS, editedVersions=True, batch={"mode": "one"}),
                            str(tmp_path / "out"), "x")
    wait_job(synced, job["id"])
    assert synced.delete_preview({"photos": {"assets": [aid]}}, freeUp=True)["count"] == 1


def test_contacts_are_exported_fresh_every_time(synced, tmp_path):
    dest = tmp_path / "out"
    sel = {"extras": {"contacts": True}}
    wait_job(synced, run_job(synced, sel, dest))
    vcf = dest / "Contacts & Calendars" / "Contacts.vcf"
    vcf.write_text("BEGIN:VCARD\nEND:VCARD\n", encoding="utf-8")  # stands in for an older export
    snap = wait_job(synced, run_job(synced, sel, dest))
    assert snap["status"] == "done"
    assert vcf.read_text(encoding="utf-8").count("BEGIN:VCARD") == 146


def test_deleting_a_hidden_item_leaves_hidden(synced):
    aid = synced.db.scalar("SELECT id FROM assets WHERE hidden=1 AND deleted=0 LIMIT 1")
    before = synced.index.summary()["hidden"]["count"]
    synced.delete_start({"photos": {"assets": [aid]}}, freeUp=False)
    _wait_delete(synced)
    assert aid not in synced.index.asset_ids("hidden")
    assert aid in synced.index.asset_ids("deleted")
    assert synced.index.summary()["hidden"]["count"] == before - 1


def test_a_failed_hidden_read_keeps_hidden_items(synced, monkeypatch):
    before = set(synced.index.asset_ids("hidden"))
    backend = synced._backend
    real = backend.iter_album

    def flaky(album_id):
        if album_id == "smart-Hidden":
            raise BackendError("network", "iCloud didn't answer")
        yield from real(album_id)

    monkeypatch.setattr(backend, "iter_album", flaky)
    _sync(synced, "full")
    assert set(synced.index.asset_ids("hidden")) == before and before


def test_files_removed_from_this_pc_are_offered_again(synced, tmp_path):
    aid = synced.db.scalar("SELECT id FROM assets WHERE kind='photo' AND hidden=0 AND deleted=0 AND subtype='' LIMIT 1")
    wait_job(synced, run_job(synced, {"photos": {"assets": [aid]}}, tmp_path / "out"))
    assert aid not in synced.index.asset_ids("library", fresh=True)
    Path(synced.db.scalar("SELECT path FROM ledger WHERE ref=? AND variant='original'", (aid,))).unlink()
    assert synced.index.check_on_pc() >= 1
    assert aid in synced.index.asset_ids("library", fresh=True)


def test_a_new_folder_layout_does_not_download_a_second_copy(synced, tmp_path):
    aid = synced.db.scalar("SELECT id FROM assets WHERE kind='photo' AND hidden=0 AND deleted=0 AND subtype='' LIMIT 1")
    dest = tmp_path / "out"
    wait_job(synced, run_job(synced, {"photos": {"assets": [aid]}}, dest))
    job = synced.jobs_start({"photos": {"assets": [aid]}}, dict(OPTS, layout="flat", batch={"mode": "one"}), str(dest), "x")
    snap = wait_job(synced, job["id"])
    assert snap["status"] == "done"
    assert sum(1 for p in dest.rglob("*") if p.is_file()) == 1


def test_space_check_ignores_files_already_there(synced, tmp_path, monkeypatch):
    import astryx_engine.downloader as dl

    dest = tmp_path / "o"
    sel = {"photos": {"months": [synced.db.scalar("SELECT MAX(ym) FROM assets WHERE hidden=0 AND deleted=0")]}}
    wait_job(synced, run_job(synced, sel, dest))
    monkeypatch.setattr(dl, "disk_info", lambda p: {"ok": True, "free": 1000, "drive": "Z:"})
    snap = wait_job(synced, run_job(synced, sel, dest))
    assert snap["status"] == "done", snap.get("note")


def test_select_all_while_searching_picks_only_the_matches(synced):
    name = synced.db.scalar("SELECT filename FROM assets WHERE hidden=0 AND deleted=0 LIMIT 1")
    term = name[:6]
    shown = synced.index.timeline("library", "all", search=term)["count"]
    assert 0 < len(synced.library_ids("library", "all", search=term)) == shown < synced.index.summary()["count"]


def test_shared_albums_show_their_photos_but_never_in_your_library(synced, tmp_path):
    sid = synced.db.scalar("SELECT id FROM albums WHERE kind='shared'")
    ids = synced.index.asset_ids(f"album:{sid}")
    assert len(ids) == 24
    assert not set(ids) & set(synced.index.asset_ids("library"))
    assert next(a for a in synced.index.albums() if a["id"] == sid)["count"] == 24
    check = synced.delete_preview({"photos": {"albums": [sid]}}, freeUp=False)
    assert check["count"] == 0 and check["sharedByOthers"] == 24
    snap = wait_job(synced, run_job(synced, {"photos": {"albums": [sid]}}, tmp_path / "out"))
    assert snap["status"] == "done" and snap["failedItems"] == 0


def test_sort_by_size_lists_biggest_first(synced):
    t = synced.library_timeline("library", "all", sort="size")
    assert len(t["sections"]) == 1 and t["count"] == synced.index.summary()["count"]
    items = synced.library_assets("library", "all", 0, 500, sort="size")["items"]
    sizes = [i["size"] for i in items]
    assert sizes == sorted(sizes, reverse=True)
    small = [i["size"] for i in synced.library_assets("library", "all", 0, 500, sort="size-asc")["items"]]
    assert small == sorted(small) and small[0] <= sizes[-1]


def test_photos_filter_leaves_out_screenshots(synced):
    photos = set(synced.library_ids("library", "photo"))
    shots = set(synced.library_ids("library", "screenshot"))
    assert photos and shots and not photos & shots
    both = set(synced.library_ids("library", "photo,screenshot"))
    assert both == photos | shots


def test_copies_of_hidden_items_stay_out_of_view(synced, monkeypatch):
    """iCloud can hold a hidden photo twice: the copy outside Hidden has its own record."""
    import dataclasses

    backend = synced._backend
    hidden = [a for a in backend._assets if a.hidden and not a.deleted][:6]
    assert hidden
    # Half share the original (a duplicate), half are the same file imported again.
    copies = [dataclasses.replace(a, id=f"COPY{n}", hidden=False,
                                  master_id=a.master_id if n % 2 == 0 else f"M-COPY{n}")
              for n, a in enumerate(hidden)]
    real_lib = backend.iter_library

    def lib():
        yield from real_lib()
        yield from copies

    monkeypatch.setattr(backend, "iter_library", lib)
    monkeypatch.setattr(backend, "count_library", lambda: sum(1 for _ in lib()))
    _sync(synced, "full")
    ids = {c.id for c in copies}
    for kind in ("all", "photo", "video", "screenshot", "favorite", "live"):
        assert not ids & set(synced.index.asset_ids("library", kind)), kind
    for album in synced.db.query("SELECT id FROM albums WHERE name NOT IN ('Hidden','Recently Deleted')"):
        assert not ids & set(synced.index.asset_ids(f"album:{album['id']}")), album["id"]
    assert not ids & set(synced.index.asset_ids("hidden"))  # Hidden shows each item once
    assert {a.id for a in hidden} <= set(synced.index.asset_ids("hidden"))
    assert synced.index.summary()["count"] == len(synced.index.asset_ids("library"))
    # Unhidden in iCloud: the copies come back with it.
    with synced.db.tx() as c:
        c.executemany("UPDATE assets SET hidden=0 WHERE id=?", [(a.id,) for a in hidden])
    synced.index.mark_twins()
    assert ids <= set(synced.index.asset_ids("library"))


def test_new_hidden_items_from_the_recent_list_never_show(synced, monkeypatch):
    """iCloud's recently-added list includes hidden items. A new one must not show, even when the
    full read that would follow fails part way."""
    import dataclasses
    from astryx_engine.backends.base import BackendError

    backend = synced._backend
    hidden = [a for a in backend._assets if a.hidden and not a.deleted][:5]
    ids = [a.id for a in hidden]
    q = ",".join("?" * len(ids))
    with synced.db.tx() as c:  # never seen before
        c.execute(f"DELETE FROM assets WHERE id IN ({q})", ids)
    plain = [dataclasses.replace(a, hidden=False) for a in hidden]
    real_recent = backend.iter_recent

    def recent():
        yield from plain
        yield from real_recent()

    def broken():
        raise BackendError("network", "Lost the connection.")
        yield  # noqa

    monkeypatch.setattr(backend, "iter_recent", recent)
    monkeypatch.setattr(backend, "iter_library", broken)
    synced.library_sync("quick")
    wait_for(lambda: not synced.index.state["running"], 60)
    assert not set(ids) & set(synced.index.asset_ids("library"))
    assert set(ids) <= set(synced.index.asset_ids("hidden"))
