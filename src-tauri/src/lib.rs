//! Studio Toolkit Mac app.
//!
//! The toolkit page (web/, built from the artifact by scripts/build-web.py) runs in a native
//! window. Its data lives in plain JSON files on this Mac (see store.rs), not in browser storage.
//! The timer popup can pop out into its own always-on-top window ("popup") that shares the data,
//! and so can the Pro Tools keyboard ("keys").

mod store;

use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;
use store::{Change, Store};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

struct AppState {
    store: Mutex<Store>,
}

type Res<T> = Result<T, String>;

fn lock(state: &AppState) -> Res<std::sync::MutexGuard<'_, Store>> {
    state.store.lock().map_err(|_| "The data store is unavailable; restart the app.".to_string())
}

// ---------- commands the page calls (see web/app/shim.js) ----------

#[tauri::command]
fn db_load(state: State<'_, AppState>) -> Res<Value> {
    Ok(lock(&state)?.snapshot())
}

#[tauri::command]
fn db_write(app: AppHandle, state: State<'_, AppState>, col: String, id: String, op: String, data: Value) -> Res<Change> {
    let change = lock(&state)?.write(&col, &id, &op, data)?;
    // Every window (main and pop-out) gets the new document.
    let _ = app.emit("db-change", &change);
    Ok(change)
}

#[tauri::command]
fn content_write(state: State<'_, AppState>, name: String, text: String) -> Res<()> {
    lock(&state)?.write_content(&name, &text)
}

#[tauri::command]
fn popup_open(app: AppHandle) -> Res<()> {
    open_popup(&app).map_err(|e| e.to_string())
}

#[tauri::command]
fn keys_open(app: AppHandle) -> Res<()> {
    open_keys(&app).map_err(|e| e.to_string())
}

