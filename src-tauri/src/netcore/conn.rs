//! netcore 连接内核：tokio 原生 WebSocket 连接 + 注册 + 心跳 + 退避重连。
//!
//! 可靠性语义（指数退避 half-jitter、稳定阈值复位、半开检测）沿用旧 JS Worker，
//! 但连接活在 Rust 进程线程上，不随 WebView 最小化/休眠而冻结。
//!
//! 除把解码后的帧通过 `netcore://message` 上抛外，对聊天消息码还会：直落 data 数据核
//! canonical 表（durable）+ 后台弹系统通知。

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value as Json};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

use super::{codec, notify};
use crate::data::{self, DataState};

/// 连接稳定阈值：open 持续超过此时长才复位退避计数（对齐 worker STABLE_AFTER_MS）。
const STABLE_AFTER: Duration = Duration::from_millis(3000);
/// 退避参数（对齐 worker）：base 1s、上限 30s、指数封顶 10。
const BACKOFF_BASE_MS: u64 = 1000;
const BACKOFF_MAX_MS: u64 = 30_000;
const BACKOFF_EXP_CAP: u32 = 10;
/// 半开检测容忍：连续 N 个心跳周期无任何入站帧即主动重连。
const HEARTBEAT_MISS_TOLERANCE: u32 = 2;

/// 前端 `netcore_start` 传入的配置（camelCase 对齐 JS）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartConfig {
    /// 按优先级排序的完整 ws/wss URL（含 ?uid=&token=）
    pub urls: Vec<String>,
    /// "proto" | "json"
    pub protocol: String,
    /// 心跳间隔（毫秒）
    pub interval_ms: u64,
    /// open 后立即发送的注册报文 `{code, token, data, deviceType}`
    pub register: Json,
    /// 周期心跳报文 `{code, token, data}`
    pub heartbeat: Json,
    /// 需落库 + 后台通知的聊天消息码（如 [1000,1001]）；空则纯上抛不落库。
    #[serde(default)]
    pub message_codes: Vec<i32>,
}

/// 单条活动连接的控制句柄。
struct ConnCtl {
    stop_tx: watch::Sender<bool>,
    out_tx: mpsc::UnboundedSender<Json>,
    task: tauri::async_runtime::JoinHandle<()>,
}

/// 由 Tauri `.manage()` 托管的全局状态：至多一条活动连接 + 全局通知开关。
pub struct NetcoreState {
    inner: Mutex<Option<ConnCtl>>,
    /// 全局桌面通知开关（对应前端 setting.notification.popup）；每会话免打扰另读 chats.isMute。
    notify_enabled: AtomicBool,
}

impl Default for NetcoreState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(None),
            notify_enabled: AtomicBool::new(true),
        }
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 轻量抖动源：避免引入 rand 依赖。基于纳秒时钟做 [0, span) 的伪随机。
fn jitter(span: u64) -> u64 {
    if span == 0 {
        return 0;
    }
    static SEED: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos() as u64)
        .unwrap_or(0);
    let x = SEED.fetch_add(nanos | 1, Ordering::Relaxed) ^ nanos;
    x % span
}

/// 按协议模式把逻辑消息编码为 WS 帧。
fn frame(protocol: &str, msg: &Json) -> Message {
    if protocol == "json" {
        Message::Text(serde_json::to_string(msg).unwrap_or_default().into())
    } else {
        Message::Binary(codec::encode_from_json(msg, now_ms()).into())
    }
}

fn emit(app: &AppHandle, event: &str, payload: Json) {
    // 事件发射失败（如无监听窗口）不应影响连接，忽略即可。
    let _ = app.emit(event, payload);
}

fn log(app: &AppHandle, level: &str, msg: impl Into<String>) {
    let _ = app.emit(
        "netcore://log",
        json!({ "level": level, "msg": msg.into() }),
    );
}

// ---- Tauri 命令（作为 app 命令注册，无需插件权限文件）----

/// 启动原生连接。若已有连接则先停止再重启（对齐前端"重连即重启"语义）。
#[tauri::command]
pub async fn netcore_start(
    app: AppHandle,
    state: State<'_, NetcoreState>,
    config: StartConfig,
) -> Result<(), String> {
    stop_inner(&state);

    let (stop_tx, stop_rx) = watch::channel(false);
    let (out_tx, out_rx) = mpsc::unbounded_channel::<Json>();
    let app_task = app.clone();
    let task = tauri::async_runtime::spawn(async move {
        run(app_task, config, stop_rx, out_rx).await;
    });

    *state.inner.lock().unwrap() = Some(ConnCtl {
        stop_tx,
        out_tx,
        task,
    });
    Ok(())
}

/// 停止原生连接。
#[tauri::command]
pub fn netcore_stop(state: State<'_, NetcoreState>) {
    stop_inner(&state);
}

