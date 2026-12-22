"""The contract every iCloud source must meet.

Two implementations exist: ``ICloudBackend`` talks to Apple through pyicloud,
and ``DemoBackend`` invents a believable library so the app can be developed
and tested without touching anyone's real account.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any, BinaryIO


class BackendError(Exception):
    """A problem the user can act on. ``code`` lets the UI pick its message."""

    def __init__(self, code: str, message: str, *, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retry_after = retry_after


class TransientError(BackendError):
    """Worth retrying: timeouts, dropped connections, Apple asking us to slow down."""


class ExpiredLinkError(BackendError):
    """The signed download link has expired; fetch a fresh one and retry."""


@dataclass
class Resource:
    """One downloadable file belonging to an asset."""

    variant: str  # original | live | edited
    filename: str
    size: int
    url: str | None = None
    checksum: str | None = None


@dataclass
class Asset:
    id: str
    master_id: str
    filename: str
    kind: str  # photo | video
    size: int
    created: int  # unix seconds, capture time
    added: int
    width: int = 0
    height: int = 0
    favorite: bool = False
    hidden: bool = False
    deleted: bool = False
    duration: float = 0.0
    subtype: str = ""  # live | panorama | screenshot | slomo | timelapse | burst
    resources: dict[str, Resource] = field(default_factory=dict)
    thumb_url: str | None = None
    # A medium-size version for viewing in the app (iCloud's resJPEGMed / resVidMed). Never downloaded
    # as part of a job and not saved in the index: its link is fetched fresh when someone opens the item.
    preview: Resource | None = None
    # A Live Photo's motion in a format the viewer can play (iCloud's medium video); not stored in the index.
    motion: Resource | None = None


@dataclass
class Album:
    id: str
    name: str
    kind: str  # user | smart | folder | shared
    count: int = 0
    parent_id: str | None = None


@dataclass
class DriveEntry:
    id: str
    name: str
    path: str
    is_folder: bool
    size: int = 0
    modified: int = 0
    ext: str = ""


@dataclass
class AuthResult:
    status: str  # signedIn | needs2fa | signedOut
    delivery: str = ""  # trusted_device | sms | security_key
    account: dict[str, Any] = field(default_factory=dict)


class Download:
    """An open download stream. ``offset`` is where the bytes start."""

    def __init__(self, chunks: Iterator[bytes], total: int, offset: int, close: Any = None) -> None:
        self.chunks = chunks
        self.total = total
        self.offset = offset
        self._close = close

    def close(self) -> None:
        if self._close:
            try:
                self._close()
            except Exception:  # noqa: BLE001
                pass


class Backend(ABC):
    name: str = "base"

    # ---- account -------------------------------------------------------
    @abstractmethod
    def restore(self) -> AuthResult: ...

    @abstractmethod
    def sign_in(self, apple_id: str, password: str) -> AuthResult: ...

    @abstractmethod
    def verify_2fa(self, code: str) -> AuthResult: ...

    @abstractmethod
    def resend_2fa(self) -> AuthResult: ...

    @abstractmethod
    def sign_out(self) -> None: ...

    @abstractmethod
    def account(self) -> dict[str, Any]: ...

    # ---- photos --------------------------------------------------------
    @abstractmethod
    def count_library(self) -> int: ...

    @abstractmethod
    def iter_library(self) -> Iterator[Asset]:
        """Every asset in the main library, newest first."""

    def iter_recent(self) -> Iterator[Asset]:
        """The main library, most recently added first (when it reached iCloud, not when it was
        taken), for the quick check. Backends that can't list that way leave it unimplemented
        and every check is a full read."""
        raise NotImplementedError

    @abstractmethod
    def list_albums(self) -> list[Album]: ...

    @abstractmethod
    def iter_album(self, album_id: str) -> Iterator[Asset]:
        """Assets in an album (also used for Hidden and Recently Deleted)."""

    @abstractmethod
    def refresh_assets(self, ids: list[str], thorough: bool = True) -> dict[str, Asset]:
        """Fresh records (with new download links) for these asset ids. With thorough=False only the
        quick bulk route is used (previews); downloads may also try slower item-by-item lookups."""

    def delete_assets(self, ids: list[str]) -> list[str]:
        """Move these items to Recently Deleted in iCloud; returns the ids that went."""
        raise BackendError("unsupported", "Deleting isn't available here.")

    def drive_trash(self, paths: list[str]) -> list[str]:
        """Move iCloud Drive files or folders to Recently Deleted; returns the paths that went."""
        raise BackendError("unsupported", "Deleting isn't available here.")

    @abstractmethod
    def open_resource(self, asset_id: str, resource: Resource, offset: int = 0) -> Download: ...

    @abstractmethod
    def fetch_thumb(self, asset: Asset | None, asset_id: str, thumb_url: str | None) -> bytes | None: ...

    # ---- drive ---------------------------------------------------------
    @abstractmethod
    def drive_list(self, path: str) -> list[DriveEntry]: ...

    @abstractmethod
    def drive_open(self, entry_id: str, path: str) -> Download: ...

    # ---- contacts & calendars -------------------------------------------
    @abstractmethod
    def contacts(self) -> list[dict[str, Any]]: ...

    @abstractmethod
    def calendars(self) -> list[dict[str, Any]]: ...

    @abstractmethod
    def calendar_events(self, calendar_id: str) -> list[dict[str, Any]]: ...

    def reminder_lists(self) -> list[dict[str, Any]]:
        """Reminder lists: guid, title, color, count. Empty when the account has none."""
        return []

    def reminders(self, list_id: str) -> list[dict[str, Any]]:
        """Every reminder in a list, completed ones included."""
        return []

    def write_to(self, download: Download, handle: BinaryIO) -> int:
        written = 0
        for chunk in download.chunks:
            handle.write(chunk)
            written += len(chunk)
        return written
