import type {
  GroupCommandUpdatePayload,
  GroupCreatePayload,
  GroupInviteApprovePayload,
  GroupInviteMembersPayload,
  GroupMemberMutationPayload,
  GroupQueryPayload,
} from "@/types/business";
import type { GroupSummaryVo } from "@/types/apiVo";
import type { GroupInfo, GroupMember } from "@/types/group";
import { normalizeApiIds, parseApiId } from "@/utils/apiIds";

const GROUP_ID_KEYS = [
  "groupId",
  "userId",
  "targetUserId",
  "requestId",
  "inviterId",
  "verifierId",
] as const;

/** 群相关 POST 体：Long 字段规范化，memberIds 元素同步处理 */
export function normalizeGroupBody<T extends object>(
  data: T,
  extraKeys: readonly string[] = []
): T {
  const payload = normalizeApiIds(data, [...GROUP_ID_KEYS, ...extraKeys]) as Record<
    string,
    unknown
  >;
  const memberIds = payload.memberIds;
  if (Array.isArray(memberIds)) {
    payload.memberIds = memberIds
      .map((id) => parseApiId(id as string | number))
      .filter((id) => id != null);
  }
  return payload as T;
}

/** GroupSummaryVo → 前端 GroupInfo（列表项） */
export function mapGroupSummaryVo(raw: GroupSummaryVo | Record<string, unknown>): GroupInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.groupId == null) return null;
  return {
    groupId: String(r.groupId),
    groupName: r.groupName as string | undefined,
    avatar: r.avatar as string | undefined,
    introduction: r.introduction as string | undefined,
    notification: r.notification as string | undefined,
    ownerId: r.ownerId != null ? String(r.ownerId) : undefined,
    groupType: r.groupType as number | undefined,
    groupStatus: r.groupStatus as number | undefined,
    muteAll: (r.mute ?? r.muteAll) as number | undefined,
    applyJoinType: r.applyJoinType as number | undefined,
    memberCount: r.memberCount as number | undefined,
  };
}

/** GroupDetailVo → 前端 GroupInfo */
export function mapGroupDetailVo(raw: unknown): GroupInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.groupId == null) return null;

  return {
    groupId: String(r.groupId),
    groupName: r.groupName as string | undefined,
    avatar: (r.groupAvatar ?? r.avatar) as string | undefined,
    introduction: r.introduction as string | undefined,
    notification: (r.announcement ?? r.notification) as string | undefined,
    applyJoinType: (r.joinType ?? r.applyJoinType) as number | undefined,
    muteAll: r.muteAll as number | undefined,
    ownerId: r.ownerId != null ? String(r.ownerId) : undefined,
    groupType: r.groupType as number | undefined,
    groupStatus: r.groupStatus as number | undefined,
    memberCount: r.memberCount as number | undefined,
    createTime: r.createTime as number | undefined,
  };
}

/** GroupMembersMapVo.members → userId 索引的成员表 */
export function unwrapGroupMembers(raw: unknown): Record<string, GroupMember> {
  if (!raw || typeof raw !== "object") return {};

  const container = raw as Record<string, unknown>;
  const source = container.members ?? container;

  const out: Record<string, GroupMember> = {};

  const entries = Array.isArray(source)
    ? source.map((value, index) => [String(index), value] as const)
    : typeof source === "object" && source
      ? Object.entries(source as Record<string, unknown>)
      : [];

  for (const [key, value] of entries) {
    if (!value || typeof value !== "object") continue;
    const m = value as Record<string, unknown>;
    const uid = m.userId ?? key;
    const userId = String(uid);
    out[userId] = {
      userId,
      name: String(m.name ?? userId),
      avatar: m.avatar as string | undefined,
      role: m.role as number | undefined,
      groupNickname: m.groupNickname as string | undefined,
      friendRemark: m.friendRemark as string | undefined,
      remark: m.remark as string | undefined,
      mute: m.mute as number | undefined,
      muteEndTime: m.muteEndTime as number | undefined,
      muteDuration: m.muteDuration as number | undefined,
      joinTime: m.joinTime as number | undefined,
    };
  }
  return out;
}

export type {
  GroupQueryPayload,
  GroupCommandUpdatePayload,
  GroupCreatePayload,
  GroupInviteMembersPayload,
  GroupInviteApprovePayload,
  GroupMemberMutationPayload,
};
