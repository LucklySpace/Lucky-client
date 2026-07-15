//! data::db —— 每用户本地库连接管理（Rust 数据核的地基）。
//!
//! 复用前端 DatabaseManager 既有的库文件与路径约定，**零数据迁移**：
//!   主库  `{appData}/users/{uid}/im_db.db`     —— 会话/消息/好友/群 基表
//!   索引库 `{appData}/users/{uid}/im_index.db`  —— FTS5 虚拟表
//! 按 uid 缓存连接（DashMap），登出时 close 释放。用户隔离沿用目录分桶
//! （见 [[lucky-client-user-data-isolation]]）。

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use dashmap::DashMap;
use rusqlite::Connection;
use tauri::{AppHandle, Manager};

const MAIN_DB: &str = "im_db.db";
const INDEX_DB: &str = "im_index.db";

/// 单个用户的两个库连接。主库承载业务基表，索引库承载 FTS5 虚拟表。
pub struct UserDb {
    pub main: Mutex<Connection>,
    /// FTS5 索引库连接。写层（消息落库同步 FTS）增量接入，暂未读取。
    #[allow(dead_code)]
    pub index: Mutex<Connection>,
}

impl UserDb {
    fn open(app: &AppHandle, uid: &str) -> Result<Self, String> {
        if uid.is_empty() {
            return Err("uid 为空".into());
        }
        let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let dir = base.join("users").join(uid);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let main = open_conn(&dir.join(MAIN_DB))?;
        let index = open_conn(&dir.join(INDEX_DB))?;
        // Rust 是消息表唯一建表者（JS mapper 已删）：连接建立即确保 schema，读命令无需各自 ensure。
        super::message::ensure_schema(&main, &index).map_err(|e| e.to_string())?;
        Ok(Self {
            main: Mutex::new(main),
            index: Mutex::new(index),
        })
    }
}

fn open_conn(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_millis(5000))
        .map_err(|e| e.to_string())?;
    // 与前端 DatabaseManager 一致的 WAL（已是 WAL 时无副作用），支持与 sqlx 侧并发读写
    let _ = conn.pragma_update(None, "journal_mode", "WAL");
    Ok(conn)
}

/// 由 Tauri `.manage()` 托管：按 uid 缓存的连接池。
#[derive(Default)]
pub struct DataState {
    dbs: DashMap<String, Arc<UserDb>>,
}

impl DataState {
    /// 取（或惰性打开）某用户的库连接。
    pub fn get(&self, app: &AppHandle, uid: &str) -> Result<Arc<UserDb>, String> {
        if let Some(db) = self.dbs.get(uid) {
            return Ok(db.clone());
        }
        let db = Arc::new(UserDb::open(app, uid)?);
        self.dbs.insert(uid.to_string(), db.clone());
        Ok(db)
    }

    /// 登出时关闭并移除某用户连接。登出链路接入前暂未调用。
    #[allow(dead_code)]
    pub fn close(&self, uid: &str) {
        self.dbs.remove(uid);
    }
}
