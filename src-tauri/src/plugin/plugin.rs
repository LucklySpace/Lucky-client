//! 单个插件实例：负责下载、解压、安装状态检测与卸载。
//! 设计参考 snow-shot 的 plugin-service  crate。

use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use async_zip::tokio::read::seek::ZipFileReader;
use futures_util::StreamExt;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::{fs, io::BufReader, sync::RwLock};
use tokio_util::compat::TokioAsyncWriteCompatExt;

/// 插件生命周期状态（与前端 `PluginStatus` 枚举保持一致）
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "PascalCase")]
pub enum PluginStatus {
    NotInstalled,
    Installed,
    Downloading,
    Unzipping,
    Uninstalling,
}

/// 插件状态查询结果
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct PluginStatusResult {
    pub name: String,
    pub status: PluginStatus,
}

pub struct Plugin {
    status: Arc<RwLock<PluginStatus>>,
    name: String,
    file_list: Vec<PathBuf>,
    version: String,
    relative_path: PathBuf,
    plugin_install_dir: PathBuf,
    plugin_download_dir: PathBuf,
    plugin_download_service_url: Url,
    app_handle: Arc<RwLock<Option<AppHandle>>>,
}

impl Plugin {
    pub fn get_plugin_dir(&self) -> PathBuf {
        self.plugin_install_dir.join(&self.relative_path)
    }

    fn get_plugin_download_dir(&self) -> PathBuf {
        self.plugin_download_dir.join(&self.version)
    }

    fn get_plugin_download_file_path(&self) -> PathBuf {
        self.get_plugin_download_dir()
            .join(&self.name)
            .with_extension("zip")
    }

    /// 按平台拼接远程插件包 URL：`{base}/{version}/{platform}/{name}.zip`
    fn get_plugin_download_url(&self) -> Url {
        let os_dir_name = plugin_platform_dir();
        self.plugin_download_service_url
            .join(&format!(
                "{}/{}/{}.zip",
                self.version, os_dir_name, self.name
            ))
            .expect("invalid plugin download url")
    }

    async fn set_status(&self, status: PluginStatus) {
        let current_status = self.get_status().await;
        if current_status != status {
            if let Some(app_handle) = &*self.app_handle.read().await {
                if let Err(e) = app_handle.emit("plugin-status-change", ()) {
                    log::error!("[Plugin::set_status] emit failed: {e}");
                }
            }
        }
        *self.status.write().await = status;
    }

    /// 根据安装目录与 file_list 刷新「未安装 / 已安装」状态
    pub async fn refresh_status(&self) {
        let current_status = self.get_status().await;
        if current_status != PluginStatus::NotInstalled {
            return;
        }

        let plugin_dir = self.get_plugin_dir();
        let status = if plugin_dir.exists()
            && plugin_dir.is_dir()
            && self
                .file_list
                .iter()
                .all(|file| plugin_dir.join(file).exists())
        {
            PluginStatus::Installed
        } else {
            PluginStatus::NotInstalled
        };

        self.set_status(status).await;
    }

    pub fn new(
        plugin_install_dir: &Path,
        plugin_download_dir: &Path,
        name: String,
        file_list: Vec<PathBuf>,
        version: String,
        plugin_download_service_url: Url,
        app_handle: Arc<RwLock<Option<AppHandle>>>,
    ) -> Self {
        let relative_path = PathBuf::from(&version).join(&name);

        Self {
            status: Arc::new(RwLock::new(PluginStatus::NotInstalled)),
            version,
            name,
            file_list,
            relative_path,
            plugin_install_dir: plugin_install_dir.to_path_buf(),
            plugin_download_dir: plugin_download_dir.to_path_buf(),
            plugin_download_service_url,
            app_handle,
        }
    }

    pub fn get_name(&self) -> String {
        self.name.clone()
    }

    pub async fn get_status(&self) -> PluginStatus {
        self.status.read().await.clone()
    }

    async fn extract_zip_to_dir(zip_path: &Path, extract_to: &Path) -> Result<(), String> {
        let file = fs::File::open(zip_path)
            .await
            .map_err(|e| format!("[Plugin::extract_zip_to_dir] open zip failed: {e}"))?;

        let mut file = BufReader::new(file);
        let mut zip_reader = ZipFileReader::with_tokio(&mut file)
            .await
            .map_err(|e| format!("[Plugin::extract_zip_to_dir] read zip failed: {e}"))?;

        let entry_count = zip_reader.file().entries().len();
        for index in 0..entry_count {
            let entry = zip_reader.file().entries().get(index).unwrap();
            let path = extract_to.join(entry.filename().as_str().unwrap());
            let is_dir = entry.dir().unwrap();

            let mut entry_reader = zip_reader
                .reader_without_entry(index)
                .await
                .map_err(|e| format!("[Plugin::extract_zip_to_dir] read entry failed: {e}"))?;

            if is_dir {
                if !path.exists() {
                    fs::create_dir_all(&path).await.map_err(|e| {
                        format!("[Plugin::extract_zip_to_dir] create dir failed: {e}")
                    })?;
                }
            } else {
                let parent = path.parent().ok_or_else(|| {
                    format!(
                        "[Plugin::extract_zip_to_dir] missing parent: {}",
                        path.display()
                    )
                })?;
                if !parent.is_dir() {
                    fs::create_dir_all(parent).await.map_err(|e| {
                        format!("[Plugin::extract_zip_to_dir] create parent failed: {e}")
                    })?;
                }
                let writer = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&path)
                    .await
                    .map_err(|e| format!("[Plugin::extract_zip_to_dir] create file failed: {e}"))?;

                futures_lite::io::copy(&mut entry_reader, &mut writer.compat_write())
                    .await
                    .map_err(|e| format!("[Plugin::extract_zip_to_dir] copy failed: {e}"))?;
            }
        }

