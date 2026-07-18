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
    /// 会话身份：单聊=对端本人，群聊=**群**（群名/群头像）——故群聊不可拿它兜底发送者。
    chat_name: String,
    chat_avatar: String,
    /// 单聊 true。决定兜底取会话身份还是「用户{fromId}」，见 [`fill_identity`]。
    is_single: bool,
    /// 群成员 userId → (显示名, avatar)；单聊为空。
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

/// 群成员 userId → (显示名, avatar)，用于群消息发送者展示。
///
/// 显示名按三端统一口径解析：**好友备注（我给他起的）> 群昵称（他在本群起的）> 用户昵称**，
/// 即「我的叫法」压过「他的叫法」——与前端 `resolveMemberName`（src/utils/displayName.ts）、
/// 移动端 `GroupMember.displayName` 同口径。
///
/// `NULLIF(x,'')` 不可省：清空时服务端写 NULL，但同步链路往返可能落成空串；
/// 空串必须视为「未设置」继续回退，否则气泡上的发送者名会显示成空白。
fn load_member_identities(conn: &Connection, group_id: &str) -> HashMap<String, (String, String)> {
    let mut map = HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT userId, \
         COALESCE(NULLIF(friendRemark,''), NULLIF(groupNickname,''), NULLIF(name,''), ''), \
         COALESCE(avatar,'') \
         FROM group_members WHERE groupId=?1",
    ) {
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
/// 本人→self 优先；他人→群成员优先（DB 无 senderNickname 列，天然跳过 denorm）。
///
/// **兜底按会话类型分流**：单聊的会话身份就是对端本人，回退到它是对的；
/// 群聊的会话身份是群名/群头像，回退过去会让每个查不到的发送者都顶着群名、群头像发言
/// （曾经的真实现象：成员表未同步时，群里每个人都显示成群名）。
/// 故群聊兜底为「用户{fromId}」+ 空头像，与前端 `deriveSenderIdentity`、
/// 移动端 `GroupMember.resolveSenderDisplay` 三端一致。
fn fill_identity(obj: &mut Map<String, Json>, owner: &str, ctx: &IdentityCtx) {
    let pick = |primary: &str, fallback: &str| -> String {
        if primary.is_empty() { fallback.to_string() } else { primary.to_string() }
    };
    let from_id = obj.get("fromId").and_then(Json::as_str).unwrap_or("");
    let (peer_name, peer_avatar) = if ctx.is_single {
        (ctx.chat_name.clone(), ctx.chat_avatar.clone())
    } else {
        (format!("用户{from_id}"), String::new())
    };
    let (name, avatar) = if from_id == owner {
        (pick(&ctx.self_name, &peer_name), pick(&ctx.self_avatar, &peer_avatar))
    } else if let Some((n, a)) = ctx.members.get(from_id) {
        (pick(n, &peer_name), pick(a, &peer_avatar))
    } else {
        (peer_name, peer_avatar)
    };
    obj.insert("name".into(), json!(name));
    obj.insert("avatar".into(), json!(avatar));
}

/// 游标分页拉取一个会话的消息（取早于游标的最新 size 条，DESC 窗口后转 ASC）。
/// 返回**完全渲染就绪**的 canonical（含 name/avatar，前端零派生）。`self_*` 为本人展示名/头像
/// （本人态存 storage 非 SQLite，故由调用方透传，Rust 不复刻用户态存储）。
///
/// 排序与游标都用 `sequence` —— 它是服务端按会话分配的权威顺序，是会话内先后的**唯一真相**，
/// 且会话内唯一，本身即构成严格全序（不需要 tiebreaker）。不能用 messageTime：它混用了
/// 设备时钟与服务端时钟，且同毫秒无定序，与前端内存列表（`upsertOrderedWindowed` 按 sequence）
/// 口径不一致会让「DB 翻上来的历史」和「实时到达的消息」在同一列表里错位。
///
/// 本表只存**服务端消息**（前端乐观占位只进内存不落库，见 `insertOptimisticMessage`；
/// 表里也没有 sendStatus/messageTempId 列），故 `sequence` 恒 > 0，
/// 「占位恒排最后」的约定只存在于内存列表，SQL 侧无需处理。
pub fn page(
    conn: &Connection,
    owner: &str,
    peer: &str,
    chat_type: i64,
    before_sequence: Option<i64>,
    size: i64,
    self_name: &str,
    self_avatar: &str,
) -> rusqlite::Result<Vec<Json>> {
    // 游标分页：取「严格早于游标 sequence」的最新 size 条（DESC 窗口后转 ASC）。
    // 与 offset 不同，不受新消息插入影响，不跳不漏。
    //
    // 游标子句按「有无游标」分别成句，而不是写成 `?3 IS NULL OR sequence < ?3`：后者**不可 sarg**，
    // SQLite 无法把它用作索引的范围约束（EXPLAIN QUERY PLAN 里 `sequence<?` 会从索引条件中消失，
    // 退化成取出全会话再过滤），等于白建 idx_*_session 的第三列。
    let cursor = if before_sequence.is_some() { "AND sequence < ?4" } else { "" };
    let sql = if is_single(chat_type) {
        // 会话身份用 peerId 单列命中（见 single_peer_id）：此处若退回双向 OR，
        // SQLite 会走 MULTI-INDEX OR 而两路结果不做有序归并，ORDER BY 必然退回临时 B 树。
        format!(
            "SELECT messageId,fromId,toId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra
             FROM single_message
             WHERE peerId=?1 AND ownerId=?2 {cursor}
             ORDER BY sequence DESC LIMIT ?3"
        )
    } else {
        format!(
            "SELECT messageId,fromId,groupId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra
             FROM group_message
             WHERE groupId=?1 AND ownerId=?2 {cursor}
             ORDER BY sequence DESC LIMIT ?3"
        )
    };
    // 两支均为 ?1=会话身份(peerId/groupId) ?2=owner
    let (p1, p2) = (peer, owner);

    // 展示身份上下文：每会话一次性备好（对端 chats 行 + 群成员映射），避免逐行查库。
    let (chat_name, chat_avatar) = lookup_chat_display(conn, owner, peer);
    let ctx = IdentityCtx {
        self_name: self_name.to_string(),
        self_avatar: self_avatar.to_string(),
        chat_name,
        chat_avatar,
        is_single: is_single(chat_type),
        members: if is_single(chat_type) { HashMap::new() } else { load_member_identities(conn, peer) },
    };

    let mut stmt = conn.prepare(&sql)?;
    let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    // 两种游标形态的占位符个数不同，故分别绑定（rusqlite 要求参数个数与语句严格一致）
    let mut rows = match before_sequence {
        Some(seq) => stmt.query(params![p1, p2, size, seq])?,
        None => stmt.query(params![p1, p2, size])?,
    };
    let mut out: Vec<Json> = Vec::new();
    while let Some(row) = rows.next()? {
        match row_to_json(row, &cols)? {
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
            "SELECT count(*) FROM single_message WHERE peerId=?2 AND ownerId=?1",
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

// ==================== 历史增量拉取游标 ====================
//
// 游标语义是「(0, syncedUpTo] 区间的消息已**完整**交付到本地」，而不是「本地见过的最大 sequence」。
// 两者在乱序到达时不等价，这个区别正是丢消息的根因：
//
//   netcore 收帧即落库（deliver_inbound → persist_incoming，先落库再 emit 给前端），
//   所以初始化期到达的实时消息 seq=7 会立刻进库。若拿 MAX(sequence) 当游标，它被顶到 7，
//   随后历史拉取 `sequence > 7` 就把 1~6 永久跳过了 —— 且前端的 RealtimeBuffer 挡不住这一点，
//   它只延迟 TS 侧的 UI 处理，不影响 Rust 落库。
//
// 因此游标必须独立记账，**只由历史拉取推进**（拉取本身证明了区间完整）；
// 实时消息仅在与游标严格相邻时才推进（相邻 = 本地持有连续前缀，见 advance_synced_up_to_if_contiguous）。
//
// 服务端段式发号允许空洞（块尾作废），故不能靠连续性判定丢失；游标停在空洞处会被下一次拉取跨过去，自愈。

/// 会话历史已完整同步到的 sequence；无记录（从未同步过）归 0。
pub fn synced_up_to(
    conn: &Connection,
    owner: &str,
    peer: &str,
    chat_type: i64,
) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT syncedUpTo FROM message_sync_cursor WHERE ownerId=?1 AND peer=?2 AND chatType=?3",
        params![owner, peer, chat_type],
        |r| r.get(0),
    )
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(0),
        other => Err(other),
    })
}

