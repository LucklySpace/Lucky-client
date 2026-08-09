import type { ReplyMessageInfo } from "@/models";
import { MessageContentType, MessageType } from "@/constants";
import { resolveMemberName } from "@/utils/displayName";

/**
 * 合并转发中单条消息的快照记录（发送时冻结原消息的展示所需字段）。
 */
export interface ForwardRecord {
  /** 原发送者 id */
  fromId?: string;
  /** 原发送者展示名 */
  name?: string;
  /** 原消息内容类型 */
  messageContentType: number;
  /** 原消息体（已剔除回复/@/撤回等上下文元数据的可转发内容） */
  messageBody: CanonicalMessageBody;
  /** 原消息时间 */
  messageTime?: number;
}

/**
 * 规范消息体（canonical message body）。
 *
 * 客户端内存中消息体统一为对象形态；不同内容类型用到的字段各异，这里用一个显式接口
 * 覆盖全部业务字段，避免各处 `any`。DB 存储时经 {@link serializeMessageBody} 序列化为 JSON 字符串。
 */
export interface CanonicalMessageBody {
  /** 文本内容 */
  text?: string;
  /** 文件/图片/音视频的访问地址 */
  path?: string;
  /** 图片缩略图地址 */
  thumbnailPath?: string;
  /** 文件名 */
  name?: string;
  /** 字节大小 */
  size?: number;
  /** 音视频时长（秒） */
  duration?: number;
  /** 语音消息是否已被当前用户听过 */
  isRead?: boolean;
  /** 文件后缀 */
  suffix?: string;
  /** 表情包 id */
  id?: string;
  /** 引用（回复）消息 */
  replyMessage?: ReplyMessageInfo;
  /** 被 @ 的用户 id 列表 */
  mentionedUserIds?: string[];
  /** 是否 @ 所有人 */
  mentionAll?: boolean;
  /** 复合消息的分段 */
  parts?: unknown[];
  /** 撤回：操作者 id */
  operatorId?: string;
  /** 撤回：撤回时间（毫秒） */
  recallTime?: number;
  /** 撤回：原因 */
  reason?: string;
  /** 撤回：展示用操作者名 */
  name_recall?: string;
  /** 撤回：本人撤回时保留的原文,供「重新编辑」回填输入框(仅发送方本地保留) */
  reeditText?: string;
  /** 合并转发:聊天记录卡片标题(如「群聊的聊天记录」) */
  title?: string;
  /** 合并转发:被合并的消息记录快照列表 */
  records?: ForwardRecord[];
  /** 其它内容类型的透传字段 */
  [extra: string]: unknown;
}

/**
 * 发送态。仅本端乐观插入的占位条目会经历 sending / failed；
 * 收到的下行消息与读库的历史消息一律 sent（DB 无此列，不参与持久化）。
 */
export type MessageSendStatus = "sending" | "sent" | "failed";

/**
 * 规范消息模型（canonical chat message）。
 *
 * `state.messageList` 的元素类型，贯穿「接收/读库 → 展示 → 落库」。`messageBody` 始终为对象。
 * 由 {@link normalizeMessage} 从「实时 IMessage」或「本地 DB 行」统一产出。
 */
export interface ChatMessage {
  messageId: string;
  fromId: string;
  toId?: string;
  groupId?: string;
  ownerId: string;
  messageContentType: number;
  messageBody: CanonicalMessageBody;
  messageTime: number;
  sequence: number;
  readStatus: number;
  messageType: number;
  messageTempId?: string;
  /** 发送态；下行/历史消息恒为 sent，见 {@link MessageSendStatus} */
  sendStatus: MessageSendStatus;
  /** 发送失败原因（业务 SEND_FAILED 回推的 reason，如「消息包含违禁内容」）；仅失败态占位持有。 */
  failReason?: string;
  extra?: Record<string, unknown>;
  // ---- 派生的展示字段 ----
  /** 是否本人发送 */
  isOwner: boolean;
  /** 发送者展示名 */
  name: string;
  /** 发送者头像 */
  avatar: string;
  /** 是否 @ 所有人 */
  mentionAll: boolean;
  /** 被 @ 的用户 id 列表 */
  mentionedUserIds: string[];
}

