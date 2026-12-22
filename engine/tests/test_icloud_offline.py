"""The real iCloud adapter, checked without any network access or account."""

from __future__ import annotations

from pyicloud import exceptions as ex

from astryx_engine.backends import BackendError, TransientError
from astryx_engine.backends.icloud import ICloudBackend


def test_restore_without_saved_account_is_signed_out(tmp_path):
    b = ICloudBackend(tmp_path)
    assert b.restore().status == "signedOut"


def test_errors_become_plain_messages(tmp_path):
    t = ICloudBackend._translate
    # With no reply from Apple attached, Astryx must not claim the password was wrong.
    assert t(ex.PyiCloudFailedLoginException("x")).code == "sign_in_failed"
    assert isinstance(t(ex.PyiCloudConnectionException("x")), TransientError)
    assert t(ex.PyiCloudServiceUnavailable("x")).code == "adp"
    err = t(ex.PyiCloudAPIResponseException("boom", 503))
    assert isinstance(err, TransientError)
    assert isinstance(t(ValueError("odd")), BackendError)


def test_methods_refuse_politely_when_signed_out(tmp_path):
    b = ICloudBackend(tmp_path)
    for call in (lambda: b.count_library(), lambda: b.drive_list(""), lambda: b.contacts()):
        try:
            call()
        except BackendError as e:
            assert e.code == "signed_out"
        else:
            raise AssertionError("expected signed_out")


def _fake_video(duration_ms):
    from datetime import datetime, timezone
    from types import SimpleNamespace

    return SimpleNamespace(
        id="vid-1", master_id="m-1", filename="IMG_0001.MOV", item_type="movie", size=5_000_000,
        dimensions=(1920, 1080), asset_date=datetime(2024, 5, 1, tzinfo=timezone.utc),
        added_date=datetime(2024, 5, 1, tzinfo=timezone.utc), master_record={"fields": {}},
        asset_record={"fields": {"duration": {"value": duration_ms}}},
        versions={
            "original": {"filename": "IMG_0001.MOV", "size": 5_000_000, "url": "https://x/original.mov"},
            "thumb": {"url": "https://x/small-video.mp4"},          # resVidSmall: a video, not a picture
            "thumb_image": {"url": "https://x/still.jpg"},           # resJPEGThumb
        },
    )


def test_video_tiles_use_the_still_preview_not_the_small_video(tmp_path):
    from astryx_engine.backends.icloud import ICloudBackend

    asset = ICloudBackend(tmp_path)._convert(_fake_video(43735))
    assert asset.thumb_url == "https://x/still.jpg"


def test_video_length_is_read_as_milliseconds(tmp_path):
    from astryx_engine.backends.icloud import ICloudBackend

    asset = ICloudBackend(tmp_path)._convert(_fake_video(43735))
    assert abs(asset.duration - 43.735) < 1e-6


def test_saved_video_lengths_are_fixed_once(tmp_path):
    from astryx_engine.api import Engine
    from astryx_engine.config import AppPaths

    paths = AppPaths(tmp_path / "data").ensure()
    eng = Engine(paths)
    eng.db.execute("INSERT INTO assets(id, filename, kind, created, ym, duration) VALUES('v','a.mov','video',0,202401,43735)")
    eng.db.execute("DELETE FROM kv WHERE key='fix.videoDurationMs'")
    eng.shutdown()
    eng = Engine(paths)
    try:
        assert abs(eng.db.scalar("SELECT duration FROM assets WHERE id='v'") - 43.735) < 1e-6
    finally:
        eng.shutdown()
    eng = Engine(paths)
    try:
        assert abs(eng.db.scalar("SELECT duration FROM assets WHERE id='v'") - 43.735) < 1e-6  # not divided again
    finally:
        eng.shutdown()
