//! data::group —— 群表 groups + 群成员表 group_members 仓储 + 命令。
//! FTS 无读者（群搜索走 base 表 LIKE）→ 不迁 FTS。

use rusqlite::Connection;
use serde_json::Value as Json;
use tauri::{AppHandle, State};

use super::db::DataState;
use super::repo;

const GROUP_PK: &str = "groupId";
const GROUP_COLS: &[&str] = &[
    "groupId", "groupName", "ownerId", "avatar", "introduction", "notification", "groupType",
    "status", "muteAll", "applyJoinType", "memberCount",
];

const MEMBER_PK: &str = "id";
const MEMBER_COLS: &[&str] = &[
    "id", "groupId", "userId", "name", "avatar", "role", "groupNickname", "remark", "friendRemark", "mute", "muteEndTime",
    "muteDuration", "joinTime", "updatedAt",
];

fn group_cols() -> String {
    GROUP_COLS.join(",")
}
fn member_cols() -> String {
    MEMBER_COLS.join(",")
}

/// 建表（数值列 INTEGER 亲和，对齐 Groups / GroupMembers 实体）。
pub fn ensure_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS groups (
             groupId TEXT PRIMARY KEY, groupName TEXT, ownerId TEXT, avatar TEXT, introduction TEXT,
             notification TEXT, groupType INTEGER, status INTEGER, muteAll INTEGER,
             applyJoinType INTEGER, memberCount INTEGER);
         CREATE TABLE IF NOT EXISTS group_members (
             id TEXT PRIMARY KEY, groupId TEXT, userId TEXT, name TEXT, avatar TEXT, role INTEGER,
             groupNickname TEXT, remark TEXT, friendRemark TEXT, mute INTEGER, muteEndTime INTEGER,
             muteDuration INTEGER, joinTime INTEGER, updatedAt INTEGER);",
    )
}

// ---- groups ----

#[tauri::command]
pub fn group_list(app: AppHandle, state: State<'_, DataState>, owner_id: String) -> Result<Vec<Json>, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::list(&conn, "groups", &group_cols(), "").map_err(|e| e.to_string())
}

#[tauri::command]
pub fn group_upsert(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    group: Json,
) -> Result<(), String> {
    let obj = group.as_object().ok_or_else(|| "group 非对象".to_string())?;
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::upsert(&conn, "groups", GROUP_PK, GROUP_COLS, obj).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn group_upsert_batch(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    groups: Vec<Json>,
) -> Result<usize, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::upsert_batch(&conn, "groups", GROUP_PK, GROUP_COLS, &groups).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn group_delete(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    group_id: String,
) -> Result<(), String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::delete_by(&conn, "groups", GROUP_PK, &group_id).map_err(|e| e.to_string())
}

// ---- group_members ----

/// 群成员列表（对齐 findByGroupId 与三端显示口径：role ASC, COALESCE(friendRemark,groupNickname,name,userId) ASC）。
#[tauri::command]
pub fn member_by_group(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    group_id: String,
) -> Result<Vec<Json>, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::list_by(
        &conn,
        "group_members",
        &member_cols(),
        "groupId",
        &group_id,
        "ORDER BY role ASC, COALESCE(friendRemark, groupNickname, name, userId) ASC",
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn member_upsert(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    member: Json,
) -> Result<(), String> {
    let obj = member.as_object().ok_or_else(|| "member 非对象".to_string())?;
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::upsert(&conn, "group_members", MEMBER_PK, MEMBER_COLS, obj).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn member_upsert_batch(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    members: Vec<Json>,
) -> Result<usize, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::upsert_batch(&conn, "group_members", MEMBER_PK, MEMBER_COLS, &members).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn member_remove(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    group_id: String,
    user_id: String,
) -> Result<(), String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::delete_by2(&conn, "group_members", "groupId", &group_id, "userId", &user_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn member_remove_by_group(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    group_id: String,
) -> Result<(), String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    repo::delete_by(&conn, "group_members", "groupId", &group_id).map_err(|e| e.to_string())
}
