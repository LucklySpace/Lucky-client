import type Chats from "@/database/entity/Chats";
import type Friends from "@/database/entity/Friends";
import type GroupMembers from "@/database/entity/GroupMembers";
import type Groups from "@/database/entity/Groups";
import type { ChatSessionResponse } from "@/types/chat";
import type {
  FriendProfileVo,
  GroupSummaryVo,
} from "@/types/apiVo";
import type { GroupMember } from "@/types/group";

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
    remark: optStr(r.remark),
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
  const name = optStr(r.name ?? r.nickName ?? r.nickname) ?? uid;

  return {
    id: `${gid}:${uid}`,
    groupId: gid,
    userId: uid,
    name,
    avatar: optStr(r.avatar ?? r.faceUrl),
    role: r.role != null ? num(r.role) : undefined,
    groupNickname: optStr(r.groupNickname),
    remark: optStr(r.remark),
    friendRemark: optStr(r.friendRemark),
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
      groupNickname: row.groupNickname,
      remark: row.remark,
      friendRemark: row.friendRemark,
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
