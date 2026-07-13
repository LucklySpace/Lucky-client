import type Chats from "@/database/entity/Chats";
import type Friends from "@/database/entity/Friends";
import type GroupMembers from "@/database/entity/GroupMembers";
import type GroupMessage from "@/database/entity/GroupMessage";
import type Groups from "@/database/entity/Groups";
import type SingleMessage from "@/database/entity/SingleMessage";
import type { ChatSessionResponse } from "@/types/chat";
import type {
  FriendProfileVo,
  GroupSummaryVo,
  MessageRecordVo,
} from "@/types/apiVo";
import type { GroupMember } from "@/types/group";
import { parseMessageBody, serializeMessageBody, type ChatMessage } from "@/models/chatMessage";

const str = (v: unknown): string => (v == null || v === "" ? "" : String(v));
const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const optStr = (v: unknown): string | undefined =>
  v == null || v === "" ? undefined : String(v);

// 合理毫秒时间戳区间：2000-01-01 ~ 2100-01-01。
// 用于剔除误填入 messageTime 的雪花 ID（量级 ~1e18，远超 JS Date 有效范围 ±8.64e15，
// new Date() 会得到 Invalid Date，展示层回退成「未知」）等脏值。
const MIN_EPOCH_MS = 946684800000;
const MAX_EPOCH_MS = 4102444800000;

/** 解析为「合法毫秒时间戳」或 undefined（拒绝雪花 ID / 超范围 / 非法） */
export function toEpochMillisOrUndefined(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= MIN_EPOCH_MS && raw <= MAX_EPOCH_MS) {
    return raw;
  }
  if (typeof raw === "string" && raw) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= MIN_EPOCH_MS && n <= MAX_EPOCH_MS) return n;
    const t = Date.parse(raw);
    if (Number.isFinite(t) && t >= MIN_EPOCH_MS && t <= MAX_EPOCH_MS) return t;
  }
  return undefined;
}

/** API LocalDateTime / 毫秒时间戳 → 本地 INTEGER 毫秒；非法/脏值回退当前时间 */
export function toMessageTimeMillis(raw: unknown): number {
  return toEpochMillisOrUndefined(raw) ?? Date.now();
}

/** FriendProfileVo → friends */
export function toFriendEntity(
  ownerId: string | number,
  raw: FriendProfileVo | Record<string, unknown>
): Partial<Friends> {
  const r = raw as Record<string, unknown>;
  const friendId = r.friendId ?? r.userId;
  if (friendId == null) return {};

  return {
    userId: str(ownerId),
    friendId: str(friendId),
    name: str(r.name),
    alias: optStr(r.alias),
    avatar: optStr(r.avatar),
    gender: r.gender != null ? num(r.gender) : undefined,
    location: optStr(r.location),
    black: num(r.black, 0),
    flag: r.flag != null ? num(r.flag) : undefined,
    birthday: optStr(r.birthday),
    selfSignature: optStr(r.selfSignature),
    sequence: num(r.sequence, 0),
  };
}

export function toFriendEntities(
  ownerId: string | number,
  list: Array<FriendProfileVo | Record<string, unknown>>
): Partial<Friends>[] {
  return list.map(item => toFriendEntity(ownerId, item)).filter(r => r.friendId);
}

/** GroupSummaryVo → groups */
export function toGroupEntity(
  raw: GroupSummaryVo | Record<string, unknown>
): Partial<Groups> {
  const r = raw as Record<string, unknown>;
  if (r.groupId == null) return {};

  const mute = r.mute ?? r.muteAll;

  return {
    groupId: str(r.groupId),
    groupName: str(r.groupName),
    ownerId: optStr(r.ownerId),
    avatar: optStr(r.avatar ?? r.groupAvatar),
    introduction: optStr(r.introduction),
    notification: optStr(r.notification),
    groupType: r.groupType != null ? num(r.groupType) : undefined,
    status: r.status != null ? num(r.status) : undefined,
    muteAll: mute != null ? num(mute) : undefined,
    applyJoinType: r.applyJoinType != null ? num(r.applyJoinType) : undefined,
    memberCount: r.memberCount != null ? num(r.memberCount) : undefined,
  };
}

export function toGroupEntities(
  list: Array<GroupSummaryVo | Record<string, unknown>>
): Partial<Groups>[] {
  return list.map(toGroupEntity).filter(r => r.groupId);
}

