//! data::chat —— 会话表 chats 仓储 + 命令。
//!
//! chats 无 FTS 读者（chats_virtual 只写不搜），故本域不迁 FTS。列与亲和对齐前端 Chats 实体
//! （SchemaGenerator 建表）。删除 ChatsMapper 后 Rust 是 chats 表唯一建表者。

use rusqlite::types::Value;
use rusqlite::{params, Connection};
use serde_json::{Map, Value as Json};
use tauri::{AppHandle, State};

use super::db::DataState;
use super::message::{json_to_sql, row_to_json};

/// chats 列（与前端 Chats 实体对齐）。
const CHAT_COLS: &[&str] = &[
    "chatId", "sessionId", "chatType", "ownerId", "toId", "isMute", "isTop", "sequence", "readSeq",
    "name", "avatar", "unread", "message", "messageTime", "notification",
];

/// 只读查询 `chats`：返回 `(会话名, 是否免打扰)`（供 netcore 后台通知）。
pub fn lookup_chat(conn: &Connection, owner_id: &str, to_id: &str) -> Option<(String, bool)> {
    conn.query_row(
        "SELECT name, isMute FROM chats WHERE ownerId = ?1 AND toId = ?2 LIMIT 1",
        params![owner_id, to_id],
        |r| {
            let name: String = r.get::<_, Option<String>>(0)?.unwrap_or_default();
            let mute: i64 = r.get::<_, Option<i64>>(1)?.unwrap_or(0);
            Ok((name, mute != 0))
        },
    )
    .ok()
}

/// 确保 chats 表存在（数值列 INTEGER 亲和，对齐实体 SchemaGenerator）。
pub fn ensure_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS chats (
             chatId TEXT PRIMARY KEY, sessionId TEXT, chatType INTEGER, ownerId TEXT, toId TEXT,
             isMute INTEGER, isTop INTEGER, sequence INTEGER, readSeq INTEGER, name TEXT,
             avatar TEXT, unread INTEGER, message TEXT, messageTime INTEGER, notification TEXT);",
    )
}

fn all_cols() -> String {
    CHAT_COLS.join(",")
}

/// 幂等 upsert 一条会话（present 列 INSERT + ON CONFLICT 更新）。需含 chatId。
fn upsert(conn: &Connection, obj: &Map<String, Json>) -> rusqlite::Result<()> {
    if !obj.contains_key("chatId") {
        return Ok(());
    }
    let keys: Vec<&str> = CHAT_COLS
        .iter()
        .copied()
        .filter(|c| obj.contains_key(*c))
        .collect();
    let ph: Vec<String> = (1..=keys.len()).map(|i| format!("?{i}")).collect();
    let sets: Vec<String> = keys
        .iter()
        .filter(|k| **k != "chatId")
        .map(|k| format!("{k}=excluded.{k}"))
        .collect();
    let sql = format!(
        "INSERT INTO chats ({}) VALUES ({}) ON CONFLICT(chatId) DO UPDATE SET {}",
        keys.join(","),
        ph.join(","),
        sets.join(",")
    );
    let vals: Vec<Value> = keys.iter().map(|k| json_to_sql(&obj[*k])).collect();
    conn.execute(&sql, rusqlite::params_from_iter(vals.iter()))?;
    Ok(())
}

// ---- Tauri 命令 ----

/// 全部会话（前端在内存排序）。
#[tauri::command]
pub fn chat_list(app: AppHandle, state: State<'_, DataState>, owner_id: String) -> Result<Vec<Json>, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    // 与前端展示序对齐（置顶优先、按最后消息时间倒序），初次加载即有序，前端排序只为处理内存态实时增量。
    let sql = format!(
        "SELECT {} FROM chats ORDER BY COALESCE(isTop,0) DESC, COALESCE(messageTime,0) DESC, sequence DESC",
        all_cols()
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let rows = stmt
        .query_map([], |r| row_to_json(r, &cols))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())
}

/// 单条会话（不存在返回 null）。
#[tauri::command]
pub fn chat_get(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    chat_id: String,
) -> Result<Json, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    let sql = format!("SELECT {} FROM chats WHERE chatId = ?1", all_cols());
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt
        .query_map(params![chat_id], |r| row_to_json(r, &cols))
        .map_err(|e| e.to_string())?;
    match rows.next() {
        Some(r) => r.map_err(|e| e.to_string()),
        None => Ok(Json::Null),
    }
}

