use std::fs;
use std::path::Path;
use sysinfo::{DiskExt, System, SystemExt};

/// 获取指定路径所在磁盘的容量信息。
///
/// 传入的 `path` 可以是任意文件/目录路径（例如应用数据目录），
/// 会在所有已挂载磁盘中选择“挂载点是该路径最长前缀”的磁盘，
/// 从而正确匹配 macOS 的 `/`、Windows 的 `C:\\` 等，跨平台可用。
///
/// 返回 `(总容量, 可用容量)`，单位字节。
#[tauri::command]
pub fn get_drive_size(path: String) -> Result<(u64, u64), String> {
    let mut sys = System::new_all();
    sys.refresh_disks_list();

    let target = Path::new(&path);
    let mut best: Option<(usize, u64, u64)> = None;

    for disk in sys.disks() {
        let mount = disk.mount_point();
        // 优先精确匹配挂载点；否则按“挂载点是路径前缀”匹配，取最长前缀。
        let matched = mount.to_str() == Some(path.as_str()) || target.starts_with(mount);
        if !matched {
            continue;
        }
        let len = mount.as_os_str().len();
        if best.map_or(true, |(best_len, _, _)| len > best_len) {
            best = Some((len, disk.total_space(), disk.available_space()));
        }
    }

    match best {
        Some((_, total, available)) => Ok((total, available)),
        None => Err("未找到指定盘符".to_string()),
    }
}

#[tauri::command]
pub fn get_folder_size(path: String) -> Result<u64, String> {
    fn dir_size(path: &Path) -> u64 {
        fs::read_dir(path)
            .unwrap()
            .filter_map(|entry| {
                let entry = entry.unwrap();
                let metadata = entry.metadata().unwrap();
                if metadata.is_dir() {
                    Some(dir_size(&entry.path()))
                } else {
                    Some(metadata.len())
                }
            })
            .sum()
    }
    let path = Path::new(&path);
    if path.exists() {
        Ok(dir_size(path))
    } else {
        Err("文件夹路径不存在".to_string())
    }
}
