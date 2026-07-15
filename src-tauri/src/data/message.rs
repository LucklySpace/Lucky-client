//! data::message —— 消息域仓储 + 命令（读层，首个垂直切片的地基）。
//!
//! 严格镜像前端 mapper/XML 的语义：
//!   单聊：会话由双方无序对标识 `(fromId,toId)`，分页 messageTime DESC 取窗口后转 ASC 展示。
//!   群聊：会话由 `(groupId,ownerId)` 标识。
//! 读层返回**渲染就绪**的 canonical 消息（body/extra 对象化、派生 isOwner/mention/sendStatus、
//! 填充 name/avatar 展示身份）——消息形状唯一真理源，前端零派生。写层=落库/FTS/会话更新。

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use rusqlite::{params, types::ValueRef, Connection, Row};
use serde_json::{json, Map, Value as Json};
use tauri::{AppHandle, Manager, State};

use super::db::{DataState, UserDb};

/// 单聊消息码（与前端 MessageType.SINGLE_MESSAGE 对齐）；其余按群聊处理。
const CODE_SINGLE: i64 = 1000;

/// 文本类内容码区间（对齐前端 isTextType，1..=99）——仅这些消息进 FTS 索引。
fn is_text_type(code: i64) -> bool {
    (1..=99).contains(&code)
}

/// 合法毫秒时间戳区间（对齐 toEntity.ts）：剔除误填入 messageTime 的雪花 id 等脏值。
const MIN_EPOCH_MS: i64 = 946_684_800_000; // 2000-01-01
const MAX_EPOCH_MS: i64 = 4_102_444_800_000; // 2100-01-01

