mod commands;
mod disk;
mod plugin;
mod upload;
use jieba_rs::Jieba;
use std::sync::RwLock;
use std::{
    sync::atomic::AtomicBool,
    sync::{Arc, Mutex},
    thread::JoinHandle,
};
use tauri::Manager;

struct AppState {
    jieba: RwLock<Jieba>,
    mouse_poller: Mutex<Option<(Arc<AtomicBool>, JoinHandle<()>)>>,
}

// Learn more about Tauri commands at https://tauri.app/v1/guides/features/command

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let state = AppState {
        jieba: RwLock::new(Jieba::new()),
        mouse_poller: Mutex::new(None),
    };
    let builder = tauri::Builder::default()
        .setup(|app| {
            let salt_path = app
                .path()
                .app_local_data_dir()
                .expect("could not resolve app local data path")
                .join("salt.txt");
            app.handle()
                .plugin(tauri_plugin_stronghold::Builder::with_argon2(&salt_path).build())?;
            app.manage(Arc::new(plugin::PluginService::new()));
            Ok(())
        })
        .plugin(tauri_plugin_positioner::init())
        .manage(state)
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_log::Builder::new().build())
        .plugin(tauri_plugin_upload::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());

    builder
        //.plugin(tauri_plugin_websokcet::init())
        .invoke_handler(tauri::generate_handler![
            commands::get_mouse_position,
            commands::screenshot,
            commands::get_display_info,
            commands::get_all_screens,
            commands::capture_all_screens,
            commands::capture_screen_by_id,
            commands::capture_screen_at_point,
            commands::capture_area,
            commands::segment_text,
            commands::batch_segment_text,
            commands::media_download,
            commands::show_notification,
            commands::url_to_rgba,
            commands::clipboard_image,
            commands::set_window_above_menubar,
            commands::check_screen_capture_permission,
            commands::request_screen_capture_permission,
            commands::control_mouse_poller,
            disk::get_drive_size,
            disk::get_folder_size,
            plugin::commands::plugin_init,
            plugin::commands::plugin_get_plugins_status,
            plugin::commands::plugin_register_plugin,
            plugin::commands::plugin_install_plugin,
            plugin::commands::plugin_uninstall_plugin,
            plugin::commands::plugin_get_plugin_dir_path,
            // upload::file_download,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