/** GroupMembersMapVo / GroupMemberVo → group_members */
export function toGroupMemberEntity(
  groupId: string | number,
  raw: GroupMember | Record<string, unknown>,
  now = Date.now()
): Partial<GroupMembers> {
  const r = raw as Record<string, unknown>;
  const userId = r.userId ?? r.memberId ?? r.id;
  if (userId == null || groupId == null || groupId === "") return {};
  const gid = str(groupId);
  const uid = str(userId);
  const name = optStr(r.name ?? r.nickName ?? r.nickname ?? r.alias) ?? uid;

  return {
    id: `${gid}:${uid}`,
    groupId: gid,
    userId: uid,
    name,
    avatar: optStr(r.avatar ?? r.faceUrl),
    role: r.role != null ? num(r.role) : undefined,
    alias: optStr(r.alias),
    remark: optStr(r.remark),
    mute: r.mute != null ? num(r.mute) : undefined,
    muteEndTime: r.muteEndTime != null ? num(r.muteEndTime) : undefined,
    muteDuration: r.muteDuration != null ? num(r.muteDuration) : undefined,
    joinTime: r.joinTime != null ? num(r.joinTime) : undefined,
    updatedAt: now,
  };
}

export function toGroupMemberEntities(
  groupId: string | number,
  list: Array<GroupMember | Record<string, unknown>>,
  now = Date.now()
): Partial<GroupMembers>[] {
  return list.map(item => toGroupMemberEntity(groupId, item, now)).filter(r => r.id);
}

export function toGroupMemberMap(
  rows: Array<Pick<GroupMembers, "userId" | "name"> & Partial<GroupMembers>>
): Record<string, GroupMember> {
  const out: Record<string, GroupMember> = {};
  for (const row of rows || []) {
    if (!row?.userId) continue;
    const userId = str(row.userId);
    out[userId] = {
      userId,
      name: row.name || userId,
      avatar: row.avatar,
      role: row.role,
      alias: row.alias,
      remark: row.remark,
      mute: row.mute,
      muteEndTime: row.muteEndTime,
      muteDuration: row.muteDuration,
      joinTime: row.joinTime,
    };
  }
  return out;
}

/** ChatSessionVo → chats */
export function toChatEntity(
  raw: ChatSessionResponse | Record<string, unknown>,
  messagePreview?: string
): Partial<Chats> {
  const r = raw as Record<string, unknown>;
  if (r.chatId == null) return {};

  let message = messagePreview;
  if (message === undefined && typeof r.message === "string") {
    message = r.message;
  }

  return {
    chatId: str(r.chatId),
    sessionId: optStr(r.sessionId),
    chatType: num(r.chatType),
    ownerId: str(r.ownerId ?? ""),
    toId: str(r.toId ?? ""),
    isMute: num(r.isMute, 0),
    isTop: num(r.isTop, 0),
    sequence: r.sequence != null ? num(r.sequence) : undefined,
    name: str(r.name),
    avatar: optStr(r.avatar),
    unread: num(r.unread, 0),
    message,
    messageTime: toEpochMillisOrUndefined(r.messageTime),
    notification: optStr(r.notification),
  };
}

export function toChatEntities(
  list: Array<ChatSessionResponse | Record<string, unknown>>,
  formatPreview?: (item: Record<string, unknown>) => string | undefined
): Partial<Chats>[] {
  return list
    .map(item => toChatEntity(item, formatPreview?.(item as Record<string, unknown>)))
    .filter(r => r.chatId);
}

export type MessagePersistContext = {
  ownerId: string | number;
  /** 会话类型：MessageType.SINGLE_MESSAGE / GROUP_MESSAGE */
  messageTypeCode: number;
  toId?: string | number;
  groupId?: string | number;
};

// ==================== 历史 HTTP（MessageRecordVo）→ DB 实体 ====================
// 历史接口消息体字段为 message；单/群方向的对端由 ctx 提供（历史按会话查询）。