/// 发送一条业务消息（逻辑 `{code, token, data, deviceType}`）。
#[tauri::command]
pub fn netcore_send(state: State<'_, NetcoreState>, payload: Json) -> Result<(), String> {
    let guard = state.inner.lock().unwrap();
    match guard.as_ref() {
        Some(ctl) => ctl.out_tx.send(payload).map_err(|e| e.to_string()),
        None => Err("netcore 未启动".into()),
    }
}

/// 设置全局桌面通知开关（前端 setting.notification.popup 变化时推送）。
#[tauri::command]
pub fn netcore_set_notify_enabled(state: State<'_, NetcoreState>, enabled: bool) {
    state.notify_enabled.store(enabled, Ordering::Relaxed);
}

fn stop_inner(state: &NetcoreState) {
    if let Some(ctl) = state.inner.lock().unwrap().take() {
        let _ = ctl.stop_tx.send(true); // 让任务优雅退出
        ctl.task.abort(); // 兜底：确保任务不残留
    }
}

/// 解析 url 查询参数（uid 为纯数字，无需 urldecode）。
fn parse_query_param(url: &str, key: &str) -> Option<String> {
    let query = url.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(v.to_string());
            }
        }
    }
    None
}

/// 打开当前用户的 inbox 库：`{appData}/users/{uid}/{db_file}`（缺省 im_db.db）。
/// 处理一条入站帧：聊天消息码 → 直落 data 数据核 canonical + 后台通知；随后统一上抛。
fn deliver_inbound(app: &AppHandle, payload: Json, own_uid: &str, message_codes: &[i32]) {
    let code = payload.get("code").and_then(Json::as_i64).unwrap_or(0) as i32;
    if message_codes.contains(&code) {
        let db = match app.state::<DataState>().get(app, own_uid) {
            Ok(db) => Some(db),
            Err(e) => {
                log(app, "warn", format!("打开数据核失败：{e}"));
                None
            }
        };
        if let Some(db) = &db {
            if let Err(e) =
                data::message::persist_incoming(app, db, own_uid, code as i64, &payload["data"])
            {
                log(app, "warn", format!("消息落库失败：{e}"));
            }
        }
        let notify_enabled = app
            .state::<NetcoreState>()
            .notify_enabled
            .load(Ordering::Relaxed);
        notify::maybe_notify(app, &payload, own_uid, db.as_deref(), notify_enabled);
    }
    emit(app, "netcore://message", payload);
}

// ---- dev 自签证书放行（仅 debug 构建）----
//
// netcore 直连 wss://<宿主机>:8443/im 联调时后端是自签证书，默认 rustls 会以
// UnknownIssuer 拒绝握手。debug 构建下换用「接受任意服务端证书」的 rustls 连接器；
// release 构建 tls_connector() 返回 None → 走默认严格校验（系统根证书），
// 且下方危险代码被 cfg 排除、根本不会编译进发布包。

#[cfg(debug_assertions)]
#[derive(Debug)]
struct AcceptAnyServerCert {
    provider: std::sync::Arc<rustls::crypto::CryptoProvider>,
}

#[cfg(debug_assertions)]
impl rustls::client::danger::ServerCertVerifier for AcceptAnyServerCert {
    fn verify_server_cert(
        &self,
        _end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        // dev：不校验证书链（放行自签）。握手签名仍照常验证，见下。
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

#[cfg(debug_assertions)]
fn tls_connector() -> Option<tokio_tungstenite::Connector> {
    use std::sync::Arc;
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .expect("rustls 安全默认协议版本")
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AcceptAnyServerCert { provider }))
        .with_no_client_auth();
    Some(tokio_tungstenite::Connector::Rustls(Arc::new(config)))
}

/// release：不放行任何证书，返回 None 让 tokio-tungstenite 走默认严格校验。
#[cfg(not(debug_assertions))]
fn tls_connector() -> Option<tokio_tungstenite::Connector> {
    None
}

// ---- 连接主循环 ----

