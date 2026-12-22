# How Astryx works

```
┌──────────────── Astryx.exe (Tauri 2, Rust) ────────────────┐
│ window · tray · notifications · Windows Hello · dialogs    │
│                                                            │
│  WebView2: React interface (src/)                          │
│      │ invoke("engine_send", line)    ▲ event "engine://message"
│      ▼                                │                    │
│  engine.rs: starts the engine, relays stdin/stdout lines   │
└──────────────┬─────────────────────────────────────────────┘
               │ newline-delimited JSON over stdio
┌──────────────▼──────── astryx-engine.exe (Python) ─────────┐
│ rpc.py → api.py (Engine)                                   │
│   backends/icloud.py   pyicloud sign-in, Photos, Drive,    │
│                        Contacts, Calendars                 │
│   library.py           SQLite index + preview cache        │
│   planner.py           selection → files → batches         │
│   downloader.py        JobManager / JobRunner              │
│   db.py                SQLite (WAL) in %LOCALAPPDATA%\Astryx│
└────────────────────────────────────────────────────────────┘
```

## Why the split

The download logic is in Python because `pyicloud` is the maintained implementation of Apple's web sign-in: SRP, two-factor, trusted sessions and CloudKit. The shell is Tauri rather than Electron because the installer is far smaller and memory use is lower. Running the engine as a separate process means a crash or a hung download can't freeze the window, and the shell restarts the engine on its own.

## Protocol

- **Request:** `{"id": 7, "method": "jobs.start", "params": {...}}`
- **Reply:** `{"id": 7, "result": ...}` or `{"id": 7, "error": {"code", "message", "retryAfter"}}`
- **Event:** `{"event": "job.progress", "data": {...}}`

For a full list of methods, see `Engine.methods` in `engine/astryx_engine/api.py`.

In development, `--http 8765` serves the same methods over HTTP:

- `POST /rpc`
- `GET /events`, as Server-Sent Events
- `GET /file`, for preview images only

This lets the interface run in an ordinary browser against the demo account.

## A download, start to finish

1. **Select.** The interface keeps selections as coarse as possible: everything, years, months, albums, Hidden, Recently Deleted. Single photos are listed one by one only when needed. Unticking one photo inside a picked month splits that month into single picks.
2. **Plan.** `planner.py` turns the selection into units. A unit is one photo together with its Live video and edited version, so they never land in different batches. It then gives each unit its file paths, removes duplicate names, and splits the units into batches.
3. **Job.** `JobManager.create` writes the job, its batches and every file to SQLite. Progress survives crashes and restarts. A running job that was cut off comes back as paused.
4. **Download.** `JobRunner` works through one batch at a time with a pool of worker threads. For each file it:
   - skips the file if the ledger or the disk already has it at the right size;
   - downloads to `name.astryx-part`, resuming with an HTTP Range request when possible;
   - checks the size, renames the file into place, and sets the file date to when the photo was taken;
   - records the file in the ledger.
5. **Problems.**
   - **Expired links** (401, 403, 404, 410): the links are refreshed in bulk with a CloudKit lookup and the file is tried again. This doesn't use up a retry.
   - **Throttling** (429, 503): all workers wait and the number of files at once drops for a while.
   - **Other network errors:** exponential backoff with jitter, up to the retry limit.
   - **Low disk space:** checked before each batch, with a 300 MB margin. If space runs out, the job pauses with a clear message.

## Themes

`src/styles/themes.css` defines the same tokens for each `data-theme` × `data-mode` pair: surfaces, text, accent, radii, fill and shadows. After the tokens comes a short recipe for each theme:

- Soft: extruded and pressed shadows
- Blocks: thick outlines and hard offset shadows
- Swiss: rules instead of boxes
- OLED: glow
- Glass and Aurora: frosted blur

`Backdrop.tsx` draws each theme's moving background. A theme change runs as a View Transition with a circle that grows from the click point. Both the in-app reduced-motion setting and Windows' own setting turn animation off.

## Data on disk

All under `%LOCALAPPDATA%\Astryx\`:

| File or folder | Contents |
| --- | --- |
| `library.db` | Index, jobs, ledger |
| `session\` | pyicloud session and cookies, plus `account.json` (Apple Account name only) |
| `cache\thumbs\` | Small previews |
| `logs\engine.log` | Rotating log, warnings and up, with no personal data |
| `settings.json` | Settings |