/// 历史拉取推进游标（只进不退）：调用方须保证 `(旧游标, value]` 区间已全部落库。
pub fn advance_synced_up_to(
    conn: &Connection,
    owner: &str,
    peer: &str,
    chat_type: i64,
    value: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO message_sync_cursor (ownerId, peer, chatType, syncedUpTo) VALUES (?1,?2,?3,?4)
         ON CONFLICT(ownerId, peer, chatType) DO UPDATE SET syncedUpTo=excluded.syncedUpTo
         WHERE excluded.syncedUpTo > message_sync_cursor.syncedUpTo",
        params![owner, peer, chat_type, value],
    )?;
    Ok(())
}

/// 实时消息推进游标：**仅当**与游标严格相邻（`游标 + 1 = sequence`）时推进。
///
/// 相邻即证明本地持有从 0 起的连续前缀，可安全推进；不相邻说明中间有洞，原地不动、留给历史拉取补齐。
/// 没有这一步，长时间在线会让游标严重滞后，每次重连都从头重拉一大段。
/// 条件写在 SQL 里（原子）：并发落库不会竞态越过空洞。
pub fn advance_synced_up_to_if_contiguous(
    conn: &Connection,
    owner: &str,
    peer: &str,
    chat_type: i64,
    sequence: i64,
) -> rusqlite::Result<()> {
    if sequence <= 0 {
        return Ok(());
    }
    // 首条消息（无游标记录）只有 sequence=1 才构成连续前缀
    if sequence == 1 {
        conn.execute(
            "INSERT OR IGNORE INTO message_sync_cursor (ownerId, peer, chatType, syncedUpTo)
             VALUES (?1,?2,?3,1)",
            params![owner, peer, chat_type],
        )?;
    }
    conn.execute(
        "UPDATE message_sync_cursor SET syncedUpTo=?4
         WHERE ownerId=?1 AND peer=?2 AND chatType=?3 AND syncedUpTo + 1 = ?4",
        params![owner, peer, chat_type, sequence],
    )?;
    Ok(())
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
    /// 单聊会话身份（见 [`single_peer_id`]）。群聊不写此列——groupId 本身就是会话身份。
    peer_id: String,
    owner_id: String,
    body: String,
    content_type: i64,
    message_time: i64,
    message_type: i64,
    read_status: i64,
    sequence: i64,
    extra: Option<String>,
}