/** 规范化所需的上下文（纯数据，便于单测） */
export interface NormalizeContext {
  ownerId: string | number;
  /** 本人资料（用于本人消息的名字/头像） */
  self: { name?: string; avatar?: string };
  /**
   * 群成员查询（用于他人消息的名字/头像），私聊可不传。
   *
   * 返回三档原始名字、**不要在这里预先取舍**——由 {@link deriveSenderIdentity} 统一按
   * `friendRemark > groupNickname > name` 解析，才能与 Rust 读路径
   * （`load_member_identities` 的 COALESCE）保持同口径。
   */
  getMember?: (
    fromId: string
  ) => { name?: string; avatar?: string; groupNickname?: string; friendRemark?: string } | undefined;
}

/** 会话侧最小上下文：用于补全对端名字/头像 */
export interface NormalizeChat {
  name?: string;
  avatar?: string;
  toId?: string | number;
  chatType?: number;
}

/**
 * 消息体解析：DB 行是 JSON 字符串，实时消息已是对象；统一解析为规范对象。
 * - 数组 → `{ parts }`
 * - 非法 JSON 字符串 → `{ text: 原串 }`
 */
export function parseMessageBody(raw: unknown): CanonicalMessageBody {
  if (raw == null) return {};
  if (typeof raw === "object") {
    return Array.isArray(raw) ? { parts: raw } : (raw as CanonicalMessageBody);
  }
  if (typeof raw !== "string") return { text: String(raw) };
  try {
    const parsed = JSON.parse(raw.trim());
    if (parsed && typeof parsed === "object") {
      return Array.isArray(parsed) ? { parts: parsed } : (parsed as CanonicalMessageBody);
    }
    return { text: String(parsed) };
  } catch {
    return { text: raw };
  }
}

/** 消息体序列化：规范对象 → DB JSON 字符串（唯一序列化出口） */
export function serializeMessageBody(body: CanonicalMessageBody | undefined | null): string {
  return JSON.stringify(body ?? {});
}

/**
 * 派生发送者展示身份（name / avatar）。**仅实时下行/乐观占位路径用**：实时消息带 denorm
 * senderNickname/senderAvatar（兼容退群/注销）、且不经 Rust `page`，故仍在前端派生。
 * 本人取 self 回退会话；他人按统一显示口径解析：
 * **好友备注（我给他起的）> 群昵称（他在本群起的）> 用户昵称（denorm 优先于成员表）**。
 *
 * <b>兜底必须区分会话类型</b>：单聊的 `chat.name/avatar` 就是对端本人，回退到它是对的；
 * 群聊的 `chat.name/avatar` 是<i>群名与群头像</i>，回退过去会让每个查不到的发送者
 * 都顶着群名、群头像发言（曾经的真实现象）。故群聊兜底为「用户{fromId}」+ 空头像，
 * 与移动端 `GroupMember.resolveSenderDisplay` 一致。
 *
 * DB 读路径由 Rust `page` 的 `fill_identity` 填充 name/avatar，不走此函数——
 * 那边的 `load_member_identities` 用 COALESCE 实现**同一套优先级**、`fill_identity` 实现同一套兜底，
 * 两边改动必须同步，否则同一个人在「实时到达」与「翻历史」时会显示成两个名字。
 */