/// The pop-out asks the main window to do something (open a project, jump to a check).
#[tauri::command]
fn main_cmd(app: AppHandle, cmd: Value) -> Res<()> {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
    app.emit_to("main", "main-cmd", cmd).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Res<()> {
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:")) {
        return Err("Only web links can be opened".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

// ---------- windows ----------

fn ui_path(app: &AppHandle) -> PathBuf {
    data_root(app).join("ui.json")
}

/// Which pop-out windows were open when the app last ran ("popupOpen", "keysOpen").
fn ui_read(app: &AppHandle) -> Value {
    std::fs::read_to_string(ui_path(app))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

fn set_remembered(app: &AppHandle, key: &str, open: bool) {
    let mut ui = ui_read(app);
    ui[key] = json!(open);
    let _ = std::fs::write(ui_path(app), ui.to_string());
}

fn remembered(app: &AppHandle, key: &str) -> bool {
    ui_read(app).get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn open_popup(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("popup") {
        w.unminimize()?;
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    // Size and position come back from the window-state plugin after the first time.
    WebviewWindowBuilder::new(app, "popup", WebviewUrl::App("index.html".into()))
        .title("Studio Toolkit timer")
        .inner_size(430.0, 560.0)
        .min_inner_size(340.0, 220.0)
        .decorations(false)
        .shadow(true)
        .resizable(true)
        .always_on_top(true)
        // Not on every Space (René): it stays on the Space it is on, and can still move to any display.
        // Let the page's own drag and drop (edit-mode reordering) work.
        .disable_drag_drop_handler()
        .build()?;
    set_remembered(app, "popupOpen", true);
    Ok(())
}

/// The Pro Tools keys pop-out: the floating keyboard in its own always-on-top window, so it can sit
/// over Pro Tools on any display, like the timer pop-out.
fn open_keys(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("keys") {
        w.unminimize()?;
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    WebviewWindowBuilder::new(app, "keys", WebviewUrl::App("index.html".into()))
        .title("Studio Toolkit keys")
        .inner_size(860.0, 520.0)
        .min_inner_size(520.0, 340.0)
        .decorations(false)
        .shadow(true)
        .resizable(true)
        .always_on_top(true)
        // Like the timer: stays on its own Space, can move to any display.
        .build()?;
    set_remembered(app, "keysOpen", true);
    Ok(())
}

fn data_root(app: &AppHandle) -> PathBuf {
    app.path()
        .data_dir()
        .expect("no Application Support folder")
        .join("Studio Toolkit")
}

// ---------- File menu: backups and the data folder ----------

fn info(app: &AppHandle, title: &str, msg: String, kind: MessageDialogKind) {
    app.dialog().message(msg).title(title).kind(kind).show(|_| {});
}

fn export_backup(app: &AppHandle) {
    let name = format!("Studio Toolkit backup {}.json", chrono::Local::now().format("%Y-%m-%d %H.%M"));
    let h = app.clone();
    app.dialog()
        .file()
        .set_title("Export backup")
        .set_file_name(&name)
        .add_filter("Studio Toolkit backup", &["json"])
        .save_file(move |picked| {
            let Some(Ok(path)) = picked.map(|p| p.into_path()) else { return };
            let state = h.state::<AppState>();
            let result = lock(&state)
                .and_then(|s| s.export())
                .and_then(|bytes| std::fs::write(&path, bytes).map_err(|e| e.to_string()));
            match result {
                Ok(()) => info(&h, "Backup saved", format!("Saved to {}", path.display()), MessageDialogKind::Info),
                Err(e) => info(&h, "Backup not saved", e, MessageDialogKind::Error),
            }
        });
}

fn import_backup(app: &AppHandle) {
    let h = app.clone();
    app.dialog()
        .file()
        .set_title("Import backup")
        .add_filter("Studio Toolkit backup", &["json"])
        .pick_file(move |picked| {
            let Some(Ok(path)) = picked.map(|p| p.into_path()) else { return };
            let bytes = match std::fs::read(&path) {
                Ok(b) => b,
                Err(e) => return info(&h, "Import failed", e.to_string(), MessageDialogKind::Error),
            };
            let h2 = h.clone();
            h.dialog()
                .message("Replace all the toolkit's data (projects, timers, notes, plugins, ideas, edits) with this backup? A copy of the current data is kept in the data folder's backups.")
                .title("Import backup")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom("Replace my data".into(), "Cancel".into()))
                .show(move |ok| {
                    if !ok {
                        return;
                    }
                    let state = h2.state::<AppState>();
                    match lock(&state).and_then(|mut s| s.import(&bytes)) {
                        Ok(()) => {
                            let _ = h2.emit("db-reset", ());
                        }
                        Err(e) => info(&h2, "Import failed", e, MessageDialogKind::Error),
                    }
                });
        });
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let sep = || PredefinedMenuItem::separator(app);
    let app_menu = Submenu::with_items(
        app,
        "Studio Toolkit",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &sep()?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &sep()?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &MenuItem::with_id(app, "export", "Export Backup…", true, None::<&str>)?,
            &MenuItem::with_id(app, "import", "Import Backup…", true, None::<&str>)?,
            &sep()?,
            &MenuItem::with_id(app, "reveal", "Show Data Folder", true, None::<&str>)?,
            &sep()?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    // Needed on macOS for copy and paste to work in the page's text boxes.
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &sep()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &MenuItem::with_id(app, "popup", "Timer Pop-out", true, None::<&str>)?,
            &MenuItem::with_id(app, "keys", "Keys Pop-out", true, None::<&str>)?,
            &sep()?,
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &file, &edit, &window])
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let root = data_root(&handle);
            let resolver = handle.asset_resolver();
            let store = Store::open(root, |col| resolver.get(format!("seed/{col}.json")).map(|a| a.bytes().to_vec()))
                .map_err(|e| -> Box<dyn std::error::Error> { e.into() })?;
            store.daily_backup();
            app.manage(AppState { store: Mutex::new(store) });

            app.set_menu(build_menu(&handle)?)?;
            app.on_menu_event(|app, event| match event.id().as_ref() {
                "export" => export_backup(app),
                "import" => import_backup(app),
                "reveal" => {
                    let _ = app.opener().open_path(data_root(app).to_string_lossy(), None::<&str>);
                }
                "popup" => {
                    let _ = open_popup(app);
                }
                "keys" => {
                    let _ = open_keys(app);
                }
                _ => {}
            });

            if remembered(&handle, "popupOpen") {
                let _ = open_popup(&handle);
            }
            if remembered(&handle, "keysOpen") {
                let _ = open_keys(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                let app = window.app_handle();
                match window.label() {
                    // Closing the pop-out by hand: don't reopen it next launch.
                    "popup" => set_remembered(app, "popupOpen", false),
                    "keys" => set_remembered(app, "keysOpen", false),
                    // Closing the main window quits the app (the pop-out goes with it).
                    "main" => {
                        let _ = app.save_window_state(StateFlags::all());
                        app.exit(0);
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![db_load, db_write, content_write, popup_open, keys_open, main_cmd, open_url])
        .build(tauri::generate_context!())
        .expect("error while building Studio Toolkit");

    app.run(|app, event| {
        if let RunEvent::ExitRequested { .. } = event {
            let _ = app.save_window_state(StateFlags::all());
        }
    });
}
