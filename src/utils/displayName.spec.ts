import { describe, it, expect } from "vitest";
import { resolveMemberName, resolveFriendName, resolveGroupName } from "./displayName";

describe("displayName · 显示名单一口径", () => {
  describe("resolveMemberName（群成员）", () => {
    it("好友备注 > 群昵称 > 用户昵称：我的叫法压过他的叫法", () => {
      expect(
        resolveMemberName({ friendRemark: "老王", groupNickname: "群里的老王", name: "王小二", userId: "7" })
      ).toBe("老王");
      expect(resolveMemberName({ groupNickname: "群里的老王", name: "王小二", userId: "7" })).toBe("群里的老王");
      expect(resolveMemberName({ name: "王小二", userId: "7" })).toBe("王小二");
      expect(resolveMemberName({ userId: "7" })).toBe("7");
    });

    // 清空备注/昵称时服务端写 NULL，但本地库与 JSON 往返可能变成空串。
    // 用 `??` 的话 `"" ?? name` 得到 ""，界面显示空白——这是此前散写口径的真实隐患。
    it("空串=未设置：必须继续回退，不能显示空白", () => {
      expect(resolveMemberName({ friendRemark: "", groupNickname: "群里的老王", name: "王小二" })).toBe("群里的老王");
      expect(resolveMemberName({ friendRemark: "", groupNickname: "", name: "王小二" })).toBe("王小二");
      expect(resolveMemberName({ friendRemark: "   ", groupNickname: "  ", name: "王小二" })).toBe("王小二");
    });

    it("null / undefined 与缺字段同等对待", () => {
      expect(resolveMemberName({ friendRemark: null, groupNickname: undefined, name: "王小二" })).toBe("王小二");
      expect(resolveMemberName(null)).toBe("");
      expect(resolveMemberName(undefined, "未知用户")).toBe("未知用户");
    });

    it("两侧空白被 trim 掉", () => {
      expect(resolveMemberName({ friendRemark: "  老王  ", name: "王小二" })).toBe("老王");
    });
  });

  describe("resolveFriendName（好友/单聊）", () => {
    it("备注 > 昵称 > id", () => {
      expect(resolveFriendName({ remark: "老王", name: "王小二", friendId: "7" })).toBe("老王");
      expect(resolveFriendName({ name: "王小二", friendId: "7" })).toBe("王小二");
      expect(resolveFriendName({ friendId: "7" })).toBe("7");
      expect(resolveFriendName({ remark: "", name: "王小二" })).toBe("王小二");
    });
  });

  describe("resolveGroupName（群）", () => {
    it("我的群备注 > 群名称", () => {
      expect(resolveGroupName({ remark: "我的私密备注", groupName: "产品群" })).toBe("我的私密备注");
      expect(resolveGroupName({ groupName: "产品群" })).toBe("产品群");
      expect(resolveGroupName({ remark: "", groupName: "产品群" })).toBe("产品群");
    });
  });
});
