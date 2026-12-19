#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod assistant;
mod collision;
mod project_files;
mod storage;

use tauri::Manager;

#[tauri::command]
fn show_main_window(window: tauri::Window) {
    let _ = window.show();
    let _ = window.set_focus();
}

fn main() {
    tauri::Builder::default()
        .manage(collision::Cache::default())
        .manage(project_files::ProjectFiles::default())
        .manage(storage::StorageLock::default())
        .setup(|app| {
            // Failsafe: even if frontend splash fails to signal, never leave the window hidden
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(2500));
                if let Some(win) = handle.get_webview_window("main") {
                    if !win.is_visible().unwrap_or(true) {
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            assistant::configured, assistant::design, show_main_window,
            project_files::open_desktop_project,
            project_files::select_desktop_save,
            project_files::write_desktop_project,
            storage::desktop_storage_locations,
            storage::choose_desktop_storage,
            storage::reset_desktop_storage,
            storage::export_desktop_file,
            collision::missing_collision_meshes,
            collision::register_collision_mesh,
            collision::compare_collision_meshes,
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 ToyCreator");
}
