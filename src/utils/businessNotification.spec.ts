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
