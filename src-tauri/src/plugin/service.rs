//! 插件服务：集中管理注册、安装、卸载与状态查询。

use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use dashmap::DashMap;
use reqwest::Url;
use tauri::AppHandle;
use tokio::sync::RwLock;

use super::plugin::{Plugin, PluginStatusResult};

pub struct PluginService {
    version: RwLock<String>,
    plugin_install_dir: RwLock<PathBuf>,
    plugin_download_dir: RwLock<PathBuf>,
    plugin_download_service_url: RwLock<Url>,
    plugins: DashMap<String, Arc<RwLock<Plugin>>>,
    app_handle: Arc<RwLock<Option<AppHandle>>>,
}

impl PluginService {
    pub fn new() -> Self {
        Self {
            version: RwLock::new(String::new()),
            plugin_install_dir: RwLock::new(PathBuf::new()),
            plugin_download_dir: RwLock::new(PathBuf::new()),
            plugin_download_service_url: RwLock::new(
                Url::parse("https://plugins.lucky-im.local/").expect("default plugin service url"),
            ),
            plugins: DashMap::new(),
            app_handle: Arc::new(RwLock::new(None)),
        }
    }

    pub async fn init(
        &self,
        version: String,
        plugin_install_dir: &Path,
        plugin_download_dir: &Path,
        plugin_download_service_url: Url,
        app_handle: AppHandle,
    ) {
        *self.version.write().await = version;
        *self.plugin_install_dir.write().await = plugin_install_dir.to_path_buf();
        *self.plugin_download_dir.write().await = plugin_download_dir.to_path_buf();
        *self.plugin_download_service_url.write().await = plugin_download_service_url;
        *self.app_handle.write().await = Some(app_handle);
    }

    async fn create_plugin(&self, name: &str, file_list: Vec<PathBuf>) -> Plugin {
        Plugin::new(
            self.plugin_install_dir.read().await.as_path(),
            self.plugin_download_dir.read().await.as_path(),
            name.to_string(),
            file_list,
            self.version.read().await.clone(),
            self.plugin_download_service_url.read().await.clone(),
            self.app_handle.clone(),
        )
    }

    pub async fn register_plugin(&self, name: String, file_list: Vec<PathBuf>) {
        let plugin = self.create_plugin(&name, file_list).await;
        let plugin = Arc::new(RwLock::new(plugin));
        self.plugins.insert(name, plugin.clone());
        plugin.read().await.refresh_status().await;
    }

    pub async fn install_plugin(&self, name: String, force: bool) -> Result<(), String> {
        let plugin = self
            .plugins
            .get(&name)
            .ok_or_else(|| format!("[PluginService::install_plugin] not found: {name}"))?;

        plugin.read().await.install(force).await
    }

    pub async fn uninstall_plugin(&self, name: String) -> Result<(), String> {
        let plugin = self
            .plugins
            .get(&name)
            .ok_or_else(|| format!("[PluginService::uninstall_plugin] not found: {name}"))?;

        plugin.read().await.uninstall().await
    }

    pub async fn get_plugins_status(&self) -> Result<Vec<PluginStatusResult>, String> {
        let mut plugins_status = Vec::new();
        for plugin in self.plugins.iter() {
            let plugin_guard = plugin.read().await;
            plugins_status.push(PluginStatusResult {
                name: plugin_guard.get_name(),
                status: plugin_guard.get_status().await,
            });
        }
        Ok(plugins_status)
    }

    pub async fn get_plugin_dir_path(&self, name: String) -> Result<PathBuf, String> {
        let plugin = self
            .plugins
            .get(&name)
            .ok_or_else(|| format!("[PluginService::get_plugin_dir_path] not found: {name}"))?;

        Ok(plugin.read().await.get_plugin_dir())
    }
}
