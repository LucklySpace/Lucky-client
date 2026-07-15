// @vitest-environment jsdom
// friends store 的 persist 配置在模块加载时即引用 localStorage/sessionStorage，故需 DOM 环境。
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

// 数据层已迁 Rust 数据核：以按命令名分发的 invoke 桩替代 mapper（invokeReturns 配置各读命令返回）
const { api, invoke, invokeReturns } = vi.hoisted(() => {
  const invokeReturns: Record<string, any> = {};
  return {
    api: { GetNewFriends: vi.fn(), GetGroups: vi.fn(), GetContacts: vi.fn() },
    invoke: vi.fn(async (cmd: string) => invokeReturns[cmd]),
    invokeReturns,
  };
});

vi.mock("@/api/index", () => ({ default: api }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/database/sync/toEntity", () => ({
  toFriendEntities: (_owner: string, list: unknown[]) => list,
  toGroupEntities: (list: unknown[]) => list,
}));
vi.mock("@/hooks/useEventBus", () => ({ globalEventBus: { emit: vi.fn(), on: vi.fn(), off: vi.fn() } }));
vi.mock("@/hooks/useLogger", () => {
  const noop = vi.fn();
  const logger = {
    info: noop, warn: noop, error: noop, debug: noop,
    prettyInfo: noop, prettyWarn: noop, prettyError: noop, prettyDebug: noop, prettySuccess: noop,
  };
  return { useLogger: () => logger, logger };
});
vi.mock("@/utils/Storage", () => ({ storage: { get: vi.fn(() => "10001"), set: vi.fn() } }));
vi.mock("@/store/modules/chat", () => ({ useChatStore: () => ({ handleUpdateChatMeta: vi.fn(), handleDeleteChat: vi.fn() }) }));
vi.mock("@/store/modules/message", () => ({ useMessageStore: () => ({ handleClearMessage: vi.fn() }) }));
vi.mock("./user", () => ({ useUserStore: () => ({ userId: "10001", userInfo: { name: "我", avatar: "" } }) }));

import { useFriendsStore } from "./friends";

describe("friends store 列表加载", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    invokeReturns.friend_last = { sequence: 0 };
    invokeReturns.friend_list = [];
    invokeReturns.group_list = [];
  });

  describe("loadNewFriends（好友申请，全量快照）", () => {
    it("非空时按 createTime 倒序写入", async () => {
      api.GetNewFriends.mockResolvedValue([
        { id: "1", createTime: 100 },
        { id: "2", createTime: 300 },
      ]);
      const store = useFriendsStore();

      await store.loadNewFriends();

      expect(store.newFriends.map((f: any) => f.id)).toEqual(["2", "1"]);
    });

    // 回归：服务端返回空数组时旧代码 early-return，本地列表保留旧数据 →
    // 处理完最后一条好友申请后，实时通知触发的刷新无法清空列表。
    it("返回空数组时必须清空本地列表（不得短路保留旧数据）", async () => {
      api.GetNewFriends.mockResolvedValue([{ id: "1", createTime: 100 }]);
      const store = useFriendsStore();
      await store.loadNewFriends();
      expect(store.newFriends).toHaveLength(1);

      api.GetNewFriends.mockResolvedValue([]);
      await store.loadNewFriends();

      expect(store.newFriends).toEqual([]);
    });

    it("响应非数组时跳过，不破坏已有列表", async () => {
      api.GetNewFriends.mockResolvedValue([{ id: "1", createTime: 100 }]);
      const store = useFriendsStore();
      await store.loadNewFriends();

      api.GetNewFriends.mockResolvedValue({ oops: true });
      await store.loadNewFriends();

      expect(store.newFriends).toHaveLength(1);
    });
  });

  describe("loadGroups（群列表，全量快照 → 需删除对账）", () => {
    it("以服务端快照 upsert，并删除本地多余的群（退群/解散/被踢的被动方）", async () => {
      api.GetGroups.mockResolvedValue([{ groupId: "g1" }]);
      // 本地还残留 g2（服务端已无）
      invokeReturns.group_list = [{ groupId: "g1" }, { groupId: "g2" }];
      const store = useFriendsStore();

      await store.loadGroups();

      expect(invoke).toHaveBeenCalledWith("group_upsert_batch", expect.objectContaining({ groups: expect.any(Array) }));
      expect(invoke).toHaveBeenCalledWith("group_delete", expect.objectContaining({ groupId: "g2" }));
      expect(invoke).not.toHaveBeenCalledWith("group_delete", expect.objectContaining({ groupId: "g1" }));
    });

    // 回归：空数组是权威的「一个群都没有」，旧代码 early-return 导致退出最后一个群后列表不清空。
    it("返回空数组时删除所有本地群，且不再 upsert", async () => {
      api.GetGroups.mockResolvedValue([]);
      invokeReturns.group_list = [{ groupId: "g1" }];
      const store = useFriendsStore();

      await store.loadGroups();

      expect(invoke).not.toHaveBeenCalledWith("group_upsert_batch", expect.anything());
      expect(invoke).toHaveBeenCalledWith("group_delete", expect.objectContaining({ groupId: "g1" }));
    });

    it("响应非数组时跳过，不做任何删除", async () => {
      api.GetGroups.mockResolvedValue(null);
      invokeReturns.group_list = [{ groupId: "g1" }];
      const store = useFriendsStore();

      await store.loadGroups();

      expect(invoke).not.toHaveBeenCalledWith("group_delete", expect.anything());
    });
  });

  // 切号/登出内存隔离：reset 必须清空好友/群/新朋友内存态，避免旧账号数据污染新账号。
  describe("reset（登出 / 切号内存隔离）", () => {
    it("清空 contacts/groups/newFriends/shipInfo 并复位 type", async () => {
      api.GetNewFriends.mockResolvedValue([{ id: "1", createTime: 100 }]);
      const store = useFriendsStore();
      await store.loadNewFriends();
      store.type = "groups";
      store.shipInfo = { a: 1 };
      expect(store.newFriends).toHaveLength(1);

      store.reset();

      expect(store.contacts).toEqual([]);
      expect(store.groups).toEqual([]);
      expect(store.newFriends).toEqual([]);
      expect(store.shipInfo).toEqual({});
      expect(store.type).toBe("contacts");
    });
  });
});
