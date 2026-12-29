//! Astryx desktop shell: one window, a tray icon and the download engine.

mod engine;
mod hello;
mod updates;

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};

use engine::EngineState;

#[derive(Default)]
struct UiState {
    close_to_tray: AtomicBool,
    told_about_tray: AtomicBool,
}

#[tauri::command]
fn engine_send(app: AppHandle, line: String) -> Result<(), String> {
    engine::send(&app, &line)
}

#[tauri::command]
fn engine_restart(app: AppHandle) -> Result<(), String> {
    let state = app.state::<EngineState>();
    if state.child.lock().unwrap().is_some() {
        return Ok(());
    }
    state.quitting.store(false, Ordering::SeqCst);
    engine::start(&app)
}

#[tauri::command]
fn engine_is_demo(app: AppHandle) -> bool {
    app.state::<EngineState>().demo.load(Ordering::SeqCst)
}

#[tauri::command]
async fn windows_hello(window: tauri::WebviewWindow, reason: String) -> Result<String, String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    tauri::async_runtime::spawn_blocking(move || hello::verify(hwnd, &reason))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn set_close_to_tray(app: AppHandle, on: bool) {
    app.state::<UiState>().close_to_tray.store(on, Ordering::SeqCst);
}

#[tauri::command]
fn set_tray_tooltip(app: AppHandle, text: String) {
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(text));
    }
}

/// Open a folder in File Explorer, or show a file selected in its folder. Explorer is started
/// directly: the opener plugin only opens paths listed in its scope, and saved files can be anywhere.
#[tauri::command]
fn show_in_explorer(path: String, select: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let p = std::path::PathBuf::from(path.replace('/', "\\"));
    if !p.exists() {
        return Err("missing".into());
    }
    let arg = if select || p.is_file() {
        format!("/select,\"{}\"", p.display())
    } else {
        format!("\"{}\"", p.display())
    };
    std::process::Command::new("explorer.exe")
        .raw_arg(arg)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    engine::stop(&app);
    app.exit(0);
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn run() {
    let demo = std::env::args().any(|a| a == "--demo") || std::env::var("ASTRYX_DEMO").map(|v| v == "1").unwrap_or(false);

    // Portable mode: with ASTRYX_DATA_DIR set (the engine reads it too), everything
    // the app writes stays in that folder and nothing goes to AppData.
    let portable = std::env::var_os("ASTRYX_DATA_DIR").map(std::path::PathBuf::from);
    if let Some(dir) = &portable {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", dir.join("webview"));
    }

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)));
    if portable.is_none() {
        builder = builder.plugin(tauri_plugin_window_state::Builder::default().build());
    }
    builder
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(EngineState::default())
        .manage(updates::Updates::default())
        .manage(UiState::default())
        .invoke_handler(tauri::generate_handler![
            engine_send,
            engine_restart,
            engine_is_demo,
            windows_hello,
            set_close_to_tray,
            set_tray_tooltip,
            show_in_explorer,
            quit_app,
            updates::update_info,
            updates::set_auto_check,
            updates::dismiss_updated,
            updates::check_update,
            updates::download_update,
            updates::install_update
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            updates::on_start(&handle);
            app.state::<EngineState>().demo.store(demo, Ordering::SeqCst);
            app.state::<UiState>().close_to_tray.store(true, Ordering::SeqCst);

            let show = MenuItem::with_id(app, "show", "Open Astryx", true, None::<&str>)?;
            let transfers = MenuItem::with_id(app, "transfers", "Show downloads", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Astryx", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &transfers, &PredefinedMenuItem::separator(app)?, &quit])?;
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().expect("app icon"))
                .tooltip("Astryx")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main(app),
                    "transfers" => {
                        show_main(app);
                        let _ = app.emit("app://navigate", "transfers");
                    }
                    "quit" => {
                        engine::stop(app);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            if let Err(err) = engine::start(&handle) {
                let _ = handle.emit("engine://error", err);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let ui = app.state::<UiState>();
                if ui.close_to_tray.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                    if !ui.told_about_tray.swap(true, Ordering::SeqCst) {
                        let _ = app.emit("app://hidden-to-tray", ());
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Astryx")
        .run(|app, event| {
            if let RunEvent::ExitRequested { .. } = event {
                engine::stop(app);
            }
        });
}
