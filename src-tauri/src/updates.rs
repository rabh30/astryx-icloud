//! In-app updates: check the project's GitHub releases, download the new installer with progress
//! (its signature is checked against the public key built into this app), then "Install and
//! restart": the download engine stops (downloads pick up where they left off), the installer runs
//! on its own with a small progress bar, and Astryx opens again. No browser, no setup file to
//! find. Every step goes to logs\updates.log in Astryx's data folder.
//!
//! Modelled on Arbor iCloud's updater.

use serde::{Deserialize, Serialize};
use serde_json::json;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Updates {
    found: Mutex<Option<Update>>,
    /// The downloaded, signature-checked installer and its version.
    ready: Mutex<Option<(String, Vec<u8>)>>,
    downloading: Mutex<bool>,
    /// Set at start when the app was just updated: (version, what's new).
    just_updated: Mutex<Option<(String, Option<String>)>>,
}

/// Same folder the engine uses: ASTRYX_DATA_DIR (portable mode) or %LOCALAPPDATA%\Astryx.
fn data_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("ASTRYX_DATA_DIR") {
        return Some(PathBuf::from(dir));
    }
    std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("Astryx"))
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// One line in logs\updates.log. Versions and outcomes only: nothing about the person.
fn log(line: &str) {
    let Some(dir) = data_dir().map(|d| d.join("logs")) else { return };
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("updates.log")) {
        let _ = writeln!(f, "{} {line}", now_secs());
    }
}

/// updates.json in the data folder: the person's choice and what happened last.
#[derive(Serialize, Deserialize, Default)]
struct Saved {
    auto_check: Option<bool>,
    last_check: Option<u64>,
    installing: Option<String>,
    installing_notes: Option<String>,
}

fn saved_path() -> Option<PathBuf> {
    data_dir().map(|d| d.join("updates.json"))
}