fn is_single(chat_type: i64) -> bool {
    chat_type == CODE_SINGLE
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// rusqlite 行 → JSON 对象（列名→值）。类型按 SQLite 亲和性映射，Blob 退 base64（消息一般无）。
pub(crate) fn row_to_json(row: &Row, cols: &[String]) -> rusqlite::Result<Json> {
    let mut map = Map::with_capacity(cols.len());
    for (i, name) in cols.iter().enumerate() {
        let v = match row.get_ref(i)? {
            ValueRef::Null => Json::Null,
            ValueRef::Integer(n) => json!(n),
            ValueRef::Real(f) => json!(f),
            ValueRef::Text(t) => Json::String(String::from_utf8_lossy(t).into_owned()),
            ValueRef::Blob(b) => Json::String(B64.encode(b)),
        };
        map.insert(name.clone(), v);
    }
    Ok(Json::Object(map))
}

/// 读模型投影：把基表行富化为 canonical 消息（消息形状的唯一真理源）。
/// - `messageBody` / `extra`：TEXT(JSON) → 对象（前端不再 parseMessageBody）；
/// - 派生 `isOwner`（fromId==owner）、`mentionAll`、`mentionedUserIds`（皆出自 body）、`sendStatus`（DB 行恒 sent）。
///
/// 只做与运行时上下文无关的富化；展示身份 `name`/`avatar` 由 [`fill_identity`] 另行填充
/// （需 self/会话/成员上下文）。供 page 与 message_search_in_chat 共用，语义单一。
fn canonicalize_obj(mut obj: Map<String, Json>, owner: &str) -> Map<String, Json> {
    // body: TEXT(JSON) → 对象（复用与写侧同一 parse_body，杜绝两套解析语义）
    let body = parse_body(obj.get("messageBody"));
    // extra: TEXT(JSON) → 对象 / null（非法或空串归 null）
    let extra = match obj.get("extra") {
        Some(Json::String(s)) if !s.trim().is_empty() => {
            serde_json::from_str::<Json>(s.trim()).unwrap_or(Json::Null)
        }
        Some(v) if !v.is_null() && !v.is_string() => v.clone(),
        _ => Json::Null,
    };

    let is_owner = obj.get("fromId").and_then(Json::as_str) == Some(owner);
    let mention_all = body.get("mentionAll").and_then(Json::as_bool).unwrap_or(false);
    let mentioned: Vec<Json> = body
        .get("mentionedUserIds")
        .and_then(Json::as_array)
        .map(|a| {
            a.iter()
                .map(|v| Json::String(scalar_to_string(v)))
                .filter(|v| v.as_str().map(|s| !s.is_empty()).unwrap_or(false))
                .collect()
        })
        .unwrap_or_default();

    obj.insert("messageBody".into(), body);
    obj.insert("extra".into(), extra);
    obj.insert("isOwner".into(), json!(is_owner));
    obj.insert("mentionAll".into(), json!(mention_all));
    obj.insert("mentionedUserIds".into(), Json::Array(mentioned));
    obj.insert("sendStatus".into(), json!("sent"));
    obj
}

/// 展示身份来源（name/avatar），由调用方按会话一次性备好后填给每行，避免逐行查库。
struct IdentityCtx {
    self_name: String,
    self_avatar: String,
    chat_name: String,
    chat_avatar: String,
    /// 群成员 userId → (name, avatar)；单聊为空。
    members: HashMap<String, (String, String)>,
}

/// 取会话对端展示名/头像（单聊=对方、群聊=群，均存于 chats 行）。
fn lookup_chat_display(conn: &Connection, owner: &str, peer: &str) -> (String, String) {
    conn.query_row(
        "SELECT COALESCE(name,''), COALESCE(avatar,'') FROM chats WHERE ownerId=?1 AND toId=?2 LIMIT 1",
        params![owner, peer],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    )
    .unwrap_or_default()
}

/// 群成员 userId → (name, avatar)，用于群消息发送者展示（镜像前端 groupStore.getMember(id).name）。
fn load_member_identities(conn: &Connection, group_id: &str) -> HashMap<String, (String, String)> {
    let mut map = HashMap::new();
    if let Ok(mut stmt) =
        conn.prepare("SELECT userId, COALESCE(name,''), COALESCE(avatar,'') FROM group_members WHERE groupId=?1")
    {
        if let Ok(rows) = stmt.query_map(params![group_id], |r| {
            Ok((r.get::<_, String>(0)?, (r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
        }) {
            for row in rows.flatten() {
                map.insert(row.0, row.1);
            }
        }
    }
    map
}

/// 填充发送者展示身份，忠实镜像前端 `deriveSenderIdentity`：
/// 本人→self 优先回退会话；他人→群成员优先回退会话（DB 无 senderNickname 列，天然跳过 denorm）。
fn fill_identity(obj: &mut Map<String, Json>, owner: &str, ctx: &IdentityCtx) {
    let pick = |primary: &str, fallback: &str| -> String {
        if primary.is_empty() { fallback.to_string() } else { primary.to_string() }
    };
    let from_id = obj.get("fromId").and_then(Json::as_str).unwrap_or("");
    let (name, avatar) = if from_id == owner {
        (pick(&ctx.self_name, &ctx.chat_name), pick(&ctx.self_avatar, &ctx.chat_avatar))
    } else if let Some((n, a)) = ctx.members.get(from_id) {
        (pick(n, &ctx.chat_name), pick(a, &ctx.chat_avatar))
    } else {
        (ctx.chat_name.clone(), ctx.chat_avatar.clone())
    };
    obj.insert("name".into(), json!(name));
    obj.insert("avatar".into(), json!(avatar));
}

/// 游标分页拉取一个会话的消息（取早于游标的最新 size 条，DESC 窗口后转 ASC）。
/// 返回**完全渲染就绪**的 canonical（含 name/avatar，前端零派生）。`self_*` 为本人展示名/头像
/// （本人态存 storage 非 SQLite，故由调用方透传，Rust 不复刻用户态存储）。
pub fn page(
    conn: &Connection,
    owner: &str,
    peer: &str,
    chat_type: i64,
    before_time: Option<i64>,
    before_id: Option<&str>,
    size: i64,
    self_name: &str,
    self_avatar: &str,
) -> rusqlite::Result<Vec<Json>> {
    // 游标分页：取「严格早于游标 (messageTime, messageId)」的最新 size 条（DESC 窗口后转 ASC）。
    // 游标为 NULL(?3 IS NULL) 时取最新一页。ORDER BY 追加 messageId DESC 作 ms 内确定性 tiebreaker，
    // 使 (messageTime,messageId) 构成严格全序——游标翻页不跳不漏，且与 offset 不同不受新消息插入影响。
    let cursor = "(?3 IS NULL OR messageTime < ?3 OR (messageTime = ?3 AND messageId < ?4))";
    let sql = if is_single(chat_type) {
        format!(
            "SELECT messageId,fromId,toId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra
             FROM single_message
             WHERE ((fromId=?1 AND toId=?2) OR (fromId=?2 AND toId=?1)) AND {cursor}
             ORDER BY messageTime DESC, messageId DESC LIMIT ?5"
        )
    } else {
        format!(
            "SELECT messageId,fromId,groupId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra
             FROM group_message
             WHERE groupId=?1 AND ownerId=?2 AND {cursor}
             ORDER BY messageTime DESC, messageId DESC LIMIT ?5"
        )
    };
    // 单聊 ?1=owner ?2=peer；群聊 ?1=groupId(peer) ?2=owner
    let (p1, p2) = if is_single(chat_type) { (owner, peer) } else { (peer, owner) };

    // 展示身份上下文：每会话一次性备好（对端 chats 行 + 群成员映射），避免逐行查库。
    let (chat_name, chat_avatar) = lookup_chat_display(conn, owner, peer);
    let ctx = IdentityCtx {
        self_name: self_name.to_string(),
        self_avatar: self_avatar.to_string(),
        chat_name,
        chat_avatar,
        members: if is_single(chat_type) { HashMap::new() } else { load_member_identities(conn, peer) },
    };

    let mut stmt = conn.prepare(&sql)?;
    let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let rows = stmt.query_map(params![p1, p2, before_time, before_id, size], |r| row_to_json(r, &cols))?;
    let mut out: Vec<Json> = Vec::new();
    for row in rows {
        match row? {
            Json::Object(m) => {
                let mut obj = canonicalize_obj(m, owner);
                fill_identity(&mut obj, owner, &ctx);
                out.push(Json::Object(obj));
            }
            other => out.push(other),
        }
    }
    out.reverse(); // DESC 窗口 → ASC 展示
    Ok(out)
}

/// 会话消息总数（测试断言助手；游标分页不再需要总数，故非生产路径）。
#[cfg(test)]
pub fn count(conn: &Connection, owner: &str, peer: &str, chat_type: i64) -> rusqlite::Result<i64> {
    let (sql, p1, p2) = if is_single(chat_type) {
        (
            "SELECT count(*) FROM single_message WHERE (fromId=?1 AND toId=?2) OR (fromId=?2 AND toId=?1)",
            owner,
            peer,
        )
    } else {
        (
            "SELECT count(*) FROM group_message WHERE ownerId=?1 AND groupId=?2",
            owner,
            peer,
        )
    };
    conn.query_row(sql, params![p1, p2], |r| r.get(0))
}

/// 会话本地最大 sequence（历史增量拉取用）；空会话归 0。
pub fn max_sequence(
    conn: &Connection,
    owner: &str,
    peer: &str,
    chat_type: i64,
) -> rusqlite::Result<i64> {
    let (sql, p1, p2) = if is_single(chat_type) {
        (
            "SELECT COALESCE(MAX(sequence),0) FROM single_message
             WHERE ownerId=?1 AND ((fromId=?1 AND toId=?2) OR (fromId=?2 AND toId=?1))",
            owner,
            peer,
        )
    } else {
        (
            "SELECT COALESCE(MAX(sequence),0) FROM group_message WHERE ownerId=?1 AND groupId=?2",
            owner,
            peer,
        )
    };
    conn.query_row(sql, params![p1, p2], |r| r.get(0))
}

// ==================== 写层：WS 实时消息落库 ====================
// 忠实镜像前端 normalizeMessage + singleEntityFromCanonical/groupEntityFromCanonical 的
// 「落库相关」字段（name/avatar/isOwner 等纯视图字段不入库）。
// 边界：本刀只落基表；FTS 镜像归搜索域（需 write/query 同一 jieba 口径），迁移期新消息暂不入 FTS。

/// 一条待落库的消息记录（列与 single/group_message 对齐；peer=toId 或 groupId）。
struct MsgRecord {
    message_id: String,
    from_id: String,
    peer: String,
    owner_id: String,
    body: String,
    content_type: i64,
    message_time: i64,
    message_type: i64,
    read_status: i64,
    sequence: i64,
    extra: Option<String>,
}

fn json_str(v: Option<&Json>) -> String {
    match v {
        Some(Json::String(s)) => s.clone(),
        Some(Json::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn json_i64(v: Option<&Json>, fallback: i64) -> i64 {
    match v {
        Some(Json::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)).unwrap_or(fallback),
        Some(Json::String(s)) => s.parse().unwrap_or(fallback),
        _ => fallback,
    }
}

/// 镜像 parseMessageBody：对象原样 / 数组→{parts} / 字符串尝试 JSON 否则 {text} / 其余 {text}。
fn parse_body(v: Option<&Json>) -> Json {
    match v {
        None | Some(Json::Null) => json!({}),
        Some(o @ Json::Object(_)) => o.clone(),
        Some(Json::Array(a)) => json!({ "parts": a }),
        Some(Json::String(s)) => match serde_json::from_str::<Json>(s.trim()) {
            Ok(o @ Json::Object(_)) => o,
            Ok(Json::Array(a)) => json!({ "parts": a }),
            Ok(scalar) => json!({ "text": scalar_to_string(&scalar) }),
            Err(_) => json!({ "text": s }),
        },
        Some(scalar) => json!({ "text": scalar_to_string(scalar) }),
    }
}

fn scalar_to_string(v: &Json) -> String {
    match v {
        Json::String(s) => s.clone(),
        Json::Number(n) => n.to_string(),
        Json::Bool(b) => b.to_string(),
        _ => String::new(),
    }
}

/// 镜像 serializeMessageBody：parseMessageBody 后 JSON.stringify（紧凑）。
fn serialize_body(v: Option<&Json>) -> String {
    parse_body(v).to_string()
}

/// 1970-01-01 起的天数（Howard Hinnant days_from_civil，公历，UTC）。非法日期返回 None。
fn days_from_civil(y: i64, m: i64, d: i64) -> Option<i64> {
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y = if m <= 2 { y - 1 } else { y };
    let era = (if y >= 0 { y } else { y - 399 }) / 400;
    let yoe = y - era * 400; // [0, 399]
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    Some(era * 146097 + doe - 719468)
}

/// 解析后端 LocalDateTime 的 ISO 串（UTC 无偏移，如 `2026-07-14T02:29:04.512`）→ epoch ms。
/// 与后端 `epochMilliToLocalDateTime(ZoneOffset.UTC)` 严格互逆；无依赖手解。非法返回 None。
fn parse_iso_utc_millis(s: &str) -> Option<i64> {
    let (date, time) = s.trim().split_once('T')?;
    let mut dp = date.split('-');
    let y: i64 = dp.next()?.trim().parse().ok()?;
    let mo: i64 = dp.next()?.parse().ok()?;
    let da: i64 = dp.next()?.parse().ok()?;

    let time = time.trim_end_matches('Z'); // 容忍尾部 Z，仍按 UTC
    let (hms, frac) = time.split_once('.').unwrap_or((time, ""));
    let mut tp = hms.split(':');
    let h: i64 = tp.next()?.parse().ok()?;
    let mi: i64 = tp.next()?.parse().ok()?;
    let se: i64 = tp.next().unwrap_or("0").parse().ok()?;

    // 小数秒 → 毫秒：取前 3 位数字，右补零
    let ms: i64 = if frac.is_empty() {
        0
    } else {
        let digits: String = frac.chars().take_while(char::is_ascii_digit).collect();
        format!("{:0<3}", &digits[..digits.len().min(3)]).parse().unwrap_or(0)
    };

    let days = days_from_civil(y, mo, da)?;
    Some((days * 86_400 + h * 3_600 + mi * 60 + se) * 1_000 + ms)
}

/// 归一 messageTime → epoch ms：数字/纯数字串直取；后端 LocalDateTime 的 ISO 串按 UTC 解析；
/// 合法毫秒区间外（雪花 id / 非法值）回退当前时间。区间校验剔除脏值。
fn message_time_ms(v: Option<&Json>) -> i64 {
    let in_range = |n: i64| (MIN_EPOCH_MS..=MAX_EPOCH_MS).contains(&n);
    match v {
        Some(Json::Number(n)) => {
            if let Some(i) = n.as_i64() {
                if in_range(i) {
                    return i;
                }
            }
            if let Some(f) = n.as_f64() {
                let i = f as i64;
                if in_range(i) {
                    return i;
                }
            }
        }
        Some(Json::String(s)) => {
            if let Ok(i) = s.parse::<i64>() {
                if in_range(i) {
                    return i;
                }
            }
            // 后端历史 messageTime 是 ISO 串（LocalDateTime，UTC）——此前漏解析致全部回退 now
            if let Some(i) = parse_iso_utc_millis(s) {
                if in_range(i) {
                    return i;
                }
            }
        }
        _ => {}
    }
    now_ms()
}

/// 从 WS 消息 data 构建落库记录；无 messageId 返回 None（跳过）。
fn record_from_ws(owner: &str, chat_type: i64, data: &Json) -> Option<MsgRecord> {
    let message_id = json_str(data.get("messageId"));
    if message_id.is_empty() {
        return None;
    }
    let peer = if is_single(chat_type) {
        json_str(data.get("toId"))
    } else {
        json_str(data.get("groupId"))
    };
    let extra = data
        .get("extra")
        .filter(|v| !v.is_null())
        .map(|v| serialize_body(Some(v)));
    Some(MsgRecord {
        message_id,
        from_id: json_str(data.get("fromId")),
        peer,
        owner_id: owner.to_string(),
        body: serialize_body(data.get("messageBody")),
        content_type: json_i64(data.get("messageContentType"), 0),
        message_time: message_time_ms(data.get("messageTime")),
        message_type: json_i64(data.get("messageType"), chat_type),
        read_status: json_i64(data.get("readStatus"), 0),
        sequence: json_i64(data.get("sequence"), 0),
        extra,
    })
}

/// 打开连接后确保消息域 schema 就绪（基表 + FTS 虚拟表）。删除 JS mapper 后 Rust 是唯一建表者，
/// 读命令不再各自 ensure，统一在连接建立时保证存在。
pub fn ensure_schema(main: &Connection, index: &Connection) -> rusqlite::Result<()> {
    ensure_tables(main)?;
    super::chat::ensure_table(main)?;
    super::friend::ensure_table(main)?;
    super::group::ensure_tables(main)?;
    ensure_fts(index)
}

/// 确保消息基表存在。列与亲和严格对齐前端实体（SchemaGenerator 建表：数值列 INTEGER，
/// 非 XML 的 TEXT 死代码）——删除 mapper 后 Rust 是消息表唯一建表者，亲和不能错，
/// 否则 `messageContentType IN (100,110)` / `get::<i64>` 因 TEXT/INTEGER 不同存储类失效。
fn ensure_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS single_message (
             messageId TEXT PRIMARY KEY, fromId TEXT, toId TEXT, ownerId TEXT,
             messageBody TEXT, messageContentType INTEGER, messageTime INTEGER,
             messageType INTEGER, readStatus INTEGER, sequence INTEGER, extra TEXT);
         CREATE TABLE IF NOT EXISTS group_message (
             messageId TEXT PRIMARY KEY, fromId TEXT, groupId TEXT, ownerId TEXT,
             messageBody TEXT, messageContentType INTEGER, messageTime INTEGER,
             messageType INTEGER, readStatus INTEGER, sequence INTEGER, extra TEXT);",
    )
}

/// 幂等 upsert 一条消息（messageId 主键冲突时更新，对齐前端 insertOrUpdate：断线重投/离线补发不炸主键）。
fn upsert(conn: &Connection, r: &MsgRecord, chat_type: i64) -> rusqlite::Result<()> {
    let sql = if is_single(chat_type) {
        "INSERT INTO single_message (messageId,fromId,toId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
         ON CONFLICT(messageId) DO UPDATE SET
           fromId=excluded.fromId, toId=excluded.toId, ownerId=excluded.ownerId,
           messageBody=excluded.messageBody, messageContentType=excluded.messageContentType,
           messageTime=excluded.messageTime, messageType=excluded.messageType,
           readStatus=excluded.readStatus, sequence=excluded.sequence, extra=excluded.extra"
    } else {
        "INSERT INTO group_message (messageId,fromId,groupId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
         ON CONFLICT(messageId) DO UPDATE SET
           fromId=excluded.fromId, groupId=excluded.groupId, ownerId=excluded.ownerId,
           messageBody=excluded.messageBody, messageContentType=excluded.messageContentType,
           messageTime=excluded.messageTime, messageType=excluded.messageType,
           readStatus=excluded.readStatus, sequence=excluded.sequence, extra=excluded.extra"
    };
    conn.execute(
        sql,
        params![
            r.message_id, r.from_id, r.peer, r.owner_id, r.body, r.content_type,
            r.message_time, r.message_type, r.read_status, r.sequence, r.extra
        ],
    )?;
    Ok(())
}

// ---- FTS5 全文索引（写侧；分词复用 AppState 的 jieba，与前端搜索同口径）----

fn fts_table(chat_type: i64) -> &'static str {
    if is_single(chat_type) {
        "single_message_virtual"
    } else {
        "group_message_virtual"
    }
}

/// 共享 jieba 分词，空格拼接（对齐前端 batch_segment_text exact=true）。
fn tokenize(app: &AppHandle, text: &str) -> String {
    let state = app.state::<crate::AppState>();
    match state.jieba.read() {
        Ok(j) => j.cut(text, true).join(" "),
        Err(_) => text.to_string(),
    }
}

/// 从序列化 body JSON 提取纯文本（.text）。
fn body_text(body_json: &str) -> Option<String> {
    serde_json::from_str::<Json>(body_json)
        .ok()
        .and_then(|v| v.get("text").and_then(Json::as_str).map(str::to_string))
        .filter(|s| !s.trim().is_empty())
}

/// 确保 FTS5 虚拟表存在（列序对齐前端 @FTS5；默认 tokenizer，文本已由 jieba 预切分空格）。
fn ensure_fts(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS single_message_virtual USING fts5(messageId, ownerId, messageBody, messageContentType, fromId, toId, sequence);
         CREATE VIRTUAL TABLE IF NOT EXISTS group_message_virtual USING fts5(messageId, ownerId, messageBody, messageContentType, groupId, sequence);",
    )
}

/// FTS 幂等写：按 messageId 删旧再插（fts5 无主键）。`tokens` 为已分词空格串。
fn fts_upsert(conn: &Connection, chat_type: i64, r: &MsgRecord, tokens: &str) -> rusqlite::Result<()> {
    ensure_fts(conn)?;
    conn.execute(
        &format!("DELETE FROM {} WHERE messageId = ?1", fts_table(chat_type)),
        params![r.message_id],
    )?;
    if is_single(chat_type) {
        conn.execute(
            "INSERT INTO single_message_virtual (messageId,ownerId,messageBody,messageContentType,fromId,toId,sequence)
             VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![r.message_id, r.owner_id, tokens, r.content_type, r.from_id, r.peer, r.sequence],
        )?;
    } else {
        conn.execute(
            "INSERT INTO group_message_virtual (messageId,ownerId,messageBody,messageContentType,groupId,sequence)
             VALUES (?1,?2,?3,?4,?5,?6)",
            params![r.message_id, r.owner_id, tokens, r.content_type, r.peer, r.sequence],
        )?;
    }
    Ok(())
}

fn fts_delete_by_id(conn: &Connection, chat_type: i64, message_id: &str) -> rusqlite::Result<()> {
    ensure_fts(conn)?;
    conn.execute(
        &format!("DELETE FROM {} WHERE messageId = ?1", fts_table(chat_type)),
        params![message_id],
    )?;
    Ok(())
}

/// 若为文本消息则写入 FTS（失败仅记录、不影响主表落库）。
fn index_fts(app: &AppHandle, db: &UserDb, chat_type: i64, r: &MsgRecord) {
    if !is_text_type(r.content_type) {
        return;
    }
    let Some(text) = body_text(&r.body) else {
        return;
    };
    let tokens = tokenize(app, &text);
    if tokens.trim().is_empty() {
        return;
    }
    if let Ok(idx) = db.index.lock() {
        let _ = fts_upsert(&idx, chat_type, r, &tokens);
    }
}

/// 落库一条 WS 实时消息（供 netcore 调用）：主表幂等 upsert + FTS 索引。
/// chat_type 用消息码（1000单聊/1001群聊/1005群操作落群表）。返回是否实际写入。
pub fn persist_incoming(
    app: &AppHandle,
    db: &UserDb,
    owner: &str,
    chat_type: i64,
    data: &Json,
) -> Result<bool, String> {
    let record = match record_from_ws(owner, chat_type, data) {
        Some(r) => r,
        None => return Ok(false),
    };
    {
        let conn = db.main.lock().unwrap();
        ensure_tables(&conn).map_err(|e| e.to_string())?;
        upsert(&conn, &record, chat_type).map_err(|e| e.to_string())?;
    }
    index_fts(app, db, chat_type, &record);
    Ok(true)
}

/// 从历史 MessageRecordVo 构建落库记录，镜像 singleEntityFromHistory/groupEntityFromHistory：
/// 历史接口只回 fromId、body 在 `message` 字段；单聊 toId 须按方向推导（自己发→对端 peer，对方发→自己 owner），
/// 否则对方发来的历史存成 (from=对端,to=对端)，被双向匹配漏掉 → 读不出来。
fn record_from_history(owner: &str, chat_type: i64, peer: &str, vo: &Json) -> Option<MsgRecord> {
    let message_id = json_str(vo.get("messageId"));
    if message_id.is_empty() {
        return None;
    }
    let from_id = json_str(vo.get("fromId"));
    let peer_col = if is_single(chat_type) {
        if from_id == owner { peer.to_string() } else { owner.to_string() }
    } else {
        peer.to_string() // groupId
    };
    let extra = vo
        .get("extra")
        .filter(|v| !v.is_null())
        .map(|v| serialize_body(Some(v)));
    Some(MsgRecord {
        message_id,
        from_id,
        peer: peer_col,
        owner_id: owner.to_string(),
        body: serialize_body(vo.get("message")), // 历史 body 在 message 字段
        content_type: json_i64(vo.get("messageContentType"), 0),
        message_time: message_time_ms(vo.get("messageTime")),
        message_type: chat_type,
        read_status: 0,
        sequence: json_i64(vo.get("sequence"), 0),
        extra,
    })
}

// ==================== 搜索（FTS5 read；与写侧同 jieba 口径）====================
// 边界：搜索 READ 属搜索域，这里承载「消息」搜索（全局聚合 + 会话内分页）；
// 好友/群搜索仍在前端各自域。前端负责 chats 元数据 join、高亮、成员映射与展示归一。

/// 构建 FTS5 MATCH 表达式：含空白按空格切（视为已分词），否则 jieba 分词；
/// 每 token 前缀匹配 `"tok"*`（双引号转义），AND 连接（对齐 FTSQueryBuilder and 模式）。
fn build_match(app: &AppHandle, query: &str) -> Option<String> {
    let cleaned = query.replace(['"', '\''], " ");
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        return None;
    }
    let tokens: Vec<String> = if cleaned.chars().any(char::is_whitespace) {
        cleaned.split_whitespace().map(str::to_string).collect()
    } else {
        tokenize(app, cleaned)
            .split_whitespace()
            .map(str::to_string)
            .collect()
    };
    let mut seen = std::collections::HashSet::new();
    let parts: Vec<String> = tokens
        .into_iter()
        .filter(|t| !t.is_empty() && seen.insert(t.clone()))
        .map(|t| format!("\"{}\"*", t.replace('"', "\"\"")))
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" AND "))
    }
}