        Ok(())
    }

    async fn unzip(&self) -> Result<(), String> {
        let zip_file_path = self.get_plugin_download_file_path();
        if !zip_file_path.exists() {
            return Err(format!(
                "[Plugin::unzip] zip not found: {}",
                zip_file_path.display()
            ));
        }

        let plugin_dir = self.get_plugin_dir();
        let extract_root = plugin_dir
            .parent()
            .ok_or_else(|| "[Plugin::unzip] plugin parent dir missing".to_string())?
            .to_path_buf();

        Self::extract_zip_to_dir(&zip_file_path, &extract_root).await
    }

    async fn download(&self) -> Result<(), String> {
        let download_url = self.get_plugin_download_url();
        let download_file_path = self.get_plugin_download_file_path();

        if download_file_path.exists() && download_file_path.is_file() {
            return Ok(());
        }

        let download_dir = download_file_path
            .parent()
            .ok_or_else(|| "[Plugin::download] download dir missing".to_string())?;
        if !download_dir.exists() {
            fs::create_dir_all(download_dir)
                .await
                .map_err(|e| format!("[Plugin::download] create dir failed: {e}"))?;
        }

        let client = Client::new();
        let response = client
            .get(download_url.clone())
            .send()
            .await
            .map_err(|e| format!("[Plugin::download] request failed ({download_url}): {e}"))?;

        if !response.status().is_success() {
            return Err(format!(
                "[Plugin::download] bad status {} for {download_url}",
                response.status()
            ));
        }

        let temp_file_path = download_file_path.with_extension("temp");
        let mut file = fs::File::create(&temp_file_path)
            .await
            .map_err(|e| format!("[Plugin::download] create temp file failed: {e}"))?;

        use tokio::io::AsyncWriteExt;

        let mut stream = response.bytes_stream();
        while let Some(chunk_result) = stream.next().await {
            let chunk =
                chunk_result.map_err(|e| format!("[Plugin::download] read chunk failed: {e}"))?;
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("[Plugin::download] write chunk failed: {e}"))?;
        }

        file.flush()
            .await
            .map_err(|e| format!("[Plugin::download] flush failed: {e}"))?;

        fs::rename(&temp_file_path, &download_file_path)
            .await
            .map_err(|e| format!("[Plugin::download] rename failed: {e}"))?;

        Ok(())
    }

    pub async fn install(&self, force: bool) -> Result<(), String> {
        log::info!("[Plugin::install] plugin={}", self.name);

        self.refresh_status().await;
        let status = self.get_status().await;

        if !(status == PluginStatus::NotInstalled || (force && status == PluginStatus::Installed)) {
            return Ok(());
        }

        // 无二进制依赖的插件：仅创建目录即视为已安装
        if self.file_list.is_empty() {
            fs::create_dir_all(self.get_plugin_dir())
                .await
                .map_err(|e| format!("[Plugin::install] create dir failed: {e}"))?;
            self.set_status(PluginStatus::Installed).await;
            return Ok(());
        }

        self.set_status(PluginStatus::Downloading).await;
        self.download().await?;

        if self.get_plugin_dir().exists() {
            fs::remove_dir_all(self.get_plugin_dir())
                .await
                .map_err(|e| format!("[Plugin::install] clear dir failed: {e}"))?;
        }

        self.set_status(PluginStatus::Unzipping).await;
        self.unzip().await?;
        self.set_status(PluginStatus::Installed).await;

        Ok(())
    }

    pub async fn uninstall(&self) -> Result<(), String> {
        self.set_status(PluginStatus::Uninstalling).await;

        if self.get_plugin_dir().exists() {
            fs::remove_dir_all(self.get_plugin_dir())
                .await
                .map_err(|e| format!("[Plugin::uninstall] remove dir failed: {e}"))?;
        }

        self.set_status(PluginStatus::NotInstalled).await;
        Ok(())
    }
}

/// 当前运行平台对应的插件包目录名
fn plugin_platform_dir() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "windows_x64"
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "macos_aarch64"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "macos_x86_64"
    }
    #[cfg(target_os = "linux")]
    {
        "linux_x64"
    }
    #[cfg(not(any(
        target_os = "windows",
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        target_os = "linux"
    )))]
    {
        "unknown"
    }
}
