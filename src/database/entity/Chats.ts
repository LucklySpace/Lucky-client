/**
 * 会话列表本地缓存（对齐 im-business ChatSessionVo）。表 chats。
 *
 * 纯类型：本地库读写已全归 Rust 数据核，前端仅以此描述行形状（`invoke` 返回/入参）。
 */
export default interface Chats {
  chatId: string;
  sessionId?: string;
  chatType: number;
  ownerId: string;
  toId: string;
  isMute: number;
  isTop: number;
  sequence?: number;
  /** 已读游标：已读到的最大消息序列（多端已读同步，单调不回退）。未读为真实计数(见 unread)，不由本字段减法派生 */
  readSeq?: number;
  name: string;
  avatar?: string;
  unread: number;
  message?: string;
  messageTime?: number;
  /** 群公告摘要（客户端维护，非 ChatSessionVo 字段） */
  notification?: string;
}