/// FTS 表中匹配 messageBody 的 messageId 列表（limit 上限）。
fn fts_match_ids(conn: &Connection, table: &str, m: &str, limit: i64) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT messageId FROM {table} WHERE messageBody MATCH ?1 LIMIT ?2"
    ))?;
    let rows = stmt.query_map(params![m, limit], |r| r.get::<_, String>(0))?;
    rows.collect()
}

/// 按 messageId 批量加载基表行（可选 ORDER BY 片段，须为可信常量）。
fn load_by_ids(
    conn: &Connection,
    table: &str,
    cols: &str,
    ids: &[String],
    order: &str,
) -> rusqlite::Result<Vec<Json>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let ph: Vec<String> = (1..=ids.len()).map(|i| format!("?{i}")).collect();
    let sql = format!(
        "SELECT {cols} FROM {table} WHERE messageId IN ({}) {order}",
        ph.join(",")
    );
    let mut stmt = conn.prepare(&sql)?;
    let colnames: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let rows = stmt.query_map(rusqlite::params_from_iter(ids.iter()), |r| {
        row_to_json(r, &colnames)
    })?;
    rows.collect()
}

const MSG_COLS_SINGLE: &str = "messageId,fromId,toId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra";
const MSG_COLS_GROUP: &str = "messageId,fromId,groupId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra";

