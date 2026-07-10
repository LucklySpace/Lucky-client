/**
 * 业务实时通知（code=903 / BUSINESS_NOTIFICATION）的纯路由逻辑。
 *
 * 与服务端 BusinessNotificationEvent 的 eventType 契约对齐——点分命名空间，
 * 客户端据前缀决定刷新哪个本地列表。刻意保持零依赖，可在 node 环境单测。
 */

/** 业务通知需刷新的本地列表 */
export type BusinessNotificationTarget = "newFriends" | "contacts" | "groups";

export interface BusinessNotificationRoute {
  target: BusinessNotificationTarget;
  refreshGroupInfo: boolean;
  refreshGroupMembers: boolean;
}

/**
 * eventType → 需刷新的本地列表：
 * - friend.request.*  → 好友申请列表（newFriends）
 * - friend.relation.* → 联系人列表（contacts）
 * - group.*           → 群列表（groups）
 * 无法识别时返回 null（调用方应记录 debug 并跳过）。
 */
export function resolveBusinessNotificationTarget(
  eventType: string | undefined | null
): BusinessNotificationTarget | null {
  return resolveBusinessNotificationRoute(eventType)?.target ?? null;
}

export function resolveBusinessNotificationRoute(
  eventType: string | undefined | null
): BusinessNotificationRoute | null {
  if (!eventType) return null;
  if (eventType.startsWith("friend.request")) {
    return { target: "newFriends", refreshGroupInfo: false, refreshGroupMembers: false };
  }
  if (eventType.startsWith("friend.relation")) {
    return { target: "contacts", refreshGroupInfo: false, refreshGroupMembers: false };
  }
  if (!eventType.startsWith("group.")) return null;

  const refreshGroupMembers = [
    "group.member.",
    "group.owner.",
    "group.join.",
  ].some((prefix) => eventType.startsWith(prefix));
  const refreshGroupInfo = [
    "group.info.",
    "group.setting.",
    "group.announcement.",
    "group.member.",
    "group.owner.",
    "group.dismissed",
  ].some((prefix) => eventType.startsWith(prefix));

  return {
    target: "groups",
    refreshGroupInfo,
    refreshGroupMembers,
  };
}
