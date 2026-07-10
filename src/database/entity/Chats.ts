import { Column, Entity, FTS5, Index, PrimaryKey } from "../orm/annotation/Decorators";
import BaseEntity from "../orm/BaseEntity";

/**
 * 会话列表本地缓存（对齐 im-business ChatSessionVo）
 *
 * @table chats
 */
@FTS5({
  virtual_name: "chats_virtual",
  fields: ["chatId", "name"],
  match_field: "name",
})
// findLastChat 按 sequence 倒序取首条
@Index(["sequence"])
@Entity("chats")
export default class Chats extends BaseEntity {
  @PrimaryKey(false)
  @Column("chatId", "TEXT")
  chatId!: string;

  @Column("sessionId", "TEXT", true)
  sessionId?: string;

  @Column("chatType", "INTEGER")
  chatType!: number;

  @Column("ownerId", "TEXT")
  ownerId!: string;

  @Column("toId", "TEXT")
  toId!: string;

  @Column("isMute", "INTEGER")
  isMute!: number;

  @Column("isTop", "INTEGER")
  isTop!: number;

  @Column("sequence", "INTEGER", true)
  sequence?: number;

  /** 已读游标：已读到的最大消息序列（多端已读同步，单调不回退）。未读为真实计数(见 unread)，不由本字段减法派生 */
  @Column("readSeq", "INTEGER", true)
  readSeq?: number;

  @Column("name", "TEXT")
  name!: string;

  @Column("avatar", "TEXT", true)
  avatar?: string;

  @Column("unread", "INTEGER")
  unread!: number;

  @Column("message", "TEXT", true)
  message?: string;

  @Column("messageTime", "INTEGER", true)
  messageTime?: number;

  /** 群公告摘要（客户端维护，非 ChatSessionVo 字段） */
  @Column("notification", "TEXT", true)
  notification?: string;
}
