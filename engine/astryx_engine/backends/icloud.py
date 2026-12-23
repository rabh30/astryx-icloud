"""The real thing: Apple iCloud through the pyicloud library.

Sign-in uses Apple's own password protocol (SRP) and two-factor flow, as
implemented by pyicloud. The password is held in memory only while signing in
and is never written anywhere. What stays on disk is Apple's session cookie,
in the app's private data folder, so the app can reconnect without asking for
the password again until Apple expires the session (about every 60 days).

File content is fetched with a separate plain HTTP session: the download links
Apple hands out are pre-signed and short-lived, so they need no account
cookies, and keeping big transfers off pyicloud's session means its session
file isn't rewritten for every chunk of every photo.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections.abc import Callable, Iterator
from datetime import datetime
from pathlib import Path
from typing import Any

import requests
from requests.adapters import HTTPAdapter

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

log = logging.getLogger(__name__)

SMART_NAMES = {"Favorites", "Hidden", "Recently Deleted", "Panoramas", "Screenshots", "Slo-mo", "Time-lapse",
               "Bursts", "Live", "Videos"}
SUBTYPE_BY_ALBUM = {"Panoramas": "panorama", "Screenshots": "screenshot", "Slo-mo": "slomo",
                    "Time-lapse": "timelapse", "Bursts": "burst"}
CHUNK = 256 * 1024


def _ts(value: Any) -> int:
    if isinstance(value, datetime):
        return int(value.timestamp())
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _apple_reply(err: BaseException) -> tuple[int | None, list[str], list[str]]:
    """Find Apple's HTTP reply behind a sign-in error: status, Apple's error codes and messages.

    The library wraps the reply in one or more exceptions; walk the chain to reach it.
    """
    seen: set[int] = set()
    todo: list[BaseException | None] = [err]
    while todo:
        e = todo.pop(0)
        if e is None or id(e) in seen:
            continue
        seen.add(id(e))
        candidates = [getattr(e, "response", None), *[a for a in getattr(e, "args", ()) if hasattr(a, "status_code")]]
        for resp in candidates:
            status = getattr(resp, "status_code", None)
            if not isinstance(status, int):
                continue
            codes: list[str] = []
            messages: list[str] = []
            try:
                body = resp.json()
            except Exception:  # noqa: BLE001 - not JSON
                body = None
            if isinstance(body, dict):
                for item in body.get("serviceErrors") or []:
                    if isinstance(item, dict):
                        if item.get("code") is not None:
                            codes.append(str(item["code"]))
                        if isinstance(item.get("message"), str):
                            messages.append(item["message"])
            return status, codes, messages
        todo += [e.__cause__, e.__context__, *[a for a in getattr(e, "args", ()) if isinstance(a, BaseException)]]
    return None, [], []


FIRST_START_REFUSED = "-900007"
_service_class: Any = None


def _service() -> Any:
    """pyicloud's service, plus the one retry icloud.com makes that pyicloud doesn't.

    For some accounts Apple answers the first `/signin/init` with HTTP 400 and service error
    -900007, then accepts one sent straight after with a new SRP key and the scnt from the
    refusal. icloud.com's own sign-in does exactly that, and so do icloudpd (1.36.0, issue 1499)
    and Skykeep; pyicloud stops at the first refusal. The session keeps the refusal's scnt (it
    records headers before raising), so the second request carries it.
    """
    global _service_class
    if _service_class is not None:
        return _service_class
    import pyicloud.base as pb

    class AstryxService(pb.PyiCloudService):
        def _srp_begin(self, srp_password):  # type: ignore[override]
            try:
                return super()._srp_begin(srp_password)
            except pb.PyiCloudFailedLoginException as err:
                status, codes, _ = _apple_reply(err)
                if status != 400 or FIRST_START_REFUSED not in codes:
                    raise
                log.info("Apple refused the first sign-in start (HTTP 400, %s); sending it once more",
                         FIRST_START_REFUSED)
                return self._srp_init(srp_password)

        def _srp_init(self, srp_password):
            pb.srp.rfc5054_enable()
            pb.srp.no_username_in_x()
            try:
                usr = pb.srp.User(self.account_name, srp_password, hash_alg=pb.srp.SHA256, ng_type=pb.srp.NG_2048)
                uname, a_public = usr.start_authentication()
                data = {"a": pb.b64_encode(a_public), pb.ACCOUNT_NAME: uname,
                        "protocols": [p.value for p in pb.SrpProtocolType]}
                response = self.session.post(f"{self._auth_endpoint}/signin/init", json=data,
                                             headers=self._get_auth_headers())
                response.raise_for_status()
            except pb.PyiCloudConnectionException:
                raise
            except (pb.PyiCloudAPIResponseException, pb.HTTPError, pb.PyiCloudPasswordException) as error:
                if pb._is_server_error(error):
                    raise
                raise pb.PyiCloudFailedLoginException("Failed to initiate srp authentication.", error) from error
            return usr, uname, data, response

    _service_class = AstryxService
    return _service_class


def _login_refused(err: BaseException) -> BackendError:
    """Turn a refused sign-in into what Apple actually said, not always "wrong password"."""
    status, codes, messages = _apple_reply(err)
    # Status and Apple's error codes only: nothing that identifies the person.
    log.warning("Sign-in refused: HTTP %s, Apple codes %s, %s", status, codes or "none", type(err).__name__)
    said = f" Apple said: “{messages[0]}”" if messages else ""
    ref = f" (HTTP {status}{', code ' + codes[0] if codes else ''})" if status else ""
    if "-20209" in codes:
        return BackendError("locked", "Apple has locked this Apple ID for now. Unlock it at iforgot.apple.com, "
                                      f"then try again.{ref}")
    if "-20283" in codes:
        return BackendError("refused", "Apple won’t accept this password here. If it’s an app-specific password, "
                                       f"use your normal Apple Account password instead.{said}{ref}")
    if status == 401 or "-20101" in codes:
        return BackendError("bad_credentials", "Apple says that Apple ID or password isn’t right. Use the email "
                                               f"you sign in to icloud.com with, and check Caps Lock.{ref}")
    if status == 403:
        return BackendError("refused", "Apple is refusing sign-ins for this Apple ID right now, usually after "
                                       f"several tries in a row. Wait 15 minutes, then try again.{said}{ref}")
    if status == 412:
        return BackendError("account_review", "Apple wants you to review your Apple Account first. Sign in at "
                                              "account.apple.com, finish any prompts there, then try again."
                                              f"{said}{ref}")
    if FIRST_START_REFUSED in codes:
        return BackendError("sign_in_failed", "Apple refused to start the sign-in twice in a row. Wait a minute, "
                                              f"then try again.{ref}")
    if status == 400:
        return BackendError("bad_id", "Apple didn’t accept that Apple ID. Enter the full email address, or a "
                                      f"phone number starting with + and the country code.{said}{ref}")
    if status is None:
        return BackendError("sign_in_failed", "Sign-in stopped before Apple answered. Check your internet "
                                              "connection, then try again.")
    return BackendError("sign_in_failed", f"Apple turned down the sign-in.{said}{ref}")


class ICloudBackend(Backend):
    name = "icloud"

    def __init__(self, session_dir: Path) -> None:
        self._dir = session_dir
        self._account_file = session_dir / "account.json"
        self._api: Any = None
        self._albums: dict[str, Any] = {}
        self._api_lock = threading.RLock()
        self.master_of: Callable[[str], str | None] = lambda _id: None
        self._http = requests.Session()
        adapter = HTTPAdapter(pool_connections=4, pool_maxsize=24, max_retries=0)
        self._http.mount("https://", adapter)
        self._http.headers["User-Agent"] = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " \
                                           "(KHTML, like Gecko) Chrome/130.0 Safari/537.36"

    # ---- errors ----------------------------------------------------------
    @staticmethod
    def _translate(err: Exception) -> BackendError:
        from pyicloud import exceptions as ex

        if isinstance(err, BackendError):
            return err
        if isinstance(err, ex.PyiCloudAccountLockedException):
            return BackendError("locked", "Apple has locked this Apple ID. Unlock it at iforgot.apple.com, then try again.")
        if isinstance(err, ex.PyiCloudFailedLoginException):
            return _login_refused(err)
        if isinstance(err, ex.PyiCloudConnectionException):
            return TransientError("offline", "Couldn’t reach iCloud. Check your internet connection.")
        if isinstance(err, ex.PyiCloudAcceptTermsException):
            return BackendError("terms", "Apple needs you to accept new terms. Sign in at icloud.com once, then try again.")
        if isinstance(err, (ex.PyiCloudServiceUnavailable, ex.PyiCloudPCSTimeoutException)):
            return BackendError("adp", "iCloud didn’t allow access to this data. If Advanced Data Protection is on, "
                                       "turn on “Access iCloud Data on the Web” in Settings › [your name] › iCloud "
                                       "on your iPhone, then try again.")
        if isinstance(err, ex.PyiCloudServiceNotActivatedException):
            return BackendError("not_activated", "This iCloud service isn’t set up for your Apple ID.")
        if isinstance(err, (ex.PyiCloud2FARequiredException, ex.PyiCloudAuthRequiredException)):
            return BackendError("signed_out", "Your iCloud session has ended. Sign in again to continue.")
        if isinstance(err, ex.PyiCloudAPIResponseException):
            if ex.is_server_error(err):
                return TransientError("apple_down", "iCloud is having trouble right now. Astryx will keep trying.",
                                      retry_after=30)
            return BackendError("api", f"iCloud returned an error: {err.reason or err}")
        if isinstance(err, (requests.ConnectionError, requests.Timeout)):
            return TransientError("network", "The connection dropped.")
        return BackendError("unexpected", str(err) or err.__class__.__name__)

    def _make(self, apple_id: str, password: str | None, authenticate: bool):
        return _service()(apple_id, password=password, cookie_directory=str(self._dir), with_family=False,
                           refresh_interval=None, authenticate=authenticate)

    # ---- account -------------------------------------------------------
    def _saved_apple_id(self) -> str:
        try:
            return json.loads(self._account_file.read_text(encoding="utf-8")).get("appleId", "")
        except (OSError, ValueError):
            return ""

    def restore(self) -> AuthResult:
        apple_id = self._saved_apple_id()
        if not apple_id:
            return AuthResult("signedOut")
        try:
            with self._api_lock:
                api = self._make(apple_id, None, authenticate=False)
                status = api.get_auth_status()
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err
        if status.get("authenticated") and status.get("trusted_session") and not status.get("requires_2fa"):
            self._api = api
            self._albums = {}
            return AuthResult("signedIn", account=self.account())
        return AuthResult("signedOut", account={"appleId": apple_id})

    def sign_in(self, apple_id: str, password: str) -> AuthResult:
        apple_id = apple_id.strip()
        if not apple_id or not password:
            raise BackendError("bad_credentials", "Enter your Apple ID and password.")
        self._drop_untrusted_sessions()
        try:
            with self._api_lock:
                api = self._make(apple_id, password, authenticate=True)
        except Exception as err:  # noqa: BLE001
            problem = self._translate(err)
            if problem.code not in ("offline", "network"):
                # A half-finished login (for example a code request that never completed) can make
                # Apple refuse the next attempt too, so the next try starts from a clean session.
                self._forget_session_files()
            if isinstance(problem, TransientError) and problem.code == "apple_down":
                status, codes, _ = _apple_reply(err)
                log.warning("Sign-in hit an Apple server error: HTTP %s, Apple codes %s", status, codes or "none")
                problem = BackendError("apple_down", "Apple’s sign-in service had a problem. Wait a few minutes, "
                                                     f"then try again.{f' (HTTP {status})' if status else ''}")
            raise problem from err
        self._api = api
        self._albums = {}
        self._account_file.write_text(json.dumps({"appleId": apple_id.lower()}), encoding="utf-8")
        if api.requires_2fa:
            return self._start_2fa(api)
        if api.requires_2sa:
            devices = api.trusted_devices or []
            if not devices or not api.send_verification_code(devices[0]):
                raise BackendError("2sa", "Apple asked for a verification code but couldn’t send one.")
            self._legacy_device = devices[0]
            return AuthResult("needs2fa", delivery="sms" if devices[0].get("phoneNumber") else "trusted_device")
        return AuthResult("signedIn", account=self.account())

    def _drop_untrusted_sessions(self) -> None:
        """Remove sessions left by logins that never finished, so they can't confuse a fresh one.

        A session Apple trusted (it holds a trust token) is kept: it saves asking for a code again.
        """
        for f in self._dir.glob("*.session"):
            try:
                trusted = bool(json.loads(f.read_text(encoding="utf-8") or "{}").get("trust_token"))
            except (OSError, ValueError, AttributeError):
                trusted = False
            if not trusted:
                for leftover in (f, f.with_suffix(".cookiejar")):
                    try:
                        leftover.unlink()
                    except OSError:
                        pass

    def _forget_session_files(self) -> None:
        for f in self._dir.glob("*"):
            if f.is_file() and f.name != self._account_file.name:
                try:
                    f.unlink()
                except OSError:
                    pass

    def _start_2fa(self, api: Any) -> AuthResult:
        from pyicloud import exceptions as ex

        try:
            if list(getattr(api, "fido2_devices", []) or []) or getattr(api, "security_key_names", None):
                raise BackendError("security_key", "This Apple ID uses a security key. Astryx can’t use security "
                                                   "keys yet; remove the key requirement or sign in another way.")
            if not api.request_2fa_code():
                if api.two_factor_delivery_method == "security_key":
                    raise BackendError("security_key", "This Apple ID needs a security key to sign in.")
                api.use_existing_trusted_device_code()
        except ex.PyiCloudNoTrustedNumberAvailable as err:
            raise BackendError("no_trusted", "Apple couldn’t find a trusted device or phone number for this "
                                             "Apple ID.") from err
        except ex.PyiCloudAPIResponseException:
            api.use_existing_trusted_device_code()
        except BackendError:
            raise
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err
        method = getattr(api, "two_factor_delivery_method", "trusted_device") or "trusted_device"
        return AuthResult("needs2fa", delivery="sms" if method == "sms" else "trusted_device")

    def verify_2fa(self, code: str) -> AuthResult:
        from pyicloud import exceptions as ex

        api = self._api
        if api is None:
            raise BackendError("no_challenge", "Sign in again to get a new code.")
        code = "".join(ch for ch in code if ch.isdigit())
        try:
            with self._api_lock:
                if getattr(self, "_legacy_device", None) is not None:
                    ok = api.validate_verification_code(self._legacy_device, code)
                else:
                    ok = api.validate_2fa_code(code)
                if ok and not api.is_trusted_session:
                    api.trust_session()
        except ex.PyiCloudTrustedDeviceChallengeRequiredException as err:
            self._start_2fa(api)
            raise BackendError("code_expired", "That code has expired. We’ve asked Apple for a new one.") from err
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err
        if not ok:
            raise BackendError("bad_code", "That code isn’t right. Check your device and try again.")
        self._legacy_device = None
        return AuthResult("signedIn", account=self.account())

    def resend_2fa(self) -> AuthResult:
        if self._api is None:
            raise BackendError("no_challenge", "Sign in again to get a new code.")
        self._api._two_factor_code_requested = False  # allow a fresh request
        return self._start_2fa(self._api)

    def sign_out(self) -> None:
        api, self._api = self._api, None
        self._albums = {}
        if api is not None:
            try:
                api.logout(keep_trusted=False, clear_local_session=True)
            except Exception:  # noqa: BLE001
                pass
        for f in self._dir.glob("*"):
            if f.is_file() and f.name != ".keep":
                try:
                    f.unlink()
                except OSError:
                    pass

    def account(self) -> dict[str, Any]:
        api = self._api
        out: dict[str, Any] = {"appleId": self._saved_apple_id(), "demo": False}
        if api is None:
            return out
        try:
            ds = api.data.get("dsInfo", {})
            out["name"] = " ".join(p for p in (ds.get("firstName"), ds.get("lastName")) if p) or ds.get("fullName", "")
        except Exception:  # noqa: BLE001
            pass
        try:
            storage = api.account.storage
            usage = getattr(storage, "usage", None)
            if usage is not None:
                out["storageUsed"] = int(getattr(usage, "used_storage_in_bytes", 0) or 0)
                out["storageTotal"] = int(getattr(usage, "total_storage_in_bytes", 0) or 0)
        except Exception:  # noqa: BLE001
            pass
        return out

    def _need(self) -> Any:
        if self._api is None:
            raise BackendError("signed_out", "Sign in to your Apple ID first.")
        return self._api

    @property
    def _photos(self) -> Any:
        api = self._need()
        try:
            return api.photos
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err

    # ---- photos --------------------------------------------------------
    def _convert(self, p: Any, subtype: str = "") -> Asset:
        resources: dict[str, Resource] = {}
        try:
            versions = p.versions
        except Exception:  # noqa: BLE001
            versions = {}
        is_video = p.item_type == "movie"
        orig = versions.get("original") or {}
        if orig:
            resources["original"] = Resource("original", orig.get("filename") or p.filename,
                                             int(orig.get("size") or p.size or 0), orig.get("url"),
                                             orig.get("checksum"))
        live = versions.get("original_video")
        if live and not is_video:
            resources["live"] = Resource("live", live.get("filename") or "", int(live.get("size") or 0),
                                         live.get("url"), live.get("checksum"))
        # The edited render (adjusted) lives on the asset record when the photo was edited.
        try:
            from pyicloud.services.photos.mappers import record_field_value  # type: ignore

            adjusted = record_field_value(p.asset_record, "resJPEGFullRes")
            if adjusted is None and record_field_value(p.master_record, "adjustmentRenderType"):
                adjusted = None
            if adjusted is not None:
                url = getattr(adjusted, "downloadURL", None) or (adjusted.get("downloadURL") if isinstance(adjusted, dict) else None)
                size = getattr(adjusted, "size", None) or (adjusted.get("size") if isinstance(adjusted, dict) else 0)
                if url:
                    base = (p.filename or p.id).rsplit(".", 1)[0]
                    resources["edited"] = Resource("edited", f"{base}-edited.JPG", int(size or 0), url)
        except Exception:  # noqa: BLE001
            pass
        # For a video, pyicloud's "thumb" is a small video (resVidSmall); the still preview is "thumb_image"
        # (resJPEGThumb). Taking "thumb" first left every video tile blank.
        thumb = ((versions.get("thumb_image") or versions.get("thumb") or {}) if is_video
                 else (versions.get("thumb") or versions.get("thumb_image") or versions.get("medium") or {}))
        # Medium-size version for the viewer: pyicloud's "medium" is resJPEGMed for photos, resVidMed for videos.
        med = versions.get("medium") or {}
        preview = (Resource("preview", med.get("filename") or ("preview.mp4" if is_video else "preview.jpg"),
                            int(med.get("size") or 0), med.get("url")) if med.get("url") else None)
        # A Live Photo's motion as H.264, the version iCloud.com plays (the original is often HEVC).
        mv = {} if is_video else (versions.get("medium_video") or versions.get("thumb_video") or {})
        motion = (Resource("motion", mv.get("filename") or "motion.mp4", int(mv.get("size") or 0), mv.get("url"))
                  if mv.get("url") else None)
        try:
            favorite = bool(p.asset_record and _field(p.asset_record, "isFavorite"))
            hidden = bool(_field(p.asset_record, "isHidden"))
            deleted = bool(_field(p.asset_record, "isDeleted"))
        except Exception:  # noqa: BLE001
            favorite = hidden = deleted = False
        w, h = p.dimensions
        sub = subtype or ("live" if "live" in resources else "")
        duration = 0.0
        try:
            # CloudKit keeps a video's length on the asset record in milliseconds.
            duration = float(_field(p.asset_record, "duration") or 0) / 1000.0
        except (TypeError, ValueError):
            pass
        return Asset(id=p.id, master_id=p.master_id, filename=p.filename, kind="video" if is_video else "photo",
                     size=int(p.size or orig.get("size") or 0), created=_ts(p.asset_date), added=_ts(p.added_date),
                     width=int(w or 0), height=int(h or 0), favorite=favorite, hidden=hidden, deleted=deleted,
                     duration=duration, subtype=sub, resources=resources, thumb_url=thumb.get("url"),
                     preview=preview, motion=motion)

    def count_library(self) -> int:
        try:
            return len(self._photos.all)
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err

    def _iterate(self, album: Any, subtype: str = "") -> Iterator[Asset]:
        try:
            for p in album.photos:
                yield self._convert(p, subtype)
        except BackendError:
            raise
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err

    def iter_library(self) -> Iterator[Asset]:
        yield from self._iterate(self._photos.all)

    def iter_recent(self) -> Iterator[Asset]:
        # Apple's "added date" index, newest first: a photo imported today from 2015 comes first here,
        # where in the main list (sorted by date taken) it would be buried years back.
        # pyicloud has moved this over time: a property on the Photos service in older versions, a
        # method on the library in newer ones. Without it the quick check reads everything instead.
        try:
            photos = self._photos
            source = getattr(photos, "recently_added", None)
            if source is None:
                getter = getattr(photos, "_get_root_library", None)
                source = getattr(getter(), "recently_added", None) if getter else None
            album = source() if callable(source) else source
        except BackendError:
            raise
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err
        if album is None:
            raise NotImplementedError("no recently-added list")
        yield from self._iterate(album)

    def list_albums(self) -> list[Album]:
        out: list[Album] = []
        self._albums = {}
        try:
            container = self._photos.albums
            for album in container:
                name = getattr(album, "name", "") or getattr(album, "title", "")
                if name == "Library":
                    continue
                kind = "smart" if name in SMART_NAMES else "user"
                if album.__class__.__name__ == "PhotoAlbumFolder":
                    continue  # folders hold albums, not photos
                album_id = f"{kind}:{album.id}"
                self._albums[album_id] = album
                try:
                    count = len(album)
                except Exception:  # noqa: BLE001
                    count = 0
                out.append(Album(album_id, name, kind, count))
        except BackendError:
            raise
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err
        try:
            for stream in self._photos.shared_streams:
                album_id = f"shared:{stream.id}"
                self._albums[album_id] = stream
                out.append(Album(album_id, getattr(stream, "name", "Shared album"), "shared", 0))
        except Exception:  # noqa: BLE001
            log.info("Shared albums unavailable for this account")
        return out

    def iter_album(self, album_id: str) -> Iterator[Asset]:
        if album_id not in self._albums:
            self.list_albums()
        album = self._albums.get(album_id)
        if album is None:
            raise BackendError("missing", "This album isn’t in iCloud any more.")
        name = getattr(album, "name", "")
        yield from self._iterate(album, SUBTYPE_BY_ALBUM.get(name, ""))

    def refresh_assets(self, ids: list[str], thorough: bool = True) -> dict[str, Asset]:
        """Re-read records to get fresh signed links: one CloudKit lookup per 100 items.

        thorough=False (previews) stops there; downloads also try item by item for anything the
        lookup missed, which is slow because it searches the library for each one."""
        out: dict[str, Asset] = {}
        if not ids:
            return out
        if len(ids) > 100:
            for i in range(0, len(ids), 100):
                out.update(self.refresh_assets(ids[i:i + 100], thorough))
            return out
        photos = self._photos
        try:
            from pyicloud.services.photos.service import PHOTO_DESIRED_KEYS, PhotoAsset  # type: ignore
            from pyicloud.common.cloudkit.models import CKZoneIDReq  # type: ignore

            library = photos._get_root_library()
            client = getattr(library, "_client", None)
            if client is None:
                raise AttributeError("typed client unavailable")
            names: list[str] = []
            for i in ids:
                names.append(i)
                master = self.master_of(i)
                if master:
                    names.append(master)
            with self._api_lock:
                lookup = client.lookup(record_names=names, zone_id=CKZoneIDReq(**library.zone_id),
                                       desired_keys=PHOTO_DESIRED_KEYS)
            masters: dict[str, Any] = {}
            assets: dict[str, Any] = {}
            for rec in lookup.records:
                rtype = getattr(rec, "recordType", None)
                rname = getattr(rec, "recordName", None)
                if rtype == "CPLMaster":
                    masters[rname] = rec
                elif rtype == "CPLAsset":
                    assets[rname] = rec
            for aid, rec in assets.items():
                master_name = self.master_of(aid)
                master = masters.get(master_name) if master_name else None
                if master is None:
                    continue
                out[aid] = self._convert(PhotoAsset(photos, master, rec, library=library))
        except BackendError:
            raise
        except Exception as err:  # noqa: BLE001
            log.warning("Bulk link refresh failed (%s)", type(err).__name__)
        missing = [i for i in ids if i not in out]
        if not thorough:
            return out
        for aid in missing:
            try:
                with self._api_lock:
                    p = photos.all.get(aid)
                if p is None:
                    for special in ("Hidden", "Recently Deleted"):
                        album = photos.albums.find(special) if hasattr(photos.albums, "find") else None
                        p = album.get(aid) if album is not None else None
                        if p is not None:
                            break
                if p is not None:
                    out[aid] = self._convert(p)
            except Exception as err:  # noqa: BLE001
                raise self._translate(err) from err
        return out

    def delete_assets(self, ids: list[str]) -> list[str]:
        """Move items to Recently Deleted (sets isDeleted, as Photos on iPhone does); 100 per request.

        Each record is read first so the change carries its current change tag; iCloud refuses a
        change made against a stale copy, which keeps this from overwriting newer edits."""
        if not ids:
            return []
        if len(ids) > 100:
            out: list[str] = []
            for i in range(0, len(ids), 100):
                out += self.delete_assets(ids[i:i + 100])
            return out
        photos = self._photos
        try:
            from pyicloud.services.photos.service import PHOTO_DESIRED_KEYS  # type: ignore
            from pyicloud.common.cloudkit import CKModifyOperation, CKWriteRecord, CKZoneID  # type: ignore
            from pyicloud.common.cloudkit.models import CKErrorItem, CKZoneIDReq  # type: ignore

            library = photos._get_root_library()
            client = getattr(library, "_client", None)
            if client is None:
                raise BackendError("unsupported", "This version of iCloud access can't delete. Update Astryx.")
            zone = dict(library.zone_id)
            with self._api_lock:
                lookup = client.lookup(record_names=list(ids), zone_id=CKZoneIDReq(**zone),
                                       desired_keys=PHOTO_DESIRED_KEYS)
            ops = []
            for rec in lookup.records:
                if getattr(rec, "recordType", None) != "CPLAsset" or getattr(rec, "recordName", None) not in ids:
                    continue
                ops.append(CKModifyOperation(operationType="update", record=CKWriteRecord(
                    recordName=rec.recordName, recordType=rec.recordType, recordChangeTag=rec.recordChangeTag,
                    fields={"isDeleted": {"type": "INT64", "value": 1}}, zoneID=CKZoneID(**zone))))
            if not ops:
                return []
            with self._api_lock:
                resp = client.modify(operations=ops, zone_id=CKZoneIDReq(**zone), atomic=False)
            gone: list[str] = []
            for rec in resp.records:
                name = getattr(rec, "recordName", None)
                if isinstance(rec, CKErrorItem) or name not in ids:
                    continue
                gone.append(name)
            return gone
        except BackendError:
            raise
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err

    def _open_url(self, url: str, offset: int) -> Download:
        headers = {"Range": f"bytes={offset}-"} if offset else {}
        try:
            resp = self._http.get(url, stream=True, headers=headers, timeout=(20, 90))
        except (requests.ConnectionError, requests.Timeout) as err:
            raise TransientError("network", "The connection dropped.") from err
        status = resp.status_code
        if status in (401, 403, 404, 410):
            resp.close()
            raise ExpiredLinkError("expired", "The download link expired.")
        if status in (429, 503):
            retry = resp.headers.get("Retry-After")
            resp.close()
            try:
                wait = float(retry) if retry else 30.0
            except ValueError:
                wait = 30.0
            raise TransientError("throttled", f"iCloud asked us to slow down (HTTP {status}).", retry_after=wait)
        if status >= 500:
            resp.close()
            raise TransientError("apple_down", f"iCloud had a temporary problem (HTTP {status}).")
        if status not in (200, 206):
            resp.close()
            raise BackendError("http", f"iCloud returned HTTP {status} for this file.")
        start = offset if status == 206 else 0
        length = int(resp.headers.get("Content-Length") or 0)
        total = start + length if length else 0

        def chunks() -> Iterator[bytes]:
            try:
                for chunk in resp.iter_content(CHUNK):
                    if chunk:
                        yield chunk
            except (requests.ConnectionError, requests.Timeout, requests.exceptions.ChunkedEncodingError) as err:
                raise TransientError("network", "The connection dropped mid-file.") from err

        return Download(chunks(), total, start, close=resp.close)

    def open_resource(self, asset_id: str, resource: Resource, offset: int = 0) -> Download:
        if not resource.url:
            raise ExpiredLinkError("expired", "No download link yet.")
        return self._open_url(resource.url, offset)

    def fetch_thumb(self, asset: Asset | None, asset_id: str, thumb_url: str | None) -> bytes | None:
        if not thumb_url:
            return None
        try:
            resp = self._http.get(thumb_url, timeout=(10, 30))
        except (requests.ConnectionError, requests.Timeout):
            return None
        if resp.status_code != 200:
            return None
        data = resp.content
        # Apple's thumbnails are JPEG; HEIC previews are converted so the app can show them.
        if data[:3] != b"\xff\xd8\xff":
            try:
                import io

                import pillow_heif
                from PIL import Image

                pillow_heif.register_heif_opener()
                with Image.open(io.BytesIO(data)) as img:
                    img.thumbnail((480, 480))
                    buf = io.BytesIO()
                    img.convert("RGB").save(buf, "JPEG", quality=80)
                    data = buf.getvalue()
            except Exception:  # noqa: BLE001
                return None
        return data

    # ---- drive ---------------------------------------------------------
    def _drive_node(self, path: str) -> Any:
        api = self._need()
        try:
            node = api.drive.root
            for part in [p for p in path.strip("/").split("/") if p]:
                node = node[part]
            return node
        except KeyError as err:
            raise BackendError("missing", "That folder isn’t in iCloud Drive any more.") from err
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err

    def drive_list(self, path: str) -> list[DriveEntry]:
        with self._api_lock:
            node = self._drive_node(path)
            try:
                children = node.get_children()
            except Exception as err:  # noqa: BLE001
                raise self._translate(err) from err
        out = []
        for child in children:
            folder = child.type in ("folder", "app_library")
            full = f"{path.strip('/')}/{child.name}" if path.strip("/") else child.name
            modified = child.date_modified or child.date_changed
            out.append(DriveEntry(
                id=str(child.data.get("drivewsid") or child.data.get("docwsid") or full), name=child.name,
                path=full, is_folder=folder, size=int(child.size or 0) if not folder else 0,
                modified=_ts(modified), ext="" if folder else child.name.rsplit(".", 1)[-1].lower()))
        out.sort(key=lambda e: (not e.is_folder, e.name.lower()))
        return out

    def drive_trash(self, paths: list[str]) -> list[str]:
        """Move items to Recently Deleted in iCloud Drive, as the Files app does (restorable for 30 days).

        Each item is looked up first so the request carries its current etag; iCloud refuses a change
        against an older copy, so a file edited elsewhere meanwhile isn't removed by mistake."""
        gone: list[str] = []
        for path in paths:
            try:
                with self._api_lock:
                    node = self._drive_node(path)
                    node.move_to_trash()
                gone.append(path)
            except BackendError as err:
                if err.code == "missing":
                    continue  # already gone from iCloud Drive
                raise
            except Exception as err:  # noqa: BLE001
                translated = self._translate(err)
                if isinstance(translated, TransientError) or translated.code in ("signed_out", "adp", "locked"):
                    raise translated from err
                log.warning("Drive item not moved (%s)", type(err).__name__)
        return gone

    def drive_open(self, entry_id: str, path: str) -> Download:
        with self._api_lock:
            node = self._drive_node(path)
        try:
            resp = node.open(stream=True)
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err
        total = int(resp.headers.get("Content-Length") or (node.size or 0))

        def chunks() -> Iterator[bytes]:
            try:
                for chunk in resp.iter_content(CHUNK):
                    if chunk:
                        yield chunk
            except (requests.ConnectionError, requests.Timeout, requests.exceptions.ChunkedEncodingError) as err:
                raise TransientError("network", "The connection dropped mid-file.") from err

        return Download(chunks(), total, 0, close=resp.close)

    # ---- contacts & calendars -------------------------------------------
    def contacts(self) -> list[dict[str, Any]]:
        api = self._need()
        try:
            with self._api_lock:
                return list(api.contacts.all or [])
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err

    def calendars(self) -> list[dict[str, Any]]:
        api = self._need()
        try:
            with self._api_lock:
                cals = api.calendar.get_calendars()
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err
        return [{"guid": c.get("guid"), "title": c.get("title", "Calendar"), "color": c.get("color", "#888"),
                 "events": None} for c in cals if c.get("guid")]

    def calendar_events(self, calendar_id: str) -> list[dict[str, Any]]:
        api = self._need()
        start = datetime(2000, 1, 1)
        end = datetime(datetime.now().year + 2, 1, 1)
        events: list[dict[str, Any]] = []
        try:
            with self._api_lock:
                # Ask year by year: Apple caps very large date ranges.
                year = start.year
                while year < end.year:
                    chunk = api.calendar.get_events(from_dt=datetime(year, 1, 1), to_dt=datetime(year + 1, 1, 1),
                                                    period="month")
                    events.extend(e for e in chunk or [] if e.get("pGuid") == calendar_id)
                    year += 1
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err
        return [{"guid": e.get("guid"), "title": e.get("title"), "start": e.get("startDate"),
                 "end": e.get("endDate"), "location": e.get("location"), "description": e.get("description")}
                for e in events]

    def reminder_lists(self) -> list[dict[str, Any]]:
        api = self._need()
        try:
            with self._api_lock:
                lists = [r for r in api.reminders.lists() if not r.deleted and not r.is_group]
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err
        return [{"guid": r.id, "title": r.title or "Reminders", "color": r.color or "#888", "count": r.count}
                for r in lists]

    def reminders(self, list_id: str) -> list[dict[str, Any]]:
        api = self._need()
        try:
            with self._api_lock:
                result = api.reminders.list_reminders(list_id, include_completed=True, download_assets=False)
        except Exception as err:  # noqa: BLE001
            raise self._translate(err) from err
        return [{"guid": r.id, "title": r.title, "notes": r.desc, "due": _when(r.due_date),
                 "completed": r.completed, "completedAt": _when(r.completed_date), "priority": r.priority,
                 "created": _when(r.created)}
                for r in result.reminders if not r.deleted]


def _when(value: Any) -> int | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return int(value.timestamp())
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _field(record: Any, name: str) -> Any:
    from pyicloud.services.photos.mappers import record_field_value  # type: ignore

    return record_field_value(record, name)
