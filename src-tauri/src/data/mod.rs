//! data —— Rust 本地数据核（迁移目标）。
//!
//! 把前端 JS 的 ORM/mapper 数据层逐域迁到 Rust：Rust 成为本地 SQLite 唯一 owner，
//! 前端 stores 收薄为纯视图（invoke 命令拉数据 + listen 事件刷新）。复用现有库文件与
//! 表结构，零数据迁移。首个垂直切片=消息域（本模块 message），后续 chat/group/friend/search。
//!
//! 隔离契约：整目录自包含，回滚只需删 `src-tauri/src/data/` + lib.rs 的注册。

pub mod chat;
pub mod db;
pub mod friend;
pub mod group;
pub mod message;
pub mod repo;

pub use db::DataState;
