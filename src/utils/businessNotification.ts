/**
 * 业务实时通知（code=903 / BUSINESS_NOTIFICATION）的纯路由逻辑。
 *
 * 与服务端 BusinessNotificationEvent 的 eventType 契约对齐——点分命名空间，
 * 客户端据前缀决定刷新哪个本地列表。刻意保持零依赖，可在 node 环境单测。
 */

/** 业务通知需刷新的本地列表 */
export type BusinessNotificationTarget = "newFriends" | "contacts" | "groups" | "conversations" | "devices" | "self";

export interface BusinessNotificationRoute {
  target: BusinessNotificationTarget;
  refreshGroupInfo: boolean;
  refreshGroupMembers: boolean;
  /**
   * 是否还要重拉会话列表。会话标题/头像由服务端会话列表给出（且已按「我的备注 > 公共名」解析），
   * 与群列表是两份数据——改群名/改备注后只刷 groups 的话，聊天标题会一直挂着旧名字。
   */
  refreshChats?: boolean;
}

/**
 * eventType → 需刷新的本地列表：
 * - friend.request.*  → 好友申请列表（newFriends）
 * - 其余 friend.*     → 联系人列表（contacts；relation / blacklist / remark 都体现在联系人列表上）
 * - device.*          → 已登录设备列表（devices，本人某端上/下线，由 im-connect 下发）
 * - conversation.*    → 会话列表（conversations，多端同步）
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
  // 兜底整个 friend.* 而非逐个列举 friend.relation：blacklist.changed / remark.updated 都要刷联系人，
  // 逐个列举漏一个就是「服务端广播了、端上静默丢弃」——这两个此前就是这么漏掉的。
  if (eventType.startsWith("friend.")) {
    // 改好友备注会改单聊会话标题（服务端会话 VO 按「备注 > 昵称」返回），故一并重拉会话
    return {
      target: "contacts",
      refreshGroupInfo: false,
      refreshGroupMembers: false,
      refreshChats: eventType.startsWith("friend.remark"),
    };
  }
  // 兜底整个 device.*（当前只有 device.online.changed）：与 friend.* 同理——逐个列举
  // 漏一个就是「服务端广播了、端上静默丢弃」。设备变更只关乎本人多端，不涉及群/联系人。
  if (eventType.startsWith("device.")) {
    return { target: "devices", refreshGroupInfo: false, refreshGroupMembers: false };
  }
  if (eventType.startsWith("conversation.")) {
    // 多端同步：本人其他端改了会话（置顶/免打扰/新建/清空）
    return { target: "conversations", refreshGroupInfo: false, refreshGroupMembers: false };
  }
  // 兜底整个 user.*（当前只有 user.profile.updated）：本人某端改了昵称/头像，只同步本人多端。
  if (eventType.startsWith("user.")) {
    return { target: "self", refreshGroupInfo: false, refreshGroupMembers: false };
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
    // 改群资料（群名/头像）与改我的群备注都会改会话标题——群列表和会话列表是两份数据，必须都刷
    refreshChats: ["group.info.", "group.remark.", "group.dismissed"].some((prefix) =>
      eventType.startsWith(prefix)
    ),
  };
}