fn load() -> Saved {
    saved_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save(s: &Saved) {
    if let Some(p) = saved_path() {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(text) = serde_json::to_string_pretty(s) {
            let _ = std::fs::write(p, text);
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    version: String,
    notes: Option<String>,
    date: Option<String>,
    /// Already downloaded and checked: ready to install.
    ready: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    version: String,
    auto_check: bool,
    /// Unix seconds.
    last_check: Option<u64>,
    just_updated: Option<String>,
    just_updated_notes: Option<String>,
    available: Option<Found>,
}

/// At start: tidy what the installer left, and note whether an update installed since last run.
pub fn on_start(app: &AppHandle) {
    let current = app.package_info().version.to_string();
    // The installer moves the old program file aside (antivirus may hold it open); remove it.
    if let Ok(exe) = std::env::current_exe() {
        let mut old = exe.into_os_string();
        old.push(".old");
        let _ = std::fs::remove_file(old);
    }
    let mut saved = load();
    if let Some(target) = saved.installing.take() {
        if target == current {
            log(&format!("Updated to {current}"));
            if let Ok(mut j) = app.state::<Updates>().just_updated.lock() {
                *j = Some((current.clone(), saved.installing_notes.take()));
            }
        } else {
            log(&format!("The update to {target} didn't finish; still on {current}"));
        }
        saved.installing_notes = None;
        save(&saved);
    }
}

fn found(u: &Update, ready: bool) -> Found {
    Found {
        version: u.version.clone(),
        notes: u.body.clone().filter(|b| !b.trim().is_empty()),
        date: u.date.map(|d| d.date().to_string()),
        ready,
    }
}

fn is_ready(state: &Updates, version: &str) -> bool {
    state.ready.lock().is_ok_and(|r| r.as_ref().is_some_and(|(v, _)| v == version))
}

fn updater(app: &AppHandle) -> Result<tauri_plugin_updater::Updater, String> {
    #[allow(unused_mut)]
    let mut builder = app.updater_builder().timeout(Duration::from_secs(60));
    // Testing only, in debug builds: point the check at a local test server. Release builds
    // always use the GitHub address built into the app, and the signature is checked either way.
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("ASTRYX_UPDATE_ENDPOINT") {
        let url = url.parse().map_err(|e| format!("{e}"))?;
        builder = builder.endpoints(vec![url]).map_err(|e| e.to_string())?;
    }
    builder.build().map_err(|e| e.to_string())
}

/// Plain words for what went wrong; the full error goes to updates.log.
fn friendly(e: &str) -> String {
    let l = e.to_ascii_lowercase();
    if l.contains("signature") {
        "The download didn't pass the signature check, so it won't be installed. Try again later.".into()
    } else if l.contains("dns") || l.contains("connect") || l.contains("timed out") || l.contains("network") || l.contains("request") {
        "Couldn't reach GitHub. Check your internet connection and try again.".into()
    } else {
        format!("Something went wrong ({e}). Try again.")
    }
}

#[tauri::command]
pub fn update_info(app: AppHandle, state: State<'_, Updates>) -> Info {
    let saved = load();
    let (just_updated, just_updated_notes) = state.just_updated.lock().ok().and_then(|j| j.clone()).unzip();
    let available = state.found.lock().ok().and_then(|f| f.as_ref().map(|u| found(u, is_ready(&state, &u.version))));
    Info {
        version: app.package_info().version.to_string(),
        auto_check: saved.auto_check.unwrap_or(true),
        last_check: saved.last_check,
        just_updated,
        just_updated_notes: just_updated_notes.flatten(),
        available,
    }
}

#[tauri::command]
pub fn set_auto_check(on: bool) {
    let mut saved = load();
    saved.auto_check = Some(on);
    save(&saved);
    log(if on { "Automatic checks turned on" } else { "Automatic checks turned off" });
}

#[tauri::command]
pub fn dismiss_updated(state: State<'_, Updates>) {
    if let Ok(mut j) = state.just_updated.lock() {
        *j = None;
    }
}

/// Asks GitHub whether there's a newer version. `quiet`: an automatic check.
#[tauri::command]
pub async fn check_update(app: AppHandle, state: State<'_, Updates>, quiet: Option<bool>) -> Result<Option<Found>, String> {
    let current = app.package_info().version.to_string();
    let how = if quiet.unwrap_or(false) { "Automatic check" } else { "Check" };
    let result = updater(&app)?.check().await;
    let mut saved = load();
    saved.last_check = Some(now_secs());
    save(&saved);
    match result {
        Ok(Some(u)) => {
            log(&format!("{how}: {} is available (this is {current})", u.version));
            let f = found(&u, is_ready(&state, &u.version));
            *state.found.lock().map_err(|e| e.to_string())? = Some(u);
            Ok(Some(f))
        }
        Ok(None) => {
            log(&format!("{how}: {current} is the latest version"));
            *state.found.lock().map_err(|e| e.to_string())? = None;
            Ok(None)
        }
        Err(e) => {
            log(&format!("{how} failed: {e}"));
            Err(friendly(&e.to_string()))
        }
    }
}

/// Downloads the update found by the last check, with "update://event" progress. The signature
/// is checked before it counts as ready.
#[tauri::command]
pub async fn download_update(app: AppHandle, state: State<'_, Updates>) -> Result<(), String> {
    let u = state.found.lock().map_err(|e| e.to_string())?.clone().ok_or("Check for updates first.")?;
    if is_ready(&state, &u.version) {
        let _ = app.emit("update://event", json!({ "stage": "ready", "version": u.version }));
        return Ok(());
    }
    {
        let mut busy = state.downloading.lock().map_err(|e| e.to_string())?;
        if *busy {
            return Err("The update is already downloading.".into());
        }
        *busy = true;
    }
    log(&format!("Downloading {} from {}", u.version, u.download_url));
    let mut got: u64 = 0;
    let mut last = Instant::now() - Duration::from_secs(1);
    let emitter = app.clone();
    let result = u
        .download(
            |chunk, total| {
                got += chunk as u64;
                if last.elapsed() >= Duration::from_millis(200) || total == Some(got) {
                    last = Instant::now();
                    let _ = emitter.emit("update://event", json!({ "stage": "downloading", "got": got, "total": total }));
                }
            },
            || {},
        )
        .await;
    if let Ok(mut busy) = state.downloading.lock() {
        *busy = false;
    }
    match result {
        Ok(bytes) => {
            log(&format!("Downloaded {} ({} bytes); its signature checks out", u.version, bytes.len()));
            *state.ready.lock().map_err(|e| e.to_string())? = Some((u.version.clone(), bytes));
            let _ = app.emit("update://event", json!({ "stage": "ready", "version": u.version }));
            Ok(())
        }
        Err(e) => {
            log(&format!("Download of {} failed: {e}", u.version));
            Err(friendly(&e.to_string()))
        }
    }
}

/// Stops the download engine, then runs the downloaded installer. Astryx closes; the installer
/// shows a small progress bar and opens Astryx again when it's done.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    let state = app.state::<Updates>();
    let u = state.found.lock().map_err(|e| e.to_string())?.clone().ok_or("Check for updates first.")?;
    let bytes = match state.ready.lock().map_err(|e| e.to_string())?.as_ref() {
        Some((v, b)) if *v == u.version => b.clone(),
        _ => return Err("Download the update first.".into()),
    };
    // Downloads in progress are saved as they go and resume when Astryx opens again.
    let stopper = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::engine::stop(&stopper)).await.map_err(|e| e.to_string())?;

    let mut saved = load();
    saved.installing = Some(u.version.clone());
    saved.installing_notes = u.body.clone();
    save(&saved);
    log(&format!("Installing {}: Astryx closes, the installer runs, and Astryx opens again", u.version));

    let result = tauri::async_runtime::spawn_blocking(move || u.install(bytes)).await.map_err(|e| e.to_string())?;
    // On Windows a successful install ends this process, so reaching here means it failed.
    let mut saved = load();
    saved.installing = None;
    saved.installing_notes = None;
    save(&saved);
    let message = match result {
        Ok(()) => "The installer didn't start.".to_string(),
        Err(e) => e.to_string(),
    };
    log(&format!("Install failed: {message}"));
    // The engine was stopped for the update; start it again so Astryx keeps working.
    app.state::<crate::engine::EngineState>().quitting.store(false, std::sync::atomic::Ordering::SeqCst);
    let _ = crate::engine::start(&app);
    Err(format!("Couldn't start the update ({message}). Try again."))
}
