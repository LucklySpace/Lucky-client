mod commands;
mod data;
mod disk;
mod netcore;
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
        // netcore：隔离的原生 WS 连接内核状态（移除模块时删此行）
        .manage(netcore::NetcoreState::default())
        // data：Rust 本地数据核连接池（移除模块时删此行）
        .manage(data::DataState::default())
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
            // netcore：隔离的原生 WS 连接内核命令（移除模块时删此三行）
            netcore::conn::netcore_start,
            netcore::conn::netcore_stop,
            netcore::conn::netcore_send,
            netcore::conn::netcore_set_notify_enabled,
            // data：消息域读命令
            data::message::message_page,
            data::message::message_synced_up_to,
            data::message::message_advance_synced_up_to,
            data::message::message_persist_history,
            data::message::message_update,
            data::message::message_delete,
            data::message::message_clear_session,
            data::message::message_clear_all,
            data::message::message_media_urls,
            data::message::message_search,
            data::message::message_search_in_chat,
            data::chat::chat_list,
            data::chat::chat_get,
            data::chat::chat_last,
            data::chat::chat_upsert,
            data::chat::chat_upsert_batch,
            data::chat::chat_update,
            data::chat::chat_delete,
            data::chat::chat_clear_all_previews,
            data::friend::friend_list,
            data::friend::friend_last,
            data::friend::friend_upsert_batch,
            data::friend::friend_update,
            data::friend::friend_delete,
            data::group::group_list,
            data::group::group_upsert,
            data::group::group_upsert_batch,
            data::group::group_delete,
            data::group::member_by_group,
            data::group::member_upsert,
            data::group::member_upsert_batch,
            data::group::member_remove,
            data::group::member_remove_by_group,
            // upload::file_download,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
