//! netcore — 原生 WebSocket 连接内核（Rust 唯一 WS 实现，旧 JS Worker 已下线）。
//!
//! WS 连接/心跳/重连跑在 Rust 进程线程，不随 WebView 最小化/休眠冻结，根治"后台被踢线 /
//! 后台收不到消息"。聊天消息码收帧即经 data 数据核直落 canonical，并在后台弹系统通知。
//!
//! 命令以定义处路径 `netcore::conn::netcore_*` 注册（generate_handler! 需定义点的隐藏项）。

pub mod codec;
pub mod conn;
pub mod notify;

pub use conn::NetcoreState;