struct Agg {
    chat_type: i64, // 前端约定：0=单聊 1=群聊
    count: i64,
    last_time: i64,
    last_text: String,
    last_id: String,
}

fn agg_add(map: &mut HashMap<String, Agg>, to_id: &str, chat_type: i64, m: &Json) {
    if to_id.is_empty() {
        return;
    }
    let t = m.get("messageTime").and_then(Json::as_i64).unwrap_or(0);
    let e = map.entry(to_id.to_string()).or_insert(Agg {
        chat_type,
        count: 0,
        last_time: 0,
        last_text: String::new(),
        last_id: String::new(),
    });
    e.count += 1;
    if t >= e.last_time {
        e.last_time = t;
        e.last_text = m
            .get("messageBody")
            .and_then(Json::as_str)
            .and_then(body_text)
            .unwrap_or_default();
        e.last_id = m.get("messageId").and_then(Json::as_str).unwrap_or("").to_string();
    }
}

/// 全局消息搜索：跨单聊/群聊 FTS，按会话对端聚合。返回每会话聚合，前端 join chats 元数据。
#[tauri::command]
pub fn message_search(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    query: String,
) -> Result<Vec<Json>, String> {
    let m = match build_match(&app, &query) {
        Some(m) => m,
        None => return Ok(vec![]),
    };
    let db = state.get(&app, &owner_id)?;
    let (single_ids, group_ids) = {
        let idx = db.index.lock().unwrap();
        ensure_fts(&idx).map_err(|e| e.to_string())?;
        (
            fts_match_ids(&idx, "single_message_virtual", &m, 1000).map_err(|e| e.to_string())?,
            fts_match_ids(&idx, "group_message_virtual", &m, 1000).map_err(|e| e.to_string())?,
        )
    };
    if single_ids.is_empty() && group_ids.is_empty() {
        return Ok(vec![]);
    }
    let conn = db.main.lock().unwrap();
    let single_rows = load_by_ids(&conn, "single_message", MSG_COLS_SINGLE, &single_ids, "").map_err(|e| e.to_string())?;
    let group_rows = load_by_ids(&conn, "group_message", MSG_COLS_GROUP, &group_ids, "").map_err(|e| e.to_string())?;

    let mut agg: HashMap<String, Agg> = HashMap::new();
    for row in &single_rows {
        let owner = row.get("ownerId").and_then(Json::as_str).unwrap_or("");
        let from = row.get("fromId").and_then(Json::as_str).unwrap_or("");
        let to = row.get("toId").and_then(Json::as_str).unwrap_or("");
        let other = if from == owner { to } else { from };
        agg_add(&mut agg, other, 0, row);
    }
    for row in &group_rows {
        let gid = row.get("groupId").and_then(Json::as_str).unwrap_or("");
        agg_add(&mut agg, gid, 1, row);
    }

    Ok(agg
        .into_iter()
        .map(|(to_id, a)| {
            json!({
                "toId": to_id, "chatType": a.chat_type, "count": a.count,
                "lastMessageTime": a.last_time, "lastMessage": a.last_text, "lastMessageId": a.last_id,
            })
        })
        .collect())
}

