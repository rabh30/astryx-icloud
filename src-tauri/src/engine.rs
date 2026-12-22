//! Starts the Python download engine as a child process and relays messages.
//!
//! The engine speaks newline-delimited JSON on stdin/stdout. Every stdout line
//! is forwarded to the web view as an `engine://message` event; the web view
//! sends requests back through the `engine_send` command. If the engine exits
//! unexpectedly it is restarted after a short pause.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

#[derive(Default)]
pub struct EngineState {
    pub child: Mutex<Option<CommandChild>>,
    pub quitting: AtomicBool,
    pub restarts: AtomicU32,
    pub demo: AtomicBool,
}

/// Where the engine lives: bundled next to the app in release builds, or the
/// project's Python environment during development.
fn engine_command(app: &AppHandle<impl Runtime>) -> Result<(PathBuf, Vec<String>, Option<PathBuf>), String> {
    let mut args: Vec<String> = Vec::new();
    if let Ok(cmd) = std::env::var("ASTRYX_ENGINE_EXE") {
        return Ok((PathBuf::from(cmd), args, None));
    }
    let resource = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("engine")
        .join("astryx-engine.exe");
    if resource.exists() {
        let dir = resource.parent().map(|p| p.to_path_buf());
        return Ok((resource, args, dir));
    }
    // Development: run the package from the project's virtual environment.
    let engine_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("engine");
    let python = engine_dir.join(".venv").join("Scripts").join("python.exe");
    if python.exists() {
        args.push("-m".into());
        args.push("astryx_engine".into());
        return Ok((python, args, Some(engine_dir)));
    }
    Err("The Astryx engine is missing. Reinstall Astryx to fix this.".into())
}

pub fn start<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let state = app.state::<EngineState>();
    let (program, mut args, cwd) = engine_command(app)?;
    if state.demo.load(Ordering::SeqCst) {
        args.push("--demo".into());
    }
    let mut command = app.shell().command(program.to_string_lossy().to_string()).args(args);
    if let Some(dir) = cwd {
        command = command.current_dir(dir);
    }
    command = command.env("PYTHONIOENCODING", "utf-8").env("PYTHONUNBUFFERED", "1");
    let (mut rx, child) = command.spawn().map_err(|e| format!("Couldn't start the engine: {e}"))?;
    *state.child.lock().unwrap() = Some(child);

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut buffer: Vec<u8> = Vec::new();
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(bytes) => {
                    // Lines normally arrive whole; join any that were split.
                    buffer.extend_from_slice(&bytes);
                    while let Some(pos) = buffer.iter().position(|b| *b == b'\n') {
                        let line: Vec<u8> = buffer.drain(..=pos).collect();
                        let text = String::from_utf8_lossy(&line).trim().to_string();
                        if !text.is_empty() {
                            let _ = handle.emit("engine://message", text);
                        }
                    }
                    if !buffer.is_empty() && buffer.last() == Some(&b'}') {
                        let text = String::from_utf8_lossy(&buffer).trim().to_string();
                        if serde_json::from_str::<serde_json::Value>(&text).is_ok() {
                            buffer.clear();
                            let _ = handle.emit("engine://message", text);
                        }
                    }
                }
                CommandEvent::Stderr(bytes) => {
                    let text = String::from_utf8_lossy(&bytes);
                    if cfg!(debug_assertions) {
                        eprintln!("[engine] {}", text.trim_end());
                    }
                }
                CommandEvent::Terminated(payload) => {
                    let state = handle.state::<EngineState>();
                    *state.child.lock().unwrap() = None;
                    let _ = handle.emit("engine://exit", payload.code);
                    if !state.quitting.load(Ordering::SeqCst) {
                        let n = state.restarts.fetch_add(1, Ordering::SeqCst);
                        let delay = Duration::from_millis(600 * (1 + n.min(8)) as u64);
                        let again = handle.clone();
                        tauri::async_runtime::spawn(async move {
                            tokio_sleep(delay).await;
                            if let Err(err) = start(&again) {
                                let _ = again.emit("engine://error", err);
                            }
                        });
                    }
                    break;
                }
                CommandEvent::Error(err) => {
                    let _ = handle.emit("engine://error", err);
                }
                _ => {}
            }
        }
    });
    Ok(())
}

async fn tokio_sleep(d: Duration) {
    // tauri's async runtime is tokio; a blocking sleep on a helper thread keeps deps minimal.
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
}

pub fn send<R: Runtime>(app: &AppHandle<R>, line: &str) -> Result<(), String> {
    let state = app.state::<EngineState>();
    let mut guard = state.child.lock().unwrap();
    match guard.as_mut() {
        Some(child) => {
            let mut data = line.as_bytes().to_vec();
            data.push(b'\n');
            child.write(&data).map_err(|e| e.to_string())
        }
        None => Err("The engine is restarting. Try again in a moment.".into()),
    }
}

/// Ask the engine to save its state and exit, then make sure it's gone.
pub fn stop<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<EngineState>();
    state.quitting.store(true, Ordering::SeqCst);
    let _ = send(app, r#"{"id":0,"method":"app.quit"}"#);
    for _ in 0..50 {
        if state.child.lock().unwrap().is_none() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let leftover = state.child.lock().unwrap().take();
    if let Some(child) = leftover {
        let _ = child.kill();
    }
}
