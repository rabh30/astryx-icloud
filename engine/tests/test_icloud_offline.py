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
