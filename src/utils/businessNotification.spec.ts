import { describe, expect, it } from "vitest";
import {
  resolveBusinessNotificationRoute,
  resolveBusinessNotificationTarget,
} from "./businessNotification";

describe("resolveBusinessNotificationTarget", () => {
  // 服务端 RelationshipServiceImpl / GroupServiceImpl 约定的 eventType 路由，逐一锁定目标，
  // 防止两侧命名空间漂移导致实时同步失效。注：群成员/详情的状态突变（member.left/updated、
  // owner.transferred、setting/announcement.updated）现改由可靠的 1005 GROUP_OPERATION 就地下发，
  // 业务通知轨不再广播；此处保留其路由为容错兜底（词汇仍双侧对齐）。
  it.each([
    ["friend.request.created", "newFriends"],
    ["friend.request.handled", "newFriends"],
    ["friend.relation.created", "contacts"],
    ["friend.relation.removed", "contacts"],
    // 这两个曾被静默丢弃：路由此前只认 friend.relation，服务端广播了、端上却当未识别跳过
    ["friend.blacklist.changed", "contacts"],
    ["friend.remark.updated", "contacts"],
    // 群备注私有、只同步本人多端，体现在群列表展示名上
    ["group.remark.updated", "groups"],
    ["conversation.setting.updated", "conversations"],
    ["conversation.created", "conversations"],
    ["conversation.cleared", "conversations"],
    ["group.created", "groups"],
    ["group.invite.created", "groups"],
    ["group.invite.handled", "groups"],
    ["group.join.request.created", "groups"],
    ["group.member.added", "groups"],
    ["group.member.left", "groups"],
    ["group.member.removed", "groups"],
    ["group.member.updated", "groups"],
    ["group.owner.transferred", "groups"],
    ["group.info.updated", "groups"],
    ["group.setting.updated", "groups"],
    ["group.announcement.updated", "groups"],
    ["group.dismissed", "groups"],
  ] as const)("将 %s 路由到 %s", (eventType, expected) => {
    expect(resolveBusinessNotificationTarget(eventType)).toBe(expected);
  });

  it("群管理事件标记需要刷新的群上下文", () => {
    expect(resolveBusinessNotificationRoute("group.member.updated")).toMatchObject({
      target: "groups",
      refreshGroupInfo: true,
      refreshGroupMembers: true,
    });
    // 批量加入成员：必须同时刷新成员列表与群信息（此前云端误用复数 group.members.* 而漏刷）
    expect(resolveBusinessNotificationRoute("group.member.added")).toMatchObject({
      target: "groups",
      refreshGroupInfo: true,
      refreshGroupMembers: true,
    });
    expect(resolveBusinessNotificationRoute("group.announcement.updated")).toMatchObject({
      target: "groups",
      refreshGroupInfo: true,
      refreshGroupMembers: false,
    });
    expect(resolveBusinessNotificationRoute("group.invite.created")).toMatchObject({
      target: "groups",
      refreshGroupInfo: false,
      refreshGroupMembers: false,
    });
  });

  it("无法识别的 eventType 返回 null", () => {
    expect(resolveBusinessNotificationTarget("order.paid")).toBeNull();
    expect(resolveBusinessNotificationTarget("friend")).toBeNull();
  });

  it("空值返回 null", () => {
    expect(resolveBusinessNotificationTarget(undefined)).toBeNull();
    expect(resolveBusinessNotificationTarget(null)).toBeNull();
    expect(resolveBusinessNotificationTarget("")).toBeNull();
  });
});

describe("refreshChats：会话标题与群列表是两份数据", () => {
  // 曾经的 bug：群主改群名后，其它成员的群列表更新了，但聊天标题一直挂着旧群名——
  // 因为 group.info.updated 只刷 groups，没刷会话列表（标题的真正来源）。
  it("改群资料 / 群备注 / 解散 → 需重拉会话列表", () => {
    for (const eventType of ["group.info.updated", "group.remark.updated", "group.dismissed"]) {
      expect(resolveBusinessNotificationRoute(eventType)?.refreshChats).toBe(true);
    }
  });

  it("改好友备注 → 需重拉会话列表（单聊标题按备注显示）", () => {
    expect(resolveBusinessNotificationRoute("friend.remark.updated")?.refreshChats).toBe(true);
  });

  // 不该无脑全刷：与标题无关的事件重拉会话列表纯属浪费
  it("与会话标题无关的事件不重拉会话列表", () => {
    for (const eventType of [
      "group.member.added",
      "group.announcement.updated",
      "friend.relation.created",
      "friend.blacklist.changed",
    ]) {
      expect(resolveBusinessNotificationRoute(eventType)?.refreshChats).toBeFalsy();
    }
  });
});

describe("device.*（im-connect 下发的设备变更）", () => {
  // 新前缀：不加路由的话服务端广播了、端上静默丢弃（friend.remark 就这么漏过）
  it("device.online.changed → devices，且不牵连其它列表", () => {
    const route = resolveBusinessNotificationRoute("device.online.changed");
    expect(route?.target).toBe("devices");
    expect(route?.refreshGroupInfo).toBe(false);
    expect(route?.refreshGroupMembers).toBe(false);
  });

  it("未来新增的 device.* 子类型也命中（兜底整个前缀）", () => {
    expect(resolveBusinessNotificationRoute("device.renamed")?.target).toBe("devices");
  });
});
