//! netcore 后台通知：应用最小化/隐藏时，对「非自己发送」的聊天消息弹系统通知。
//!
//! 与前端协调（避免重复）：原生路径开启时，前端 core.ts 的 `showDesktopNotification` 被 gate 关闭，
//! 后台通知由此处独家发出——覆盖 WebView 休眠（前端 emit 丢失）与前台最小化两种情形，语义一致。
//! 复用 `commands::show_notification`（含 macOS 点击跳转会话）。
//!
//! 判定镜像前端 `appIsMinimizedOrHidden`：`is_minimized() || !is_visible()`。
//! 已知局限（后续增量）：不感知每会话免打扰/DND；发送者名仅取消息自带 senderNickname。

use serde_json::Value as Json;
use tauri::{AppHandle, Manager};

use crate::data::{chat, db::UserDb};

/// 聊天消息码（与前端 MessageType 对齐）。
const CODE_SINGLE: i64 = 1000;
const CODE_GROUP: i64 = 1001;

/// 后台且非自己发送、未免打扰时弹通知。
/// 免打扰逐层判定：全局 `notify_enabled` → 每会话 `chats.isMute`（读数据核同库）。
/// 标题优先取会话名（chats.name），回退消息自带 senderNickname，再回退"新消息"。
pub fn maybe_notify(
    app: &AppHandle,
    payload: &Json,
    own_uid: &str,
    db: Option<&UserDb>,
    notify_enabled: bool,
) {
    if !notify_enabled {
        return; // 全局通知关闭
    }
    let data = &payload["data"];
    let from_id = json_to_string(data.get("fromId"));
    if !from_id.is_empty() && from_id == own_uid {
        return; // 自己发的不弹
    }
    if !is_backgrounded(app) {
        return; // 前台可见：交由前端界面展示
    }

    let code = payload.get("code").and_then(Json::as_i64).unwrap_or(0);
    let target = resolve_target(code, data).unwrap_or_else(|| from_id.clone());
    if target.is_empty() {
        return;
    }

    // 读 chats 表拿会话名 + 每会话免打扰（新会话无行 → 不免打扰、无名）
    let chat = db.and_then(|d| {
        let conn = d.main.lock().ok()?;
        chat::lookup_chat(&conn, own_uid, &target)
    });
    if let Some((_, muted)) = &chat {
        if *muted {
            return; // 该会话已设免打扰
        }
    }

    let title = chat
        .as_ref()
        .map(|(name, _)| name.as_str())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            data.get("senderNickname")
                .and_then(Json::as_str)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("新消息")
        .to_string();
    let body = extract_preview(data).unwrap_or_else(|| "你有一条新消息".to_string());

    crate::commands::show_notification(app.clone(), title, body, Some(target));
}

/// 镜像前端 appIsMinimizedOrHidden。
fn is_backgrounded(app: &AppHandle) -> bool {
    match app.get_webview_window("main") {
        Some(win) => win.is_minimized().unwrap_or(false) || !win.is_visible().unwrap_or(true),
        None => false,
    }
}

/// 点击通知跳转的目标会话：私聊=对方(发送者)，群聊=群 id。
fn resolve_target(code: i64, data: &Json) -> Option<String> {
    let t = match code {
        CODE_SINGLE => json_to_string(data.get("fromId")),
        CODE_GROUP => json_to_string(data.get("groupId")),
        _ => return None,
    };
    if t.is_empty() {
        None
    } else {
        Some(t)
    }
}

/// 从 messageBody（对象或 JSON 字符串）尽力提取文本预览，截断 120 字符。
fn extract_preview(data: &Json) -> Option<String> {
    let body = data.get("messageBody")?;
    let text = match body {
        Json::String(s) => serde_json::from_str::<Json>(s)
            .ok()
            .and_then(|v| v.get("text").and_then(Json::as_str).map(str::to_string))
            .or_else(|| Some(s.clone())),
        Json::Object(_) => body.get("text").and_then(Json::as_str).map(str::to_string),
        _ => None,
    }?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(120).collect())
}

fn json_to_string(v: Option<&Json>) -> String {
    match v {
        Some(Json::String(s)) => s.clone(),
        Some(Json::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}
