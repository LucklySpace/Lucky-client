//! Tauri 命令层：供前端 invoke 调用，与 snow-shot `src/commands/plugin.ts` 对应。

use std::{path::PathBuf, sync::Arc};

use tauri::{AppHandle, State, command};
use tauri_plugin_http::reqwest;

use super::plugin::PluginStatusResult;
use super::service::PluginService;

#[command]
pub async fn plugin_init(
    app: AppHandle,
    plugin_service: State<'_, Arc<PluginService>>,
    version: String,
    plugin_install_dir: String,
    plugin_download_dir: String,
    plugin_download_service_url: String,
) -> Result<(), String> {
    log::info!("[plugin_init] init plugin service");

    let url = reqwest::Url::parse(&plugin_download_service_url)
        .map_err(|e| format!("[plugin_init] invalid url: {e}"))?;

    plugin_service
        .init(
            version,
            PathBuf::from(plugin_install_dir).as_path(),
            PathBuf::from(plugin_download_dir).as_path(),
            url,
            app,
        )
        .await;

    Ok(())
}

#[command]
pub async fn plugin_get_plugins_status(
    plugin_service: State<'_, Arc<PluginService>>,
) -> Result<Vec<PluginStatusResult>, String> {
    plugin_service.get_plugins_status().await
}

#[command]
pub async fn plugin_register_plugin(
    plugin_service: State<'_, Arc<PluginService>>,
    name: String,
    file_list: Vec<PathBuf>,
) -> Result<(), String> {
    plugin_service.register_plugin(name, file_list).await;
    Ok(())
}

#[command]
pub async fn plugin_install_plugin(
    plugin_service: State<'_, Arc<PluginService>>,
    name: String,
    force: bool,
) -> Result<(), String> {
    plugin_service.install_plugin(name, force).await
}

#[command]
pub async fn plugin_uninstall_plugin(
    plugin_service: State<'_, Arc<PluginService>>,
    name: String,
) -> Result<(), String> {
    plugin_service.uninstall_plugin(name).await
}

#[command]
pub async fn plugin_get_plugin_dir_path(
    plugin_service: State<'_, Arc<PluginService>>,
    name: String,
) -> Result<String, String> {
    let path = plugin_service.get_plugin_dir_path(name).await?;
    Ok(path.to_string_lossy().into_owned())
}