/// 单聊的**会话身份**：从 owner 视角看的「对端 id」。自己发的取 toId，对方发的取 fromId。
///
/// 单聊消息天然是双向的（a→b 与 b→a 同属一个会话），此前只能用
/// `(fromId=owner AND toId=peer) OR (fromId=peer AND toId=owner)` 定位会话。这个 OR 让 SQLite
/// 走 MULTI-INDEX OR：两路索引扫描的结果它**不做有序归并**，因此 `ORDER BY sequence` 必然退回
/// 临时 B 树排序——索引再对也没用。
///
/// `peerId` 把「会话」收敛成**一个恒定的列**（两个方向都填对端），于是
/// `WHERE peerId=? ORDER BY sequence DESC` 可由 `(peerId, sequence)` 索引直接出序，零排序。
fn single_peer_id(owner: &str, from_id: &str, to_id: &str) -> String {
    if from_id == owner { to_id.to_string() } else { from_id.to_string() }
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

/// 归一 messageTime → epoch ms。
///
/// 后端时间字段一律是 **epoch 毫秒**（`MessageRecordVo.messageTime` 是 `Long`），经
/// `JacksonLongIdConfig` 全局序列化为**数字字符串**（雪花 id 防 JS 精度丢失），故这里只需处理
/// 数字与纯数字串两种形态。
///
/// 早先后端发的是 `LocalDateTime` 的**无时区 ISO 串**（值是 UTC），本函数为此手写过一个 ISO 解析器
/// ——那种格式在串上看不出时区，契约只活在注释里，三端都各自解错过。后端换成 epoch 毫秒后
/// 歧义从根上没了，解析器随之删除。**不要再加回 ISO 分支**：它只会让「服务端可以发歧义格式」
/// 这件事重新变得可能。
///
/// 合法毫秒区间外（雪花 id / 非法值）回退当前时间，剔除脏值。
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
            // Long 被全局序列化成数字字符串，故字符串形态是常态而非异常
            if let Ok(i) = s.parse::<i64>() {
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
    let from_id = json_str(data.get("fromId"));
    let peer_id = if is_single(chat_type) {
        single_peer_id(owner, &from_id, &peer) // 单聊 peer 即 toId
    } else {
        peer.clone() // 群聊：会话身份就是 groupId（该列不写，仅保持语义一致）
    };
    let extra = data
        .get("extra")
        .filter(|v| !v.is_null())
        .map(|v| serialize_body(Some(v)));
    Some(MsgRecord {
        message_id,
        from_id,
        peer,
        peer_id,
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
    migrate_single_peer_id(main)?;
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
             messageId TEXT PRIMARY KEY, fromId TEXT, toId TEXT, peerId TEXT, ownerId TEXT,
             messageBody TEXT, messageContentType INTEGER, messageTime INTEGER,
             messageType INTEGER, readStatus INTEGER, sequence INTEGER, extra TEXT);
         CREATE TABLE IF NOT EXISTS group_message (
             messageId TEXT PRIMARY KEY, fromId TEXT, groupId TEXT, ownerId TEXT,
             messageBody TEXT, messageContentType INTEGER, messageTime INTEGER,
             messageType INTEGER, readStatus INTEGER, sequence INTEGER, extra TEXT);
         CREATE TABLE IF NOT EXISTS message_sync_cursor (
             ownerId TEXT NOT NULL, peer TEXT NOT NULL, chatType INTEGER NOT NULL,
             syncedUpTo INTEGER NOT NULL,
             PRIMARY KEY (ownerId, peer, chatType));
         CREATE INDEX IF NOT EXISTS idx_single_message_peer_seq
             ON single_message(peerId, sequence);
         CREATE INDEX IF NOT EXISTS idx_group_message_session
             ON group_message(groupId, ownerId, sequence);",
    )
}

/// 为既有库补 `single_message.peerId` 并回填。
///
/// 本工程没有迁移框架（Rust 侧只靠 `CREATE TABLE IF NOT EXISTS`），而它对**既有表加列无效**，
/// 故用 `PRAGMA table_info` 探测后 `ALTER TABLE`。回填按 owner 视角把两个方向都指向对端。
///
/// **只能在 `ensure_schema`（每个用户库开连接时一次）调用，不能放进 `ensure_tables`** ——
/// 后者在 `persist_incoming` 里每条消息都会走，回填 UPDATE 放那儿等于每条消息扫一次表。
fn migrate_single_peer_id(conn: &Connection) -> rusqlite::Result<()> {
    let has_col = conn
        .prepare("PRAGMA table_info(single_message)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<String>>>()?
        .iter()
        .any(|c| c == "peerId");
    if !has_col {
        conn.execute("ALTER TABLE single_message ADD COLUMN peerId TEXT", [])?;
        // 老索引建在 (toId, fromId, sequence) 上，peerId 到位后它已无用：留着只会白摊写入成本。
        conn.execute("DROP INDEX IF EXISTS idx_single_message_session", [])?;
    }
    // 回填新加列；`peerId=''` 一并兜住历史上漏填的行。命中 (peerId, sequence) 索引，稳定后近乎零成本。
    conn.execute(
        "UPDATE single_message
         SET peerId = CASE WHEN fromId = ownerId THEN toId ELSE fromId END
         WHERE peerId IS NULL OR peerId = ''",
        [],
    )?;
    Ok(())
}

/// 幂等 upsert 一条消息（messageId 主键冲突时更新，对齐前端 insertOrUpdate：断线重投/离线补发不炸主键）。
fn upsert(conn: &Connection, r: &MsgRecord, chat_type: i64) -> rusqlite::Result<()> {
    // 单聊多一列 peerId（会话身份），故两支占位符个数不同，分别成句。
    if is_single(chat_type) {
        conn.execute(
            "INSERT INTO single_message (messageId,fromId,toId,peerId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
             ON CONFLICT(messageId) DO UPDATE SET
               fromId=excluded.fromId, toId=excluded.toId, peerId=excluded.peerId, ownerId=excluded.ownerId,
               messageBody=excluded.messageBody, messageContentType=excluded.messageContentType,
               messageTime=excluded.messageTime, messageType=excluded.messageType,
               readStatus=excluded.readStatus, sequence=excluded.sequence, extra=excluded.extra",
            params![
                r.message_id, r.from_id, r.peer, r.peer_id, r.owner_id, r.body, r.content_type,
                r.message_time, r.message_type, r.read_status, r.sequence, r.extra
            ],
        )?;
    } else {
        conn.execute(
            "INSERT INTO group_message (messageId,fromId,groupId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
             ON CONFLICT(messageId) DO UPDATE SET
               fromId=excluded.fromId, groupId=excluded.groupId, ownerId=excluded.ownerId,
               messageBody=excluded.messageBody, messageContentType=excluded.messageContentType,
               messageTime=excluded.messageTime, messageType=excluded.messageType,
               readStatus=excluded.readStatus, sequence=excluded.sequence, extra=excluded.extra",
            params![
                r.message_id, r.from_id, r.peer, r.owner_id, r.body, r.content_type,
                r.message_time, r.message_type, r.read_status, r.sequence, r.extra
            ],
        )?;
    }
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
        // 先落库、后推游标：反过来则崩在中间会留下一个永远补不回的空洞。
        // 仅相邻才推进，不相邻留给历史拉取补齐（见游标语义说明）。
        advance_synced_up_to_if_contiguous(&conn, owner, &record.peer, chat_type, record.sequence)
            .map_err(|e| e.to_string())?;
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
    // 会话身份恒为「对端」：历史接口的 peer 参数本就是对端 id，与方向无关，故单聊直接取它。
    let peer_id = peer.to_string();
    let extra = vo
        .get("extra")
        .filter(|v| !v.is_null())
        .map(|v| serialize_body(Some(v)));
    Some(MsgRecord {
        message_id,
        from_id,
        peer: peer_col,
        peer_id,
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
/// `before_sequence` = 游标（当前最早一条的 sequence，缺省=最新一页）。
#[tauri::command]
pub fn message_page(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    peer: String,
    chat_type: i64,
    before_sequence: Option<i64>,
    size: i64,
    self_name: Option<String>,
    self_avatar: Option<String>,
) -> Result<Vec<Json>, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    page(
        &conn, &owner_id, &peer, chat_type,
        before_sequence, size,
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
    // 索引跟着正文走：patch 动了 messageBody 或 messageContentType，就按**更新后的行**重建索引。
    //
    // 不能只做「内容类型变成非文本 → 删索引」（此前的写法）：那假设了正文的唯一变更来源是撤回。
    // 但 message_update 是**通用补丁接口**（messageBody 就在可更新列里），任何改写文本正文而
    // 不动内容类型的调用，都会让索引停在旧文本上——搜旧词命中一条已不含它的消息、搜新词反而
    // 搜不到，且全程没有任何报错。以「行的最终状态」为准就不必猜调用方的意图。
    if obj.contains_key("messageBody") || obj.contains_key("messageContentType") {
        reindex_message(&app, &db, chat_type, &message_id);
    }
    Ok(())
}

/// 按**库里的当前行**重建一条消息的 FTS 索引：文本则写入（幂等覆盖），非文本则删除。
///
/// 以行的最终状态为准、而不是猜 patch 的意图，故无论调用方怎么改都不会索引失配。
fn reindex_message(app: &AppHandle, db: &UserDb, chat_type: i64, message_id: &str) {
    let peer_col = if is_single(chat_type) { "toId" } else { "groupId" };
    let record = {
        let conn = db.main.lock().unwrap();
        conn.query_row(
            &format!(
                "SELECT fromId,{peer_col},ownerId,messageBody,messageContentType,messageTime,
                        messageType,readStatus,sequence,extra
                 FROM {} WHERE messageId = ?1",
                base_table(chat_type)
            ),
            params![message_id],
            |r| {
                Ok(MsgRecord {
                    message_id: message_id.to_string(),
                    from_id: r.get(0)?,
                    peer: r.get(1)?,
                    // 只用于写基表，FTS 不需要；此处仅为构造完整记录
                    peer_id: String::new(),
                    owner_id: r.get(2)?,
                    body: r.get(3)?,
                    content_type: r.get(4)?,
                    message_time: r.get(5)?,
                    message_type: r.get(6)?,
                    read_status: r.get(7)?,
                    sequence: r.get(8)?,
                    extra: r.get(9)?,
                })
            },
        )
        .ok()
    };
    let Some(record) = record else { return };

    // 先无条件删旧索引：新正文若是非文本、或分词后无 token（纯符号/emoji），
    // index_fts 会直接返回不写——只有先删干净，旧索引才不会残留。
    if let Ok(idx) = db.index.lock() {
        let _ = fts_delete_by_id(&idx, chat_type, message_id);
    }
    index_fts(app, db, chat_type, &record);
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
                "DELETE FROM single_message WHERE peerId=?2 AND ownerId=?1",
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
         WHERE peerId=?2 AND ownerId=?1 AND messageContentType IN (100,110)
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

/// 会话历史增量拉取的起点：已**完整**同步到的 sequence（从未同步过归 0，即从头全量拉）。
#[tauri::command]
pub fn message_synced_up_to(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    peer: String,
    chat_type: i64,
) -> Result<i64, String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    ensure_tables(&conn).map_err(|e| e.to_string())?;
    synced_up_to(&conn, &owner_id, &peer, chat_type).map_err(|e| e.to_string())
}

/// 历史拉取落盘一页后推进游标。调用方须保证该页消息已全部落库（`message_persist_history` 先行）。
#[tauri::command]
pub fn message_advance_synced_up_to(
    app: AppHandle,
    state: State<'_, DataState>,
    owner_id: String,
    peer: String,
    chat_type: i64,
    synced_up_to: i64,
) -> Result<(), String> {
    let db = state.get(&app, &owner_id)?;
    let conn = db.main.lock().unwrap();
    ensure_tables(&conn).map_err(|e| e.to_string())?;
    advance_synced_up_to(&conn, &owner_id, &peer, chat_type, synced_up_to)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// owner=a 与 b 的单聊，三条**双向**消息（m1 是 b 发来的），时间乱序插入。
    ///
    /// 建表走 `ensure_tables`（与生产同 schema，含 peerId 与索引）；`peerId` 由生产的
    /// [`single_peer_id`] 派生 —— 三条虽方向不同，会话身份都必须是 `b`，这正是它替代双向 OR 的前提。
    /// 不走 `record_from_ws`：那条路径会对 messageTime 做 epoch 范围校验，挡掉这里刻意用的小时间戳。
    fn seed_single(conn: &Connection) {
        ensure_tables(conn).unwrap();
        let rows = [
            ("m2", "a", "b", 200i64, 2i64),
            ("m1", "b", "a", 100, 1),
            ("m3", "a", "b", 300, 3),
        ];
        for (id, from, to, t, seq) in rows {
            let peer_id = single_peer_id("a", from, to);
            conn.execute(
                "INSERT INTO single_message (messageId,fromId,toId,peerId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra)
                 VALUES (?1,?2,?3,?4,'a','{\"text\":\"hi\"}',0,?5,1000,0,?6,NULL)",
                params![id, from, to, peer_id, t, seq],
            ).unwrap();
        }
    }

    /// 双向消息的会话身份必须收敛到同一个 peerId —— peerId 取代双向 OR 的前提。
    #[test]
    fn single_peer_id_is_stable_across_direction() {
        assert_eq!(single_peer_id("a", "a", "b"), "b", "自己发的取 toId");
        assert_eq!(single_peer_id("a", "b", "a"), "b", "对方发的取 fromId");
    }

    #[test]
    fn single_page_is_ascending_and_bidirectional() {
        let conn = Connection::open_in_memory().unwrap();
        seed_single(&conn);

        let rows = page(&conn, "a", "b", CODE_SINGLE, None, 10, "", "").unwrap();
        let ids: Vec<&str> = rows.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids, ["m1", "m2", "m3"]); // ASC by sequence，含 b→a 反向
        assert_eq!(count(&conn, "a", "b", CODE_SINGLE).unwrap(), 3);
    }

    #[test]
    fn single_cursor_pagination() {
        let conn = Connection::open_in_memory().unwrap();
        seed_single(&conn); // m1(seq1) m2(seq2) m3(seq3)
        // 首页(游标空) size=2：最新两条 DESC(m3,m2) → 转 ASC [m2,m3]
        let p1 = page(&conn, "a", "b", CODE_SINGLE, None, 2, "", "").unwrap();
        let ids1: Vec<&str> = p1.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids1, ["m2", "m3"]);
        // 上翻：游标=当前最早 m2(seq=2) → 取更早一页 [m1]（不含 m2/m3，不重不漏）
        let older = page(&conn, "a", "b", CODE_SINGLE, Some(2), 2, "", "").unwrap();
        let ids2: Vec<&str> = older.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids2, ["m1"]);
        // 再上翻：已无更早 → 空（前端据此置 hasMore=false）
        let none = page(&conn, "a", "b", CODE_SINGLE, Some(1), 2, "", "").unwrap();
        assert!(none.is_empty());
    }

    /// 分页顺序由 `sequence` 决定，与 `messageTime` 无关。
    ///
    /// messageTime 混用设备时钟（本端）与服务端时钟，同毫秒还无定序；只要拿它排，
    /// 两端就会对同一会话渲染出不同顺序（移动端与桌面端对不上的根因）。
    /// 这里让 messageTime 与 sequence **完全相反**，锁死「谁说了算」。
    #[test]
    fn page_orders_by_sequence_not_message_time() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        // seq 1/2/3 的消息，messageTime 却是倒过来的（模拟时钟偏斜/同毫秒）
        for (id, seq, t) in [("a1", 1, 3_000i64), ("a2", 2, 2_000), ("a3", 3, 1_000)] {
            let d = json!({ "messageId": id, "fromId": "x", "toId": "y", "messageBody": {"text":"t"},
                "messageContentType": 1, "messageTime": t, "sequence": seq });
            upsert(&conn, &record_from_ws("x", CODE_SINGLE, &d).unwrap(), CODE_SINGLE).unwrap();
        }
        // 按 sequence 升序展示；若按 messageTime 排会得到反序 [a3,a2,a1]
        let all = page(&conn, "x", "y", CODE_SINGLE, None, 10, "", "").unwrap();
        let ids: Vec<&str> = all.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids, ["a1", "a2", "a3"], "分页顺序被 messageTime 带偏了");
    }

    /// 取 `page()` 实际执行的 SQL 的查询计划（复刻其成句逻辑，含游标形态）。
    fn page_query_plan(conn: &Connection, chat_type: i64, with_cursor: bool) -> String {
        let cursor = if with_cursor { "AND sequence < ?4" } else { "" };
        let sql = if is_single(chat_type) {
            format!(
                "SELECT messageId FROM single_message
                 WHERE peerId=?1 AND ownerId=?2 {cursor}
                 ORDER BY sequence DESC LIMIT ?3"
            )
        } else {
            format!(
                "SELECT messageId FROM group_message
                 WHERE groupId=?1 AND ownerId=?2 {cursor}
                 ORDER BY sequence DESC LIMIT ?3"
            )
        };
        let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        // EXPLAIN 仍需绑齐占位符；SQLite 的计划与具体取值无关，绑哑值即可
        let mut rows = match with_cursor {
            true => stmt.query(params!["a", "b", 30i64, 1i64]).unwrap(),
            false => stmt.query(params!["a", "b", 30i64]).unwrap(),
        };
        let mut detail: Vec<String> = Vec::new();
        while let Some(r) = rows.next().unwrap() {
            detail.push(r.get::<_, String>(3).unwrap());
        }
        detail.join(" | ")
    }

    /// 分页必须走 `idx_*_session` 索引，而不是全表扫描。
    ///
    /// 索引「建了」不等于「用上了」：游标若写成 `?3 IS NULL OR sequence < ?3` 就不可 sarg，
    /// SQLite 会悄悄放弃把 sequence 用作范围约束——查询照样对，只是慢，且没有任何报错。
    /// 故这里直接断言查询计划。
    #[test]
    fn page_uses_session_index_not_full_scan() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();

        // 群聊：等值(groupId,ownerId) + sequence 范围/排序全部由索引服务，无临时 B 树
        let group_plan = page_query_plan(&conn, 1001, true);
        assert!(
            group_plan.contains("idx_group_message_session"),
            "群聊分页未走会话索引: {group_plan}"
        );
        assert!(
            group_plan.contains("sequence<?"),
            "游标未被用作索引范围约束（写法不可 sarg？）: {group_plan}"
        );
        assert!(
            !group_plan.contains("TEMP B-TREE"),
            "群聊分页仍在临时 B 树排序，索引本应直接出序: {group_plan}"
        );
        // 首页（无游标）同样走索引出序
        let group_first = page_query_plan(&conn, 1001, false);
        assert!(!group_first.contains("SCAN"), "群聊首页退化为全表扫描: {group_first}");

        // 单聊：peerId 收敛了会话身份，消灭了双向 OR，故与群聊同样零排序。
        // 若此处退回 `(fromId=? AND toId=?) OR (...)`，SQLite 会走 MULTI-INDEX OR，
        // 两路有序流它不做归并 → ORDER BY 必然退回临时 B 树，本断言会红。
        let single_plan = page_query_plan(&conn, CODE_SINGLE, true);
        assert!(
            single_plan.contains("idx_single_message_peer_seq"),
            "单聊分页未走 peerId 会话索引: {single_plan}"
        );
        assert!(
            single_plan.contains("sequence<?"),
            "游标未被用作索引范围约束（写法不可 sarg？）: {single_plan}"
        );
        assert!(
            !single_plan.contains("TEMP B-TREE"),
            "单聊分页仍在临时 B 树排序（会话条件退回双向 OR 了？）: {single_plan}"
        );
        let single_first = page_query_plan(&conn, CODE_SINGLE, false);
        assert!(!single_first.contains("SCAN"), "单聊首页退化为全表扫描: {single_first}");
        assert!(
            !single_first.contains("TEMP B-TREE"),
            "单聊首页仍在临时 B 树排序: {single_first}"
        );
    }

    /// 既有库（无 peerId 列）升级：补列 + 回填，双向消息都归到同一会话身份。
    #[test]
    fn migrate_backfills_peer_id_for_legacy_rows() {
        let conn = Connection::open_in_memory().unwrap();
        // 老 schema：没有 peerId
        conn.execute_batch(
            "CREATE TABLE single_message (
                messageId TEXT PRIMARY KEY, fromId TEXT, toId TEXT, ownerId TEXT,
                messageBody TEXT, messageContentType INTEGER, messageTime INTEGER,
                messageType INTEGER, readStatus INTEGER, sequence INTEGER, extra TEXT);",
        )
        .unwrap();
        for (id, from, to) in [("m1", "a", "b"), ("m2", "b", "a")] {
            conn.execute(
                "INSERT INTO single_message (messageId,fromId,toId,ownerId,messageBody,messageContentType,messageTime,messageType,readStatus,sequence,extra)
                 VALUES (?1,?2,?3,'a','{}',0,1,1000,0,1,NULL)",
                params![id, from, to],
            )
            .unwrap();
        }

        migrate_single_peer_id(&conn).unwrap();

        // 两个方向都回填成对端 b —— 否则升级后老消息按 peerId 查不出来（等于丢历史）
        let mut stmt = conn
            .prepare("SELECT messageId FROM single_message WHERE peerId='b' ORDER BY messageId")
            .unwrap();
        let ids: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<String>>>()
            .unwrap();
        assert_eq!(ids, ["m1", "m2"], "老数据 peerId 回填不全，按会话查会漏消息");

        // 幂等：重复迁移不报错、不改坏已有值
        migrate_single_peer_id(&conn).unwrap();
        let n: i64 = conn
            .query_row("SELECT count(*) FROM single_message WHERE peerId='b'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 2);
    }

    /// sequence 游标翻页不跳不漏，且与内存列表同口径。
    #[test]
    fn sequence_cursor_pagination() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        for (id, seq) in [("a1", 1), ("a2", 2), ("a3", 3)] {
            let d = json!({ "messageId": id, "fromId": "x", "toId": "y", "messageBody": {"text":"t"},
                "messageContentType": 1, "messageTime": 1_700_000_000_000i64, "sequence": seq });
            upsert(&conn, &record_from_ws("x", CODE_SINGLE, &d).unwrap(), CODE_SINGLE).unwrap();
        }
        // 首页(游标空) size=2：最新两条 DESC(a3,a2) → 转 ASC [a2,a3]
        let p1 = page(&conn, "x", "y", CODE_SINGLE, None, 2, "", "").unwrap();
        let ids1: Vec<&str> = p1.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids1, ["a2", "a3"]);
        // 上翻：游标=当前最早 a2(seq=2) → 严格早于它的一页 [a1]（不含 a2/a3，不重不漏）
        let older = page(&conn, "x", "y", CODE_SINGLE, Some(2), 2, "", "").unwrap();
        let ids2: Vec<&str> = older.iter().map(|r| r["messageId"].as_str().unwrap()).collect();
        assert_eq!(ids2, ["a1"]);
        // 再上翻：已无更早 → 空（前端据此置 hasMore=false）
        let none = page(&conn, "x", "y", CODE_SINGLE, Some(1), 2, "", "").unwrap();
        assert!(none.is_empty());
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

        let rows = page(&conn, "a", "b", CODE_SINGLE, None, 10, "", "").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["messageId"], "x1");
        assert_eq!(rows[0]["ownerId"], "a"); // owner 由参数补全
        assert_eq!(rows[0]["messageBody"]["text"], "hello"); // canonical：body 解析为对象
        assert_eq!(rows[0]["isOwner"], false); // fromId=b ≠ owner=a
        assert_eq!(rows[0]["sendStatus"], "sent");
        assert_eq!(rows[0]["sequence"], 5);
    }

    /// 游标的语义锁定：**只由历史拉取推进**，实时消息除非与游标相邻否则不推进。
    ///
    /// 这是丢消息的根因所在：netcore 收帧即落库，若拿「本地最大 sequence」当游标，
    /// 初始化期到达的实时消息 seq=7 会把游标顶到 7，随后 `sequence > 7` 的拉取把 1~6 永久跳过。
    #[test]
    fn realtime_message_must_not_advance_cursor_over_a_hole() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();

        // 从未同步过
        assert_eq!(synced_up_to(&conn, "a", "b", CODE_SINGLE).unwrap(), 0);

        // 实时消息 seq=7 抢先落库：与游标(0)不相邻，游标必须原地不动，
        // 否则历史 1~6 会被 `sequence > 7` 整段跳过。
        advance_synced_up_to_if_contiguous(&conn, "a", "b", CODE_SINGLE, 7).unwrap();
        assert_eq!(
            synced_up_to(&conn, "a", "b", CODE_SINGLE).unwrap(),
            0,
            "实时消息越过空洞顶高了游标 —— 更早的历史将被永久跳过"
        );

        // 历史拉取证明 (0,7] 已完整交付后，才推进游标
        advance_synced_up_to(&conn, "a", "b", CODE_SINGLE, 7).unwrap();
        assert_eq!(synced_up_to(&conn, "a", "b", CODE_SINGLE).unwrap(), 7);
    }

    #[test]
    fn realtime_message_advances_cursor_when_contiguous() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();

        // 首条 seq=1 与空游标(0)相邻 → 可推进（否则游标永远停在 0，每次重连都从头重拉）
        advance_synced_up_to_if_contiguous(&conn, "a", "b", CODE_SINGLE, 1).unwrap();
        assert_eq!(synced_up_to(&conn, "a", "b", CODE_SINGLE).unwrap(), 1);

        // 连续到达逐条推进
        advance_synced_up_to_if_contiguous(&conn, "a", "b", CODE_SINGLE, 2).unwrap();
        advance_synced_up_to_if_contiguous(&conn, "a", "b", CODE_SINGLE, 3).unwrap();
        assert_eq!(synced_up_to(&conn, "a", "b", CODE_SINGLE).unwrap(), 3);

        // 跳号（4 缺失）→ 停在 3，交给历史拉取补齐
        advance_synced_up_to_if_contiguous(&conn, "a", "b", CODE_SINGLE, 5).unwrap();
        assert_eq!(synced_up_to(&conn, "a", "b", CODE_SINGLE).unwrap(), 3);
    }

    #[test]
    fn cursor_never_moves_backwards() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();

        advance_synced_up_to(&conn, "a", "b", CODE_SINGLE, 100).unwrap();
        // 迟到的旧页/并发同步不得回拨游标（回拨只会造成重复拉取，但语义必须单调）
        advance_synced_up_to(&conn, "a", "b", CODE_SINGLE, 50).unwrap();
        assert_eq!(synced_up_to(&conn, "a", "b", CODE_SINGLE).unwrap(), 100);
    }

    /// 游标按 (owner, peer, chatType) 分别记账：单聊与同名群、不同会话互不干扰。
    #[test]
    fn cursor_is_per_session() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();

        advance_synced_up_to(&conn, "a", "b", CODE_SINGLE, 10).unwrap();
        assert_eq!(synced_up_to(&conn, "a", "c", CODE_SINGLE).unwrap(), 0);
        assert_eq!(synced_up_to(&conn, "a", "b", 1001).unwrap(), 0); // 群聊码，同名 peer 不串
        assert_eq!(synced_up_to(&conn, "a", "b", CODE_SINGLE).unwrap(), 10);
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
        let rows = page(&conn, "a", "b", CODE_SINGLE, None, 10, "", "").unwrap();
        assert_eq!(rows[0]["messageBody"]["text"], "v2");
    }

    #[test]
    fn snowflake_message_time_rejected() {
        // 误填雪花 id（~1.9e18，超出合法毫秒区间）→ 回退当前时间，而非存成脏值
        let t = message_time_ms(Some(&json!(1_900_000_000_000_000_000i64)));
        assert!(t >= MIN_EPOCH_MS && t <= MAX_EPOCH_MS);
    }

    /// 后端时间字段一律是 epoch 毫秒（`Long`），经 JacksonLongIdConfig 序列化为**数字字符串**。
    ///
    /// 早先后端发 `LocalDateTime` 的无时区 ISO 串（值是 UTC），此处曾有一整套手写 ISO 解析。
    /// 那种格式在串上看不出时区、契约只活在注释里，三端都各自解错过——换成 epoch 后歧义消失。
    #[test]
    fn message_time_accepts_epoch_number_and_numeric_string() {
        // Long 序列化后的常态形态：数字字符串
        assert_eq!(message_time_ms(Some(&json!("1783996144512"))), 1_783_996_144_512);
        // 数字形态同样接受
        assert_eq!(message_time_ms(Some(&json!(1_783_996_144_512i64))), 1_783_996_144_512);
    }

    /// ISO 串不再是合法输入：后端不发了，收到就说明有人在某处把格式改回了带歧义的写法。
    /// 此时回退 now 而不是猜——猜错就是静默的错误时间。
    #[test]
    fn message_time_rejects_iso_string_now_that_backend_sends_epoch() {
        let before = now_ms();
        let got = message_time_ms(Some(&json!("2026-07-14T02:29:04.512")));
        assert!(got >= before, "非法输入应回退当前时间，而不是解析出一个可能错 8 小时的值");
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
        let rows = page(&conn, "me", "friend", CODE_SINGLE, None, 10, "", "").unwrap();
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
            message_id: "f1".into(), from_id: "a".into(), peer: "b".into(), peer_id: "b".into(),
            owner_id: "a".into(),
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

    /// 正文改写后，**旧关键词必须搜不到**。
    ///
    /// FTS 表没有主键，只 INSERT 不 DELETE 会让同一条消息的新旧文本同时可搜——
    /// 表现为搜一个词命中了一条已经不含它的消息，且没有任何报错。
    /// `message_update` → `reindex_message` 依赖本语义，故在此单独钉死。
    #[test]
    fn fts_upsert_replaces_stale_tokens() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_fts(&conn).unwrap();
        let r = MsgRecord {
            message_id: "f1".into(), from_id: "a".into(), peer: "b".into(), peer_id: "b".into(),
            owner_id: "a".into(), body: "{\"text\":\"x\"}".into(), content_type: 1,
            message_time: 1, message_type: 1000, read_status: 0, sequence: 1, extra: None,
        };

        fts_upsert(&conn, CODE_SINGLE, &r, "原始 内容").unwrap();
        assert_eq!(
            fts_match_ids(&conn, "single_message_virtual", "\"原始\"*", 10).unwrap(),
            ["f1"]
        );

        // 同一 messageId 换一份分词重写
        fts_upsert(&conn, CODE_SINGLE, &r, "修改 内容").unwrap();
        assert!(
            fts_match_ids(&conn, "single_message_virtual", "\"原始\"*", 10)
                .unwrap()
                .is_empty(),
            "旧文本仍可搜 —— 索引没被覆盖，搜索会命中一条已不含该词的消息"
        );
        assert_eq!(
            fts_match_ids(&conn, "single_message_virtual", "\"修改\"*", 10).unwrap(),
            ["f1"]
        );
    }

    /// 消息删除/撤回后索引必须一并消失，否则搜索命中的是一条已不存在的幽灵。
    #[test]
    fn fts_delete_removes_from_index() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_fts(&conn).unwrap();
        let r = MsgRecord {
            message_id: "f1".into(), from_id: "a".into(), peer: "b".into(), peer_id: "b".into(),
            owner_id: "a".into(), body: "{\"text\":\"x\"}".into(), content_type: 1,
            message_time: 1, message_type: 1000, read_status: 0, sequence: 1, extra: None,
        };
        fts_upsert(&conn, CODE_SINGLE, &r, "待删 内容").unwrap();
        assert_eq!(
            fts_match_ids(&conn, "single_message_virtual", "\"待删\"*", 10).unwrap().len(),
            1
        );

        fts_delete_by_id(&conn, CODE_SINGLE, "f1").unwrap();
        assert!(
            fts_match_ids(&conn, "single_message_virtual", "\"待删\"*", 10).unwrap().is_empty()
        );
        // 幂等：删不存在的 id 不报错（撤回与删除可能都走一遍）
        fts_delete_by_id(&conn, CODE_SINGLE, "f1").unwrap();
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
        let rows = page(&conn, "me", "grp", 1001, None, 10, "", "").unwrap();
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
        let rows = page(&conn, "me", "friend", CODE_SINGLE, None, 10, "我", "me.png").unwrap();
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
             CREATE TABLE group_members (groupId TEXT, userId TEXT, name TEXT, avatar TEXT,
                 groupNickname TEXT, friendRemark TEXT);
             INSERT INTO group_members (groupId,userId,name,avatar,groupNickname,friendRemark)
                 VALUES ('grp','u9','老王','w.png',NULL,NULL);",
        )
        .unwrap();
        for (id, from) in [("g1", "u9"), ("g2", "unknown")] {
            let d = json!({ "messageId": id, "fromId": from, "groupId": "grp",
                "messageBody": {"text":"hi"}, "messageContentType": 1, "messageTime": 1_700_000_000_000i64, "sequence": 1 });
            upsert(&conn, &record_from_ws("me", 1001, &d).unwrap(), 1001).unwrap();
        }
        let rows = page(&conn, "me", "grp", 1001, None, 10, "我", "me.png").unwrap();
        let by_id = |id: &str| rows.iter().find(|r| r["messageId"] == id).unwrap().clone();
        // 群成员：取成员名/头像
        assert_eq!(by_id("g1")["name"], "老王");
        assert_eq!(by_id("g1")["avatar"], "w.png");
        // 非成员（退群/未同步）：**绝不能**回退成群名/群头像——那会让发送者顶着群名发言
        assert_eq!(by_id("g2")["name"], "用户unknown");
        assert_eq!(by_id("g2")["avatar"], "");
    }

    /// 群聊里查不到成员时，兜底必须是「用户{fromId}」而不是群名/群头像。
    /// 曾经的真实现象：成员表未同步时，群里每个人的气泡都显示成群名 + 群头像。
    #[test]
    fn group_sender_never_falls_back_to_group_identity() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE chats (ownerId TEXT, toId TEXT, name TEXT, avatar TEXT);
             INSERT INTO chats (ownerId,toId,name,avatar) VALUES ('me','grp','java开发测试群','g.png');
             CREATE TABLE group_members (groupId TEXT, userId TEXT, name TEXT, avatar TEXT,
                 groupNickname TEXT, friendRemark TEXT);",
        )
        .unwrap();
        // 成员表整个空（未同步）——最容易触发该 bug 的状态
        let d = json!({ "messageId": "g1", "fromId": "u9", "groupId": "grp",
            "messageBody": {"text":"hi"}, "messageContentType": 1,
            "messageTime": 1_700_000_000_000i64, "sequence": 1 });
        upsert(&conn, &record_from_ws("me", 1001, &d).unwrap(), 1001).unwrap();

        let rows = page(&conn, "me", "grp", 1001, None, 10, "我", "me.png").unwrap();
        assert_eq!(rows[0]["name"], "用户u9");
        assert_ne!(rows[0]["name"], "java开发测试群");
        assert_eq!(rows[0]["avatar"], "");
    }

    /// 单聊相反：会话身份就是对端本人，兜底到它是对的（别把两种会话一刀切）。
    #[test]
    fn single_sender_still_falls_back_to_chat_identity() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE chats (ownerId TEXT, toId TEXT, name TEXT, avatar TEXT);
             INSERT INTO chats (ownerId,toId,name,avatar) VALUES ('me','u9','老王','w.png');",
        )
        .unwrap();
        let d = json!({ "messageId": "s1", "fromId": "u9", "toId": "me",
            "messageBody": {"text":"hi"}, "messageContentType": 1,
            "messageTime": 1_700_000_000_000i64, "sequence": 1 });
        upsert(&conn, &record_from_ws("me", 1000, &d).unwrap(), 1000).unwrap();

        let rows = page(&conn, "me", "u9", 1000, None, 10, "我", "me.png").unwrap();
        assert_eq!(rows[0]["name"], "老王");
        assert_eq!(rows[0]["avatar"], "w.png");
    }

    /// 气泡发送者名必须与前端 resolveMemberName 同口径：
    /// 好友备注 > 群昵称 > 用户昵称，且空串视为未设置（清空后要继续回退，不能显示空白）。
    #[test]
    fn page_sender_name_follows_display_precedence() {
        let cases = [
            // (groupNickname, friendRemark, 期望显示名)
            (None, None, "老王"),                       // 都没有 → 用户昵称
            (Some("群里的老王"), None, "群里的老王"),      // 有群昵称 → 压过用户昵称
            (Some("群里的老王"), Some("王哥"), "王哥"),    // 有好友备注 → 压过群昵称
            (None, Some("王哥"), "王哥"),
            (Some(""), Some(""), "老王"),                // 空串=已清空 → 回退用户昵称
            (Some("群里的老王"), Some(""), "群里的老王"),  // 只清好友备注 → 回退群昵称
        ];
        for (nick, remark, expected) in cases {
            let conn = Connection::open_in_memory().unwrap();
            ensure_tables(&conn).unwrap();
            conn.execute_batch(
                "CREATE TABLE chats (ownerId TEXT, toId TEXT, name TEXT, avatar TEXT);
                 INSERT INTO chats (ownerId,toId,name,avatar) VALUES ('me','grp','技术群','g.png');
                 CREATE TABLE group_members (groupId TEXT, userId TEXT, name TEXT, avatar TEXT,
                     groupNickname TEXT, friendRemark TEXT);",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO group_members (groupId,userId,name,avatar,groupNickname,friendRemark)
                 VALUES ('grp','u9','老王','w.png',?1,?2)",
                params![nick, remark],
            )
            .unwrap();
            let d = json!({ "messageId": "g1", "fromId": "u9", "groupId": "grp",
                "messageBody": {"text":"hi"}, "messageContentType": 1,
                "messageTime": 1_700_000_000_000i64, "sequence": 1 });
            upsert(&conn, &record_from_ws("me", 1001, &d).unwrap(), 1001).unwrap();

            let rows = page(&conn, "me", "grp", 1001, None, 10, "我", "me.png").unwrap();
            assert_eq!(
                rows[0]["name"], expected,
                "groupNickname={nick:?} friendRemark={remark:?}"
            );
        }
    }
}