/// 会话内消息搜索（分页）。返回 `{ list: 消息行[], total }`；前端做高亮/成员映射/归一。
/// query 为空则返回该会话全部消息（分页）。
#[tauri::command]
pub fn message_search_in_chat(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    chat_type: i64,
    peer: String,
    query: String,
    page: i64,
    size: i64,
) -> Result<Json, String> {
    use rusqlite::types::Value;
    let db = state.get(&app, &owner_id)?;
    let m = build_match(&app, &query);
    let (fts_tbl, base_tbl, base_cols) = if is_single(chat_type) {
        ("single_message_virtual", "single_message", MSG_COLS_SINGLE)
    } else {
        ("group_message_virtual", "group_message", MSG_COLS_GROUP)
    };
    let filter = if is_single(chat_type) {
        "((fromId=?1 AND toId=?2) OR (fromId=?2 AND toId=?1))"
    } else {
        "(ownerId=?1 AND groupId=?2)"
    };
    // 单聊 ?1=owner ?2=peer；群聊 ?1=owner ?2=groupId(peer)
    let mut where_sql = filter.to_string();
    let mut vals: Vec<Value> = vec![Value::Text(owner_id.clone()), Value::Text(peer.clone())];
    if let Some(m) = &m {
        where_sql += &format!(" AND messageBody MATCH ?{}", vals.len() + 1);
        vals.push(Value::Text(m.clone()));
    }

    let (total, ids) = {
        let idx = db.index.lock().unwrap();
        ensure_fts(&idx).map_err(|e| e.to_string())?;
        let total: i64 = idx
            .query_row(
                &format!("SELECT count(*) FROM {fts_tbl} WHERE {where_sql}"),
                rusqlite::params_from_iter(vals.iter()),
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;

        let offset = (page.max(1) - 1) * size;
        let mut pv = vals.clone();
        let off_ph = pv.len() + 1;
        pv.push(Value::Integer(offset));
        let size_ph = pv.len() + 1;
        pv.push(Value::Integer(size));
        let sql = format!(
            "SELECT messageId FROM {fts_tbl} WHERE {where_sql} ORDER BY sequence DESC LIMIT ?{off_ph}, ?{size_ph}"
        );
        let mut stmt = idx.prepare(&sql).map_err(|e| e.to_string())?;
        let ids: Vec<String> = stmt
            .query_map(rusqlite::params_from_iter(pv.iter()), |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())?;
        (total, ids)
    };

    let list = {
        let conn = db.main.lock().unwrap();
        load_by_ids(&conn, base_tbl, base_cols, &ids, "ORDER BY messageTime DESC").map_err(|e| e.to_string())?
    };
    // 与 page 同口径：渲染就绪的 canonical（body/extra 对象 + 派生字段）
    let list: Vec<Json> = list
        .into_iter()
        .map(|row| match row {
            Json::Object(m) => Json::Object(canonicalize_obj(m, &owner_id)),
            other => other,
        })
        .collect();
    Ok(json!({ "list": list, "total": total }))
}

// ---- Tauri 命令（app 命令，无需插件权限文件）----

/// 游标分页拉取会话消息。`peer` = 对方 id（单聊）/ 群 id（群聊）；
/// `before_time`/`before_id` = 游标（当前最早一条的 messageTime/messageId，缺省=最新一页）。
#[tauri::command]
pub fn message_page(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    peer: String,
    chat_type: i64,
    before_time: Option<i64>,
    before_id: Option<String>,
    size: i64,
    self_name: Option<String>,
    self_avatar: Option<String>,
) -> Result<Vec<Json>, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    page(
        &conn, &owner_id, &peer, chat_type,
        before_time, before_id.as_deref(), size,
        self_name.as_deref().unwrap_or(""), self_avatar.as_deref().unwrap_or(""),
    )
    .map_err(|e| e.to_string())
}

/// 批量为一组记录写 FTS（文本消息），先分词再单锁批量 upsert。
fn index_fts_batch(app: &AppHandle, db: &UserDb, chat_type: i64, records: &[MsgRecord]) {
    let tokenized: Vec<(&MsgRecord, String)> = records
        .iter()
        .filter_map(|r| {
            if !is_text_type(r.content_type) {
                return None;
            }
            let text = body_text(&r.body)?;
            let tokens = tokenize(app, &text);
            if tokens.trim().is_empty() {
                None
            } else {
                Some((r, tokens))
            }
        })
        .collect();
    if tokenized.is_empty() {
        return;
    }
    if let Ok(idx) = db.index.lock() {
        let _ = ensure_fts(&idx);
        for (r, tokens) in tokenized {
            let _ = fts_upsert(&idx, chat_type, r, &tokens);
        }
    }
}