/** MessageRecordVo → single_message */
export function singleEntityFromHistory(vo: MessageRecordVo, ctx: MessagePersistContext): Partial<SingleMessage> {
  if (vo.messageId == null) return {};
  // 历史接口只回 fromId、不回 toId（会话式存储对端隐含）。私聊消息是双向的，对端须按方向推导：
  // 自己发的 → toId=对端(ctx.toId)；对方发的 → toId=自己(ctx.ownerId)。若恒写成 ctx.toId，
  // 对方发来的历史会存成 (from=对端, to=对端)，被 findMessage/getMaxSequence 的双向匹配全部漏掉 → 读不出来。
  const fromId = str(vo.fromId);
  const ownerId = str(ctx.ownerId);
  const toId = fromId === ownerId ? str(ctx.toId) : ownerId;
  return {
    messageId: str(vo.messageId),
    fromId,
    toId,
    ownerId,
    messageBody: serializeMessageBody(parseMessageBody(vo.message)),
    messageContentType: num(vo.messageContentType),
    messageTime: toMessageTimeMillis(vo.messageTime),
    messageType: num(ctx.messageTypeCode),
    readStatus: 0,
    sequence: num(vo.sequence, 0),
    extra: vo.extra != null ? serializeMessageBody(parseMessageBody(vo.extra)) : undefined,
  };
}

/** MessageRecordVo → group_message */
export function groupEntityFromHistory(vo: MessageRecordVo, ctx: MessagePersistContext): Partial<GroupMessage> {
  if (vo.messageId == null) return {};
  return {
    messageId: str(vo.messageId),
    fromId: str(vo.fromId),
    groupId: str(ctx.groupId),
    ownerId: str(ctx.ownerId),
    messageBody: serializeMessageBody(parseMessageBody(vo.message)),
    messageContentType: num(vo.messageContentType),
    messageTime: toMessageTimeMillis(vo.messageTime),
    messageType: num(ctx.messageTypeCode),
    readStatus: 0,
    sequence: num(vo.sequence, 0),
    extra: vo.extra != null ? serializeMessageBody(parseMessageBody(vo.extra)) : undefined,
  };
}

export function singleEntitiesFromHistory(list: MessageRecordVo[], ctx: MessagePersistContext): Partial<SingleMessage>[] {
  return list.map(vo => singleEntityFromHistory(vo, ctx)).filter(r => r.messageId);
}

export function groupEntitiesFromHistory(list: MessageRecordVo[], ctx: MessagePersistContext): Partial<GroupMessage>[] {
  return list.map(vo => groupEntityFromHistory(vo, ctx)).filter(r => r.messageId);
}

// ==================== 规范模型（ChatMessage）→ DB 实体 ====================
// 实时消息经 normalizeMessage 归一为 ChatMessage 后落库；messageBody 已是对象，序列化一次。

/** ChatMessage → single_message */
export function singleEntityFromCanonical(msg: ChatMessage): Partial<SingleMessage> {
  return {
    messageId: str(msg.messageId),
    fromId: str(msg.fromId),
    toId: str(msg.toId),
    ownerId: str(msg.ownerId),
    messageBody: serializeMessageBody(msg.messageBody),
    messageContentType: num(msg.messageContentType),
    messageTime: toMessageTimeMillis(msg.messageTime),
    messageType: num(msg.messageType),
    readStatus: num(msg.readStatus, 0),
    sequence: num(msg.sequence, 0),
    extra: msg.extra != null ? serializeMessageBody(msg.extra) : undefined,
  };
}

/** ChatMessage → group_message */
export function groupEntityFromCanonical(msg: ChatMessage): Partial<GroupMessage> {
  return {
    messageId: str(msg.messageId),
    fromId: str(msg.fromId),
    groupId: str(msg.groupId),
    ownerId: str(msg.ownerId),
    messageBody: serializeMessageBody(msg.messageBody),
    messageContentType: num(msg.messageContentType),
    messageTime: toMessageTimeMillis(msg.messageTime),
    messageType: num(msg.messageType),
    readStatus: num(msg.readStatus, 0),
    sequence: num(msg.sequence, 0),
    extra: msg.extra != null ? serializeMessageBody(msg.extra) : undefined,
  };
}

/** FTS 索引用：从已落库的 messageBody JSON 提取纯文本 */
export function messageBodyTextForFts(messageBody: string | undefined): string | undefined {
  if (!messageBody) return undefined;
  try {
    const parsed = JSON.parse(messageBody) as { text?: string };
    return typeof parsed?.text === "string" ? parsed.text : undefined;
  } catch {
    return undefined;
  }
}