async fn run(
    app: AppHandle,
    cfg: StartConfig,
    mut stop_rx: watch::Receiver<bool>,
    mut out_rx: mpsc::UnboundedReceiver<Json>,
) {
    if cfg.urls.is_empty() {
        log(&app, "error", "没有可用的 WebSocket 路由");
        return;
    }
    let own_uid = parse_query_param(&cfg.urls[0], "uid").unwrap_or_default();
    let mut attempt: u32 = 0;
    let mut endpoint_index: usize = 0;

    while !*stop_rx.borrow() {
        let endpoint = &cfg.urls[endpoint_index];
        log(
            &app,
            "info",
            format!("连接中 {} [{}]", endpoint, cfg.protocol),
        );

        match connect_once(&app, &cfg, endpoint, &mut stop_rx, &mut out_rx, &own_uid).await {
            Ok(uptime) if uptime >= STABLE_AFTER => {
                attempt = 0; // 连接曾稳定，快速重连
            }
            Ok(_) => {
                attempt = attempt.saturating_add(1);
                endpoint_index = (endpoint_index + 1) % cfg.urls.len();
            }
            Err(e) => {
                log(&app, "warn", format!("连接错误：{e}"));
                attempt = attempt.saturating_add(1);
                endpoint_index = (endpoint_index + 1) % cfg.urls.len();
            }
        }

        if *stop_rx.borrow() {
            break;
        }

        // 指数退避 + half-jitter（对齐 worker scheduleReconnect）
        let exp = attempt.min(BACKOFF_EXP_CAP);
        let capped = (BACKOFF_BASE_MS.saturating_mul(1u64 << exp)).min(BACKOFF_MAX_MS);
        let delay = capped / 2 + jitter(capped / 2);
        log(
            &app,
            "info",
            format!("{delay}ms 后重连（第 {} 次）", attempt + 1),
        );

        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(delay)) => {}
            _ = stop_rx.changed() => {}
        }
    }

    emit(&app, "netcore://close", json!({ "reason": "stopped" }));
    log(&app, "info", "连接已停止");
}

/// 建立一次连接并驱动收发，直到断开或收到停止信号。返回本次连接的在线时长。
async fn connect_once(
    app: &AppHandle,
    cfg: &StartConfig,
    endpoint: &str,
    stop_rx: &mut watch::Receiver<bool>,
    out_rx: &mut mpsc::UnboundedReceiver<Json>,
    own_uid: &str,
) -> Result<Duration, String> {
    // 携带子协议头（"proto" / "json"），与前端 new WebSocket(url, [protocol]) 一致
    let mut request = endpoint
        .into_client_request()
        .map_err(|e| format!("非法 URL：{e}"))?;
    let proto_header =
        HeaderValue::from_str(&cfg.protocol).map_err(|e| format!("非法子协议：{e}"))?;
    request
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", proto_header);

    // debug 构建放行自签证书（dev 联调 wss://…:8443）；release 走默认严格校验。
    let (ws, _resp) =
        tokio_tungstenite::connect_async_tls_with_config(request, None, false, tls_connector())
            .await
            .map_err(|e| format!("握手失败：{e}"))?;

    let opened = Instant::now();
    emit(app, "netcore://open", json!({}));
    log(app, "info", "已连接");

    let (mut write, mut read) = ws.split();

    // open 后立即注册
    if let Err(e) = write.send(frame(&cfg.protocol, &cfg.register)).await {
        return Err(format!("发送注册失败：{e}"));
    }

    let mut hb = tokio::time::interval(Duration::from_millis(cfg.interval_ms.max(1)));
    hb.tick().await; // 吃掉立即触发的首个 tick
    let mut last_inbound = Instant::now();
    let idle_limit = Duration::from_millis(
        cfg.interval_ms
            .saturating_mul(HEARTBEAT_MISS_TOLERANCE as u64)
            .max(1),
    );

    loop {
        tokio::select! {
            // 心跳周期
            _ = hb.tick() => {
                if last_inbound.elapsed() > idle_limit {
                    log(app, "warn", "疑似半开连接，主动重连");
                    break;
                }
                if write.send(frame(&cfg.protocol, &cfg.heartbeat)).await.is_err() {
                    break;
                }
            }
            // 出站业务消息
            out = out_rx.recv() => {
                match out {
                    Some(msg) => {
                        if write.send(frame(&cfg.protocol, &msg)).await.is_err() { break; }
                    }
                    None => {} // 发送端全部释放，理论不发生（ctl 持有）
                }
            }
            // 入站帧
            incoming = read.next() => {
                match incoming {
                    Some(Ok(msg)) => {
                        last_inbound = Instant::now();
                        match msg {
                            Message::Binary(b) => deliver_inbound(app, codec::decode_binary(&b), own_uid, &cfg.message_codes),
                            Message::Text(t) => deliver_inbound(app, codec::decode_text(t.as_bytes()), own_uid, &cfg.message_codes),
                            Message::Ping(_) | Message::Pong(_) => {} // tungstenite 自动回 pong
                            Message::Close(_) => break,
                            _ => {}
                        }
                    }
                    Some(Err(e)) => { log(app, "warn", format!("读取错误：{e}")); break; }
                    None => break, // 流结束
                }
            }
            // 停止信号
            _ = stop_rx.changed() => {
                let _ = write.close().await;
                break;
            }
        }
    }

    emit(app, "netcore://close", json!({ "reason": "disconnected" }));
    Ok(opened.elapsed())
}
