# Releasing a new version

Installed copies of Astryx check
`https://github.com/rabh30/astryx-icloud/releases/latest/download/latest.json` and offer the update
in Settings › Updates and about (and with a note in the sidebar). They only install an update whose
signature matches the public key built into the app (`src-tauri/tauri.conf.json`).

## One-time setup

1. The update key pair lives in `.secrets/` (never committed):
   `updater.key` (private), `updater.key.password`, `updater.key.pub`.
   **Back up `.secrets/` somewhere private** (a password manager or an encrypted drive). Without
   it, no update can ever reach copies that are already installed.
2. In the GitHub repository: Settings > Secrets and variables > Actions > New repository secret:
   - `TAURI_SIGNING_PRIVATE_KEY`: the whole contents of `.secrets/updater.key`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: the contents of `.secrets/updater.key.password`

## Each release

1. Write what's new in `release-notes/v1.2.1.md` (short sections and bullets, like
   `release-notes/v1.2.0.md`). The download line is added automatically.
2. Set the version (a higher number every time: x.y.Z for fixes, x.Y.0 for features), commit, tag
   and push:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\set-version.ps1 1.2.1
git add -A
git commit -m "Release 1.2.1"
git tag v1.2.1
git push origin main v1.2.1
```

The Release workflow tests and builds everything on GitHub's Windows machines, and publishes
`Astryx_1.2.1_x64-setup.exe` (what people download) with its signature and `latest.json`.

## Building on this PC instead

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1
```

The installer appears in `src-tauri\target\release\bundle\nsis\`. Signing the update files needs
the key: the script reads it from `.secrets\` when it's there.

## Not done yet

- The installer isn't code-signed (that needs a paid certificate), so Windows SmartScreen shows
  "Windows protected your PC" on first run of a downloaded installer: More info > Run anyway.
  Updates are still verified with the project's own signature.