export function deriveSenderIdentity(
  raw: Record<string, unknown>,
  chat: NormalizeChat | null | undefined,
  ctx: NormalizeContext,
  isOwner: boolean
): { name: string; avatar: string } {
  const fromId = String(raw.fromId ?? "");
  const senderNickname = raw.senderNickname != null ? String(raw.senderNickname) : "";
  const senderAvatar = raw.senderAvatar != null ? String(raw.senderAvatar) : "";
  const member = !isOwner && fromId ? ctx.getMember?.(fromId) : undefined;
  // 群聊的 chat 身份是「群」不是「人」，不能拿来兜底发送者
  const isGroup = chat?.chatType === MessageType.GROUP_MESSAGE.code;
  const peerNameFallback = isGroup ? (fromId ? `用户${fromId}` : "") : chat?.name || "";
  const peerAvatarFallback = isGroup ? "" : chat?.avatar || "";
  const name = isOwner
    ? ctx.self.name ?? chat?.name ?? ""
    : resolveMemberName(
        {
          friendRemark: member?.friendRemark,
          groupNickname: member?.groupNickname,
          // denorm 的 senderNickname 与成员表的 name 是同一档（都是「他的用户昵称」），
          // denorm 优先——退群/注销后成员表查不到，它是唯一还认得出人的来源
          name: senderNickname || member?.name,
        },
        peerNameFallback
      );
  const avatar = isOwner
    ? ctx.self.avatar ?? chat?.avatar ?? ""
    : senderAvatar || member?.avatar || peerAvatarFallback;
  return { name, avatar };
}

/**
 * 本地 DB 行 → {@link ChatMessage}（纯直取）。
 *
 * Rust 数据核（`message_page`）已产出**完全渲染就绪**的 canonical：`messageBody`/`extra` 为对象、
 * `isOwner`/`mentionAll`/`mentionedUserIds`/`sendStatus` 已派生、`name`/`avatar` 展示身份已填充。
 * 前端零派生，仅归一 `extra` 的 null→undefined。是「Rust 为消息形状唯一真理源」的读侧落点。
 */
export function hydrateStoredMessage(row: Record<string, unknown>): ChatMessage {
  const msg = row as unknown as ChatMessage;
  return { ...msg, extra: (row.extra as Record<string, unknown> | null) ?? undefined };
}

/**
 * 统一规范化：把「实时 IMessage」归一为 {@link ChatMessage}（实时下行/本端乐观占位路径）。
 * DB 读路径走 {@link hydrateStoredMessage}（Rust 已 canonical，无需再解析）。
 */
export function normalizeMessage(
  raw: Record<string, unknown>,
  chat: NormalizeChat | null | undefined,
  ctx: NormalizeContext
): ChatMessage {
  const body = parseMessageBody(raw.messageBody);
  const fromId = String(raw.fromId ?? "");
  const isOwner = String(ctx.ownerId) === fromId;

  const { name, avatar } = deriveSenderIdentity(raw, chat, ctx, isOwner);

  const mentionAll = Boolean(body.mentionAll);
  const mentionedUserIds = Array.isArray(body.mentionedUserIds)
    ? body.mentionedUserIds.map(v => String(v)).filter(Boolean)
    : [];

  const messageContentType = Number(raw.messageContentType);
  const messageType = raw.messageType != null ? Number(raw.messageType) : MessageType.SINGLE_MESSAGE.code;

  return {
    messageId: String(raw.messageId ?? ""),
    fromId,
    toId: raw.toId != null ? String(raw.toId) : undefined,
    groupId: raw.groupId != null ? String(raw.groupId) : undefined,
    ownerId: String(ctx.ownerId),
    messageContentType,
    messageBody: body,
    messageTime: Number(raw.messageTime) || Date.now(),
    sequence: Number(raw.sequence) || 0,
    readStatus: raw.readStatus != null ? Number(raw.readStatus) : 0,
    messageType,
    messageTempId: raw.messageTempId != null ? String(raw.messageTempId) : undefined,
    // 只有本端构造的乐观占位会显式带 sending/failed；其余来源（下行回包、DB 行）均无此字段
    sendStatus: raw.sendStatus === "sending" || raw.sendStatus === "failed" ? raw.sendStatus : "sent",
    extra: (raw.extra as Record<string, unknown> | undefined) ?? undefined,
    isOwner,
    name,
    avatar,
    mentionAll,
    mentionedUserIds
  };
}

/** 是否撤回消息（统一以内容类型判定，替代历史的 `_recalled` 魔法字段） */
export function isRecalledMessage(message: { messageContentType?: number }): boolean {
  return Number(message?.messageContentType) === MessageContentType.RECALL_MESSAGE.code;
}
