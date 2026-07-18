//! data::friend —— 好友表 friends 仓储 + 命令。FTS 无读者（好友搜索走 base 表 LIKE）→ 不迁 FTS。

use rusqlite::Connection;
use serde_json::Value as Json;
use tauri::{AppHandle, State};

use super::db::DataState;
use super::repo;

const PK: &str = "friendId";
const COLS: &[&str] = &[
    "friendId", "userId", "name", "remark", "avatar", "gender", "location", "black", "flag",
    "birthday", "selfSignature", "sequence",
];

fn col_list() -> String {
    COLS.join(",")
}

/// 建表（数值列 INTEGER 亲和，对齐 Friends 实体）。
pub fn ensure_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS friends (
             friendId TEXT PRIMARY KEY, userId TEXT, name TEXT, remark TEXT, avatar TEXT,
             gender INTEGER, location TEXT, black INTEGER, flag INTEGER, birthday TEXT,
             selfSignature TEXT, sequence INTEGER);",
    )
}

#[tauri::command]
pub fn friend_list(app: AppHandle, state: State<'_, DataState>, owner_id: String) -> Result<Vec<Json>, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::list(&conn, "friends", &col_list(), "ORDER BY sequence DESC").map_err(|e| e.to_string())
}

#[tauri::command]
pub fn friend_last(app: AppHandle, state: State<'_, DataState>, owner_id: String) -> Result<Json, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    Ok(repo::last_by_sequence(&conn, "friends", &col_list())
        .map_err(|e| e.to_string())?
        .unwrap_or(Json::Null))
}

#[tauri::command]
pub fn friend_upsert_batch(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    friends: Vec<Json>,
) -> Result<usize, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::upsert_batch(&conn, "friends", PK, COLS, &friends).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn friend_update(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    friend_id: String,
    patch: Json,
) -> Result<(), String> {
    let obj = patch.as_object().ok_or_else(|| "patch 非对象".to_string())?;
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::update(&conn, "friends", PK, COLS, &friend_id, obj).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn friend_delete(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    friend_id: String,
) -> Result<(), String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::delete_by(&conn, "friends", PK, &friend_id).map_err(|e| e.to_string())
}
