# Astryx

A Windows app that downloads your iCloud library to your PC in original quality. It handles Photos (including Hidden and Recently Deleted), iCloud Drive, contacts and calendars. Big libraries can be split into batches, with an optional pause between batches.

It was built because iCloud for Windows and icloud.com are slow and unreliable for libraries in the hundreds of gigabytes.

Astryx is an independent project, not made by or affiliated with Apple.

## Install

1. Download `Astryx_<version>_x64-setup.exe` from the latest release on the [Releases](../../releases/latest) page.
2. Run it. If Windows says "Windows protected your PC", choose **More info → Run anyway**.
3. Open Astryx from the Start menu.

No admin needed. Astryx already installed? It updates itself: Settings › Updates and about › Check now (it also checks by itself every few hours, which you can turn off; the check sends nothing about you or your files). Updates are only installed when their signature matches the key built into the app.

Windows 10 or 11, 64-bit. To remove it: Settings → Apps → Astryx → Uninstall (your downloads and settings are kept).

## What it does

- **Choose anything.** Pick the whole library, years, months, albums, media types, single photos, Drive folders and files, contacts, calendars, or reminder lists.
- **New since last download.** One click picks every photo and video that isn't on this PC yet.
- **See what you have.** While you scroll, each photo shows where it stands:
  - Already on this PC: faded, with a green check.
  - Waiting to download: a clock.
  - Downloading: a progress ring.
  - Failed: a red badge.

  Month headers count what's on this PC, and a **Not on this PC** filter hides the rest.
- **Batches.** Download in one go, or split by number of items (or number of batches), by size in GB, by month, or by year.
  - You can pause after each batch, for example to move files to another drive.
  - Each batch can go in its own folder.
- **Original quality.** HEIC, RAW, ProRes and everything else downloads exactly as stored.
  - Optional extras: Live Photo videos, edited versions, and a JPG copy of HEIC photos.
- **Reliable.**
  - Every file is written to a temporary name, its size is checked, and only then is it renamed.
  - Interrupted files resume where they stopped.
  - Network errors and expired links are retried automatically.
  - When iCloud asks for slower traffic, Astryx backs off and downloads fewer files at once.
  - Files you already have are skipped, the PC stays awake while downloading, and downloads continue from the tray.
  - A download that was interrupted (for example by a restart) comes back as paused.
- **Six themes, each with light and dark:** Glass, Soft (neumorphism), Blocks, Swiss, Aurora and OLED. Reduced motion is supported.

What Astryx can't download, because iCloud's web service doesn't offer them: Memories, iCloud Links, and Shared Library suggestions. Accounts with Advanced Data Protection need **Access iCloud Data on the Web** turned on, on an Apple device.

## Privacy

- Your Apple password goes to Apple and is never stored. Astryx keeps only the sign-in session, in `%LOCALAPPDATA%\Astryx\session`.
- The log file (`%LOCALAPPDATA%\Astryx\logs\engine.log`) contains no personal data.
- Nothing is sent anywhere except Apple's iCloud servers.

## Project layout

| Path | What's there |
| --- | --- |
| `engine/` | The download engine, in Python. It talks to iCloud (via `pyicloud`), keeps the index, plans batches and runs downloads. |
| `engine/astryx_engine/backends/` | `icloud.py` is the real iCloud. `demo.py` is a made-up library for development and tests. |
| `engine/tests/` | pytest suite: planning, batches, downloads, pause and resume, retries, expired links, disk space, exports, and the protocol. |
| `src/` | The interface, in React and TypeScript: pages, features, the store, themes. |
| `src/styles/themes.css` | The six themes as tokens, plus each theme's own recipes. |
| `src-tauri/` | The desktop shell, in Rust and Tauri 2. It provides the window, tray, Windows Hello, notifications, and starts the engine. |
| `scripts/` | `setup-dev.ps1`, `build-release.ps1`, and `set-version.ps1` (run it with a higher number before every build you hand out; the version shows on the sign-in screen, in Settings and in the installer name). |
| `docs/` | Architecture notes and the original design explorations. |

## Development

Requirements: Python 3.12, Node 20+, Rust stable (MSVC), and WebView2.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/setup-dev.ps1
```

To work on the interface in a browser, against the demo account, run these in two terminals:

```powershell
npm run dev:engine
```

```powershell
npm run dev
```

Then open http://localhost:1420. Demo sign-in: any email and password; the code is `123456`.

To run the desktop app in development, use `app:demo` for the demo account or `app:dev` for real iCloud:

```powershell
npm run app:demo
```

Engine tests:

```powershell
engine\.venv\Scripts\python.exe -m pytest engine -q
```

## Building the installer

```powershell
npm run app:build
```

This runs the tests, packages the engine with PyInstaller, type-checks the interface and runs `tauri build`. The installer ends up in `src-tauri/target/release/bundle/nsis/`. Releases are normally built by GitHub instead: see [RELEASING.md](RELEASING.md).

The installer isn't code-signed. Windows SmartScreen shows "Windows protected your PC" the first time: choose **More info**, then **Run anyway**.