/// 序列最大的会话（历史同步游标用）。
#[tauri::command]
pub fn chat_last(app: AppHandle, state: State<'_, DataState>, owner_id: String) -> Result<Json, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    let sql = format!("SELECT {} FROM chats ORDER BY sequence DESC LIMIT 1", all_cols());
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt
        .query_map([], |r| row_to_json(r, &cols))
        .map_err(|e| e.to_string())?;
    match rows.next() {
        Some(r) => r.map_err(|e| e.to_string()),
        None => Ok(Json::Null),
    }
}

/// upsert 单条会话。
#[tauri::command]
pub fn chat_upsert(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    chat: Json,
) -> Result<(), String> {
    let obj = chat.as_object().ok_or_else(|| "chat 非对象".to_string())?;
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    upsert(&conn, obj).map_err(|e| e.to_string())
}

/// 批量 upsert 会话（云同步）。
#[tauri::command]
pub fn chat_upsert_batch(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    chats: Vec<Json>,
) -> Result<usize, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut n = 0;
    for c in &chats {
        if let Some(obj) = c.as_object() {
            upsert(&tx, obj).map_err(|e| e.to_string())?;
            n += 1;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(n)
}

/// 更新会话指定列（未读/置顶/免打扰/改名/公告等）。
#[tauri::command]
pub fn chat_update(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    chat_id: String,
    patch: Json,
) -> Result<(), String> {
    let obj = patch.as_object().ok_or_else(|| "patch 非对象".to_string())?;
    let keys: Vec<&str> = CHAT_COLS
        .iter()
        .copied()
        .filter(|c| *c != "chatId" && obj.contains_key(*c))
        .collect();
    if keys.is_empty() {
        return Ok(());
    }
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    let sets: Vec<String> = keys.iter().enumerate().map(|(i, k)| format!("{k}=?{}", i + 1)).collect();
    let mut vals: Vec<Value> = keys.iter().map(|k| json_to_sql(&obj[*k])).collect();
    vals.push(Value::Text(chat_id));
    let sql = format!("UPDATE chats SET {} WHERE chatId=?{}", sets.join(","), vals.len());
    conn.execute(&sql, rusqlite::params_from_iter(vals.iter()))
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 删除会话。
#[tauri::command]
pub fn chat_delete(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    chat_id: String,
) -> Result<(), String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    conn.execute("DELETE FROM chats WHERE chatId = ?1", params![chat_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 清空全部会话的消息预览与未读（保留会话本身）。
#[tauri::command]
pub fn chat_clear_all_previews(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
) -> Result<(), String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    conn.execute("UPDATE chats SET message = '', unread = 0", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn obj(v: &Json) -> &Map<String, Json> {
        v.as_object().unwrap()
    }

    #[test]
    fn upsert_update_delete_cycle() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_table(&conn).unwrap();
        upsert(&conn, obj(&json!({ "chatId": "c1", "ownerId": "me", "toId": "b", "chatType": 1000, "name": "Bob", "unread": 3, "sequence": 5 }))).unwrap();
        // 部分列更新
        let one: (String, i64) = conn
            .query_row("SELECT name, unread FROM chats WHERE chatId='c1'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(one, ("Bob".into(), 3));
        // upsert 覆盖 + 新列
        upsert(&conn, obj(&json!({ "chatId": "c1", "unread": 0, "isTop": 1 }))).unwrap();
        let (unread, is_top): (i64, i64) = conn
            .query_row("SELECT unread, isTop FROM chats WHERE chatId='c1'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((unread, is_top), (0, 1));
        assert_eq!(conn.query_row("SELECT count(*) FROM chats", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    }

    #[test]
    fn lookup_chat_reads_name_and_mute() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_table(&conn).unwrap();
        upsert(&conn, obj(&json!({ "chatId": "c9", "ownerId": "me", "toId": "friend", "name": "F", "isMute": 1 }))).unwrap();
        assert_eq!(lookup_chat(&conn, "me", "friend"), Some(("F".into(), true)));
        assert_eq!(lookup_chat(&conn, "me", "nobody"), None);
    }
}