/// 批量落库云端历史（JS 带鉴权拉取分页后转交；Rust 只做映射+幂等落库+FTS 索引）。
/// `chat_type` 用消息码（1000/1001），`peer` = 会话对端 id（单聊对方 / 群 id），返回落库条数。
#[tauri::command]
pub fn message_persist_history(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    chat_type: i64,
    peer: String,
    records: Vec<Json>,
) -> Result<usize, String> {
    if records.is_empty() {
        return Ok(0);
    }
    let db = state.get(&app, &owner_id)?;
    let recs: Vec<MsgRecord> = records
        .iter()
        .filter_map(|vo| record_from_history(&owner_id, chat_type, &peer, vo))
        .collect();
    {
        let conn = db.main.lock().unwrap();
        ensure_tables(&conn).map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        for r in &recs {
            upsert(&tx, r, chat_type).map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
    }
    index_fts_batch(&app, &db, chat_type, &recs);
    Ok(recs.len())
}

/// Json → rusqlite 值（供动态 UPDATE 绑定）。
pub(crate) fn json_to_sql(v: &Json) -> rusqlite::types::Value {
    use rusqlite::types::Value;
    match v {
        Json::Null => Value::Null,
        Json::Bool(b) => Value::Integer(*b as i64),
        Json::Number(n) => n
            .as_i64()
            .map(Value::Integer)
            .or_else(|| n.as_f64().map(Value::Real))
            .unwrap_or(Value::Null),
        Json::String(s) => Value::Text(s.clone()),
        other => Value::Text(other.to_string()),
    }
}

fn base_table(chat_type: i64) -> &'static str {
    if is_single(chat_type) {
        "single_message"
    } else {
        "group_message"
    }
}

/// 更新一条消息的指定列（撤回/状态等）。撤回（内容类型转非文本）时同步删 FTS。
#[tauri::command]
pub fn message_update(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    chat_type: i64,
    message_id: String,
    patch: Json,
) -> Result<(), String> {
    let obj = patch.as_object().ok_or_else(|| "patch 非对象".to_string())?;
    const COLS: &[&str] = &[
        "messageBody",
        "messageContentType",
        "readStatus",
        "extra",
        "messageTime",
        "sequence",
    ];
    let mut sets = Vec::new();
    let mut vals: Vec<rusqlite::types::Value> = Vec::new();
    for col in COLS {
        if let Some(v) = obj.get(*col) {
            sets.push(format!("{col} = ?{}", vals.len() + 1));
            vals.push(json_to_sql(v));
        }
    }
    let db = state.get(&app, &owner_id)?;
    if !sets.is_empty() {
        vals.push(rusqlite::types::Value::Text(message_id.clone()));
        let sql = format!(
            "UPDATE {} SET {} WHERE messageId = ?{}",
            base_table(chat_type),
            sets.join(", "),
            vals.len()
        );
        let conn = db.main.lock().unwrap();
        ensure_tables(&conn).map_err(|e| e.to_string())?;
        conn.execute(&sql, rusqlite::params_from_iter(vals.iter()))
            .map_err(|e| e.to_string())?;
    }
    // 撤回：内容类型变为非文本 → 删 FTS 索引
    if let Some(ct) = obj.get("messageContentType").map(|v| json_i64(Some(v), 0)) {
        if !is_text_type(ct) {
            if let Ok(idx) = db.index.lock() {
                let _ = fts_delete_by_id(&idx, chat_type, &message_id);
            }
        }
    }
    Ok(())
}

