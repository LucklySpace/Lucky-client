// @vitest-environment jsdom
// friends store 的 persist 配置在模块加载时即引用 localStorage/sessionStorage，故需 DOM 环境。
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { api, friendsMapper, groupsMapper } = vi.hoisted(() => ({
  api: {
    GetNewFriends: vi.fn(),
    GetGroups: vi.fn(),
    GetContacts: vi.fn(),
  },
  friendsMapper: {
    findLast: vi.fn(async (): Promise<any[]> => [{ sequence: 0 }]),
    batchInsertOrUpdate: vi.fn(async () => undefined),
    batchInsertOrUpdateFTS: vi.fn(async () => undefined),
    selectList: vi.fn(async (): Promise<any[]> => []),
  },
  groupsMapper: {
    batchInsertOrUpdate: vi.fn(async () => undefined),
    batchInsertOrUpdateFTS: vi.fn(async () => undefined),
    selectList: vi.fn(async (): Promise<any[]> => []),
    deleteById: vi.fn(async () => undefined),
    deleteFTSById: vi.fn(async () => undefined),
  },
}));

vi.mock("@/api/index", () => ({ default: api }));
vi.mock("@/database", () => ({ useMappers: () => ({ friendsMapper, groupsMapper }) }));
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
    friendsMapper.findLast.mockResolvedValue([{ sequence: 0 }]);
    groupsMapper.selectList.mockResolvedValue([]);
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
      groupsMapper.selectList.mockResolvedValue([{ groupId: "g1" }, { groupId: "g2" }]);
      const store = useFriendsStore();

      await store.loadGroups();

      expect(groupsMapper.batchInsertOrUpdate).toHaveBeenCalledOnce();
      expect(groupsMapper.deleteById).toHaveBeenCalledExactlyOnceWith("g2", "groupId");
      expect(groupsMapper.deleteFTSById).toHaveBeenCalledWith("g2");
    });

    // 回归：空数组是权威的「一个群都没有」，旧代码 early-return 导致退出最后一个群后列表不清空。
    it("返回空数组时删除所有本地群，且不再 upsert", async () => {
      api.GetGroups.mockResolvedValue([]);
      groupsMapper.selectList.mockResolvedValue([{ groupId: "g1" }]);
      const store = useFriendsStore();

      await store.loadGroups();

      expect(groupsMapper.batchInsertOrUpdate).not.toHaveBeenCalled();
      expect(groupsMapper.deleteById).toHaveBeenCalledExactlyOnceWith("g1", "groupId");
    });

    it("响应非数组时跳过，不做任何删除", async () => {
      api.GetGroups.mockResolvedValue(null);
      groupsMapper.selectList.mockResolvedValue([{ groupId: "g1" }]);
      const store = useFriendsStore();

      await store.loadGroups();

      expect(groupsMapper.deleteById).not.toHaveBeenCalled();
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
