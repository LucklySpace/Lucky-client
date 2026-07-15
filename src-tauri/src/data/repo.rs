//! data::repo —— 通用表仓储原语（动态列 upsert/update/list/delete），供 friend/group 等
//! 结构相近的域复用。列白名单 + PK 由各域传入；类型转换复用 message 的 json_to_sql/row_to_json。

use rusqlite::{params, params_from_iter, types::Value, Connection};
use serde_json::{Map, Value as Json};

use super::message::{json_to_sql, row_to_json};

/// 动态 upsert：present 列 INSERT + ON CONFLICT(pk) 更新其余列。缺 pk 则跳过。
pub fn upsert(
    conn: &Connection,
    table: &str,
    pk: &str,
    cols: &[&str],
    obj: &Map<String, Json>,
) -> rusqlite::Result<()> {
    if !obj.contains_key(pk) {
        return Ok(());
    }
    let keys: Vec<&str> = cols.iter().copied().filter(|c| obj.contains_key(*c)).collect();
    if keys.is_empty() {
        return Ok(());
    }
    let ph: Vec<String> = (1..=keys.len()).map(|i| format!("?{i}")).collect();
    let sets: Vec<String> = keys
        .iter()
        .filter(|k| **k != pk)
        .map(|k| format!("{k}=excluded.{k}"))
        .collect();
    let conflict = if sets.is_empty() {
        "DO NOTHING".to_string()
    } else {
        format!("DO UPDATE SET {}", sets.join(","))
    };
    let sql = format!(
        "INSERT INTO {table} ({}) VALUES ({}) ON CONFLICT({pk}) {conflict}",
        keys.join(","),
        ph.join(",")
    );
    let vals: Vec<Value> = keys.iter().map(|k| json_to_sql(&obj[*k])).collect();
    conn.execute(&sql, params_from_iter(vals.iter()))?;
    Ok(())
}

/// 批量 upsert（单事务）。
pub fn upsert_batch(
    conn: &Connection,
    table: &str,
    pk: &str,
    cols: &[&str],
    rows: &[Json],
) -> rusqlite::Result<usize> {
    let tx = conn.unchecked_transaction()?;
    let mut n = 0;
    for r in rows {
        if let Some(obj) = r.as_object() {
            upsert(&tx, table, pk, cols, obj)?;
            n += 1;
        }
    }
    tx.commit()?;
    Ok(n)
}

/// 动态更新指定列（cols 白名单内 present 的键）。
pub fn update(
    conn: &Connection,
    table: &str,
    pk: &str,
    cols: &[&str],
    id: &str,
    patch: &Map<String, Json>,
) -> rusqlite::Result<()> {
    let keys: Vec<&str> = cols
        .iter()
        .copied()
        .filter(|c| *c != pk && patch.contains_key(*c))
        .collect();
    if keys.is_empty() {
        return Ok(());
    }
    let sets: Vec<String> = keys.iter().enumerate().map(|(i, k)| format!("{k}=?{}", i + 1)).collect();
    let mut vals: Vec<Value> = keys.iter().map(|k| json_to_sql(&patch[*k])).collect();
    vals.push(Value::Text(id.to_string()));
    let sql = format!("UPDATE {table} SET {} WHERE {pk}=?{}", sets.join(","), vals.len());
    conn.execute(&sql, params_from_iter(vals.iter()))?;
    Ok(())
}

/// 列出全表（可选 ORDER BY 片段，须为可信常量）。
pub fn list(conn: &Connection, table: &str, cols: &str, order: &str) -> rusqlite::Result<Vec<Json>> {
    let sql = format!("SELECT {cols} FROM {table} {order}");
    let mut stmt = conn.prepare(&sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let rows = stmt.query_map([], |r| row_to_json(r, &names))?;
    rows.collect()
}

/// 按某列（如 groupId）过滤列出（可选 ORDER BY）。
pub fn list_by(
    conn: &Connection,
    table: &str,
    cols: &str,
    col: &str,
    val: &str,
    order: &str,
) -> rusqlite::Result<Vec<Json>> {
    let sql = format!("SELECT {cols} FROM {table} WHERE {col}=?1 {order}");
    let mut stmt = conn.prepare(&sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let rows = stmt.query_map(params![val], |r| row_to_json(r, &names))?;
    rows.collect()
}

/// 取序列最大的一行（`ORDER BY sequence DESC LIMIT 1`）；无则 None。
pub fn last_by_sequence(conn: &Connection, table: &str, cols: &str) -> rusqlite::Result<Option<Json>> {
    let sql = format!("SELECT {cols} FROM {table} ORDER BY sequence DESC LIMIT 1");
    let mut stmt = conn.prepare(&sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt.query_map([], |r| row_to_json(r, &names))?;
    rows.next().transpose()
}

/// 删除 `WHERE col = id`。
pub fn delete_by(conn: &Connection, table: &str, col: &str, id: &str) -> rusqlite::Result<()> {
    conn.execute(&format!("DELETE FROM {table} WHERE {col}=?1"), params![id])?;
    Ok(())
}

/// 删除 `WHERE col1=a AND col2=b`。
pub fn delete_by2(
    conn: &Connection,
    table: &str,
    col1: &str,
    a: &str,
    col2: &str,
    b: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        &format!("DELETE FROM {table} WHERE {col1}=?1 AND {col2}=?2"),
        params![a, b],
    )?;
    Ok(())
}