/// 删除一条消息（基表 + FTS）。
#[tauri::command]
pub fn message_delete(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    chat_type: i64,
    message_id: String,
) -> Result<(), String> {
    let db = state.get(&app, &owner_id)?;
    {
        let conn = db.main.lock().unwrap();
        ensure_tables(&conn).map_err(|e| e.to_string())?;
        conn.execute(
            &format!("DELETE FROM {} WHERE messageId = ?1", base_table(chat_type)),
            params![message_id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Ok(idx) = db.index.lock() {
        let _ = fts_delete_by_id(&idx, chat_type, &message_id);
    }
    Ok(())
}

/// 清空一个会话的消息（基表 + FTS）。单聊双向对，群聊按 groupId+ownerId。
#[tauri::command]
pub fn message_clear_session(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    chat_type: i64,
    peer: String,
) -> Result<(), String> {
    let db = state.get(&app, &owner_id)?;
    {
        let conn = db.main.lock().unwrap();
        ensure_tables(&conn).map_err(|e| e.to_string())?;
        if is_single(chat_type) {
            conn.execute(
                "DELETE FROM single_message WHERE (fromId=?1 AND toId=?2) OR (fromId=?2 AND toId=?1)",
                params![owner_id, peer],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "DELETE FROM group_message WHERE groupId=?1 AND ownerId=?2",
                params![peer, owner_id],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    if let Ok(idx) = db.index.lock() {
        let _ = ensure_fts(&idx);
        let _ = if is_single(chat_type) {
            idx.execute(
                "DELETE FROM single_message_virtual WHERE (fromId=?1 AND toId=?2) OR (fromId=?2 AND toId=?1)",
                params![owner_id, peer],
            )
        } else {
            idx.execute(
                "DELETE FROM group_message_virtual WHERE groupId=?1 AND ownerId=?2",
                params![peer, owner_id],
            )
        };
    }
    Ok(())
}

/// 清空本地全部消息（单聊+群聊 基表 + FTS）。会话预览清理属 chat 域，不在此。
#[tauri::command]
pub fn message_clear_all(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
) -> Result<(), String> {
    let db = state.get(&app, &owner_id)?;
    {
        let conn = db.main.lock().unwrap();
        ensure_tables(&conn).map_err(|e| e.to_string())?;
        conn.execute_batch("DELETE FROM single_message; DELETE FROM group_message;")
            .map_err(|e| e.to_string())?;
    }
    if let Ok(idx) = db.index.lock() {
        let _ = ensure_fts(&idx);
        let _ = idx.execute_batch(
            "DELETE FROM single_message_virtual; DELETE FROM group_message_virtual;",
        );
    }
    Ok(())
}

/// 会话内图片/视频消息（media 预览用）。IMAGE=100 VIDEO=110。
#[tauri::command]
pub fn message_media_urls(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    chat_type: i64,
    peer: String,
) -> Result<Vec<Json>, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    ensure_tables(&conn).map_err(|e| e.to_string())?;
    let sql = if is_single(chat_type) {
        "SELECT messageId,fromId,toId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra
         FROM single_message
         WHERE ((fromId=?1 AND toId=?2) OR (fromId=?2 AND toId=?1)) AND messageContentType IN (100,110)
         ORDER BY messageTime ASC"
    } else {
        "SELECT messageId,fromId,groupId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra
         FROM group_message
         WHERE groupId=?1 AND messageContentType IN (100,110)
         ORDER BY messageTime ASC"
    };
    let (p1, p2) = if is_single(chat_type) { (owner_id.as_str(), peer.as_str()) } else { (peer.as_str(), owner_id.as_str()) };
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let rows = stmt
        .query_map(params![p1, p2], |r| row_to_json(r, &cols))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())
}

/// 会话本地最大 sequence。
#[tauri::command]
pub fn message_max_sequence(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    peer: String,
    chat_type: i64,
) -> Result<i64, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    max_sequence(&conn, &owner_id, &peer, chat_type).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed_single(conn: &Connection) {
        conn.execute_batch(
            "CREATE TABLE single_message (
                messageId TEXT PRIMARY KEY, fromId TEXT, toId TEXT, ownerId TEXT,
                messageBody TEXT, messageContentType INTEGER, messageTime INTEGER,
                messageType INTEGER, readStatus INTEGER, sequence INTEGER, extra TEXT);",
        )
        .unwrap();
        // a↔b 会话三条，时间乱序插入
        let rows = [
            ("m2", "a", "b", 200i64, 2i64),
            ("m1", "b", "a", 100, 1),
            ("m3", "a", "b", 300, 3),
        ];
        for (id, from, to, t, seq) in rows {
            conn.execute(
                "INSERT INTO single_message (messageId,fromId,toId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra)
                 VALUES (?1,?2,?3,'a','{\"text\":\"hi\"}',0,?4,1000,0,?5,NULL)",
                params![id, from, to, t, seq],
            ).unwrap();
        }
    }

    #[test]
    fn single_page_is_ascending_and_bidirectional() {
        let conn = Connection::open_in_memory().unwrap();
        seed_single(&conn);

        let rows = page(&conn, "a", "b", CODE_SINGLE, None, None, 10, "", "").unwrap();
        let ids: Vec<&str> = rows.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids, ["m1", "m2", "m3"]); // ASC by messageTime，含 b→a 反向
        assert_eq!(count(&conn, "a", "b", CODE_SINGLE).unwrap(), 3);
        assert_eq!(max_sequence(&conn, "a", "b", CODE_SINGLE).unwrap(), 3);
    }

    #[test]
    fn single_cursor_pagination() {
        let conn = Connection::open_in_memory().unwrap();
        seed_single(&conn); // m1(t100) m2(t200) m3(t300)
        // 首页(游标空) size=2：最新两条 DESC(m3,m2) → 转 ASC [m2,m3]
        let p1 = page(&conn, "a", "b", CODE_SINGLE, None, None, 2, "", "").unwrap();
        let ids1: Vec<&str> = p1.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids1, ["m2", "m3"]);
        // 上翻：游标=当前最早 m2(t=200) → 取更早一页 [m1]（不含 m2/m3，不重不漏）
        let older = page(&conn, "a", "b", CODE_SINGLE, Some(200), Some("m2"), 2, "", "").unwrap();
        let ids2: Vec<&str> = older.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids2, ["m1"]);
        // 再上翻：已无更早 → 空（前端据此置 hasMore=false）
        let none = page(&conn, "a", "b", CODE_SINGLE, Some(100), Some("m1"), 2, "", "").unwrap();
        assert!(none.is_empty());
    }

    #[test]
    fn cursor_breaks_millisecond_ties_deterministically() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        // 三条同一毫秒：靠 messageId 作严格 tiebreaker，避免游标翻页在 ms 并列处跳/漏
        for id in ["a1", "a2", "a3"] {
            let d = json!({ "messageId": id, "fromId": "x", "toId": "y", "messageBody": {"text":"t"},
                "messageContentType": 1, "messageTime": 1_700_000_000_000i64, "sequence": 1 });
            upsert(&conn, &record_from_ws("x", CODE_SINGLE, &d).unwrap(), CODE_SINGLE).unwrap();
        }
        // 首页 size=2：DESC(a3,a2) → ASC [a2,a3]
        let p1 = page(&conn, "x", "y", CODE_SINGLE, None, None, 2, "", "").unwrap();
        let ids1: Vec<&str> = p1.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids1, ["a2", "a3"]);
        // 游标=a2(同一 ms)：messageId<'a2' 仅命中 a1 → [a1]
        let older = page(&conn, "x", "y", CODE_SINGLE, Some(1_700_000_000_000), Some("a2"), 2, "", "").unwrap();
        let ids2: Vec<&str> = older.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids2, ["a1"]);
    }

    #[test]
    fn persist_ws_message_and_read_back() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();

        // 模拟 WS data：body 为对象、时间戳合法
        let data = json!({
            "messageId": "x1", "fromId": "b", "toId": "a",
            "messageBody": { "text": "hello" }, "messageContentType": 1,
            "messageTime": 1_700_000_000_000i64, "messageType": 1000, "sequence": 5
        });
        let r = record_from_ws("a", CODE_SINGLE, &data).unwrap();
        upsert(&conn, &r, CODE_SINGLE).unwrap();

        let rows = page(&conn, "a", "b", CODE_SINGLE, None, None, 10, "", "").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["messageId"], "x1");
        assert_eq!(rows[0]["ownerId"], "a"); // owner 由参数补全
        assert_eq!(rows[0]["messageBody"]["text"], "hello"); // canonical：body 解析为对象
        assert_eq!(rows[0]["isOwner"], false); // fromId=b ≠ owner=a
        assert_eq!(rows[0]["sendStatus"], "sent");
        assert_eq!(rows[0]["sequence"], 5);
        assert_eq!(max_sequence(&conn, "a", "b", CODE_SINGLE).unwrap(), 5);
    }

    #[test]
    fn upsert_is_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        let data = json!({ "messageId": "d1", "fromId": "a", "toId": "b",
            "messageBody": {"text":"v1"}, "messageContentType": 1, "messageTime": 1_700_000_000_000i64, "sequence": 1 });
        upsert(&conn, &record_from_ws("a", CODE_SINGLE, &data).unwrap(), CODE_SINGLE).unwrap();
        // 同 messageId 重投，body 变更 → 覆盖不新增行
        let data2 = json!({ "messageId": "d1", "fromId": "a", "toId": "b",
            "messageBody": {"text":"v2"}, "messageContentType": 1, "messageTime": 1_700_000_000_000i64, "sequence": 2 });
        upsert(&conn, &record_from_ws("a", CODE_SINGLE, &data2).unwrap(), CODE_SINGLE).unwrap();

        assert_eq!(count(&conn, "a", "b", CODE_SINGLE).unwrap(), 1);
        let rows = page(&conn, "a", "b", CODE_SINGLE, None, None, 10, "", "").unwrap();
        assert_eq!(rows[0]["messageBody"]["text"], "v2");
    }

    #[test]
    fn snowflake_message_time_rejected() {
        // 误填雪花 id（~1.9e18，超出合法毫秒区间）→ 回退当前时间，而非存成脏值
        let t = message_time_ms(Some(&json!(1_900_000_000_000_000_000i64)));
        assert!(t >= MIN_EPOCH_MS && t <= MAX_EPOCH_MS);
    }

    #[test]
    fn iso_local_datetime_parsed_as_utc() {
        // 后端历史 messageTime 是 LocalDateTime(UTC) 的 ISO 串 → 精确 epoch ms（此前漏解析致全部回退 now）
        assert_eq!(message_time_ms(Some(&json!("2026-07-14T02:29:04.512"))), 1_783_996_144_512);
        assert_eq!(message_time_ms(Some(&json!("2026-07-14T02:29:04"))), 1_783_996_144_000); // 无毫秒
        assert_eq!(message_time_ms(Some(&json!("2026-07-14T02:29:04.5"))), 1_783_996_144_500); // 单位小数秒补零
        // 数字 / 纯数字毫秒串仍直取
        assert_eq!(message_time_ms(Some(&json!(1_700_000_000_000i64))), 1_700_000_000_000);
        assert_eq!(message_time_ms(Some(&json!("1700000000000"))), 1_700_000_000_000);
    }

    #[test]
    fn history_single_toid_direction() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        // owner=me, peer=friend
        let vo_in = json!({ "messageId":"h1","fromId":"friend","message":{"text":"hi"},
            "messageContentType":1,"messageTime":1_700_000_000_000i64,"sequence":1 });
        let vo_out = json!({ "messageId":"h2","fromId":"me","message":{"text":"yo"},
            "messageContentType":1,"messageTime":1_700_000_000_001i64,"sequence":2 });
        let r_in = record_from_history("me", CODE_SINGLE, "friend", &vo_in).unwrap();
        let r_out = record_from_history("me", CODE_SINGLE, "friend", &vo_out).unwrap();
        assert_eq!(r_in.peer, "me"); // 对方发→toId=owner
        assert_eq!(r_out.peer, "friend"); // 自己发→toId=peer
        upsert(&conn, &r_in, CODE_SINGLE).unwrap();
        upsert(&conn, &r_out, CODE_SINGLE).unwrap();
        // 双向会话 (me,friend) 两条都能读到
        let rows = page(&conn, "me", "friend", CODE_SINGLE, None, None, 10, "", "").unwrap();
        let ids: Vec<&str> = rows.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids, ["h1", "h2"]);
    }

    #[test]
    fn clear_session_removes_only_that_session() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        for (id, from, to) in [("a1", "a", "b"), ("a2", "b", "a"), ("c1", "a", "c")] {
            let d = json!({ "messageId": id, "fromId": from, "toId": to,
                "messageBody": {"text":"x"}, "messageContentType": 1, "messageTime": 1_700_000_000_000i64, "sequence": 1 });
            upsert(&conn, &record_from_ws("a", CODE_SINGLE, &d).unwrap(), CODE_SINGLE).unwrap();
        }
        // 清 a↔b 会话（双向），a↔c 保留
        conn.execute(
            "DELETE FROM single_message WHERE (fromId=?1 AND toId=?2) OR (fromId=?2 AND toId=?1)",
            params!["a", "b"],
        ).unwrap();
        assert_eq!(count(&conn, "a", "b", CODE_SINGLE).unwrap(), 0);
        assert_eq!(count(&conn, "a", "c", CODE_SINGLE).unwrap(), 1);
    }

    #[test]
    fn media_urls_filters_image_video() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        for (id, ct) in [("t1", 1i64), ("i1", 100), ("v1", 110)] {
            let d = json!({ "messageId": id, "fromId": "a", "toId": "b",
                "messageBody": {"text":"x"}, "messageContentType": ct, "messageTime": 1_700_000_000_000i64, "sequence": 1 });
            upsert(&conn, &record_from_ws("a", CODE_SINGLE, &d).unwrap(), CODE_SINGLE).unwrap();
        }
        // messageContentType INTEGER 亲和 → IN(100,110) 生效（TEXT 亲和会漏）
        let mut stmt = conn.prepare(
            "SELECT messageId FROM single_message WHERE ((fromId=?1 AND toId=?2) OR (fromId=?2 AND toId=?1)) AND messageContentType IN (100,110) ORDER BY messageTime",
        ).unwrap();
        let ids: Vec<String> = stmt.query_map(params!["a", "b"], |r| r.get(0)).unwrap().collect::<Result<_,_>>().unwrap();
        assert_eq!(ids, ["i1", "v1"]);
    }

    #[test]
    fn fts_write_and_match() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_fts(&conn).unwrap();
        let r = MsgRecord {
            message_id: "f1".into(), from_id: "a".into(), peer: "b".into(), owner_id: "a".into(),
            body: "{\"text\":\"你好世界\"}".into(), content_type: 1, message_time: 1,
            message_type: 1000, read_status: 0, sequence: 1, extra: None,
        };
        // 已分词文本（空格分隔，模拟 jieba 产出）
        fts_upsert(&conn, CODE_SINGLE, &r, "你好 世界").unwrap();
        let hit = fts_match_ids(&conn, "single_message_virtual", "\"你好\"* AND \"世界\"*", 10).unwrap();
        assert_eq!(hit, ["f1"]);
        let miss = fts_match_ids(&conn, "single_message_virtual", "\"不存在\"*", 10).unwrap();
        assert!(miss.is_empty());
        // 幂等：重写同 id 不产生重复
        fts_upsert(&conn, CODE_SINGLE, &r, "你好 世界").unwrap();
        assert_eq!(fts_match_ids(&conn, "single_message_virtual", "\"你好\"*", 10).unwrap().len(), 1);
    }

    #[test]
    fn group_persist_uses_group_table() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        let data = json!({ "messageId": "g1", "fromId": "u9", "groupId": "grp",
            "messageBody": {"text":"hi group"}, "messageContentType": 1, "messageTime": 1_700_000_000_000i64, "sequence": 3 });
        let r = record_from_ws("me", 1001, &data).unwrap();
        upsert(&conn, &r, 1001).unwrap();
        // 群会话读取：peer=groupId, owner=me
        let rows = page(&conn, "me", "grp", 1001, None, None, 10, "", "").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["groupId"], "grp");
    }

    #[test]
    fn page_fills_display_identity() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        // 单聊 chats 行（对端展示名/头像）
        conn.execute_batch(
            "CREATE TABLE chats (chatId TEXT, ownerId TEXT, toId TEXT, name TEXT, avatar TEXT);
             INSERT INTO chats (ownerId,toId,name,avatar) VALUES ('me','friend','小明','f.png');",
        )
        .unwrap();
        for (id, from, to) in [("s1", "friend", "me"), ("s2", "me", "friend")] {
            let d = json!({ "messageId": id, "fromId": from, "toId": to,
                "messageBody": {"text":"x"}, "messageContentType": 1, "messageTime": 1_700_000_000_000i64, "sequence": 1 });
            upsert(&conn, &record_from_ws("me", CODE_SINGLE, &d).unwrap(), CODE_SINGLE).unwrap();
        }
        let rows = page(&conn, "me", "friend", CODE_SINGLE, None, None, 10, "我", "me.png").unwrap();
        let by_id = |id: &str| rows.iter().find(|r| r["messageId"] == id).unwrap().clone();
        // 对方发：取会话对端名/头像
        assert_eq!(by_id("s1")["name"], "小明");
        assert_eq!(by_id("s1")["avatar"], "f.png");
        assert_eq!(by_id("s1")["isOwner"], false);
        // 本人发：取 self（透传）
        assert_eq!(by_id("s2")["name"], "我");
        assert_eq!(by_id("s2")["avatar"], "me.png");
        assert_eq!(by_id("s2")["isOwner"], true);
    }

    #[test]
    fn page_fills_group_member_identity() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE chats (ownerId TEXT, toId TEXT, name TEXT, avatar TEXT);
             INSERT INTO chats (ownerId,toId,name,avatar) VALUES ('me','grp','技术群','g.png');
             CREATE TABLE group_members (groupId TEXT, userId TEXT, name TEXT, avatar TEXT);
             INSERT INTO group_members (groupId,userId,name,avatar) VALUES ('grp','u9','老王','w.png');",
        )
        .unwrap();
        for (id, from) in [("g1", "u9"), ("g2", "unknown")] {
            let d = json!({ "messageId": id, "fromId": from, "groupId": "grp",
                "messageBody": {"text":"hi"}, "messageContentType": 1, "messageTime": 1_700_000_000_000i64, "sequence": 1 });
            upsert(&conn, &record_from_ws("me", 1001, &d).unwrap(), 1001).unwrap();
        }
        let rows = page(&conn, "me", "grp", 1001, None, None, 10, "我", "me.png").unwrap();
        let by_id = |id: &str| rows.iter().find(|r| r["messageId"] == id).unwrap().clone();
        // 群成员：取成员名/头像
        assert_eq!(by_id("g1")["name"], "老王");
        assert_eq!(by_id("g1")["avatar"], "w.png");
        // 非成员（退群/未同步）：回退群会话名
        assert_eq!(by_id("g2")["name"], "技术群");
    }
}
