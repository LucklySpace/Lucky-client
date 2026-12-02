// @vitest-environment jsdom
// group store 的 pinia persist 配置在模块加载时即引用 localStorage，故需 DOM 环境。
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GroupMemberRole, GroupMuteStatus, MessageContentType, MessageType } from "@/constants";

// 数据层已迁 Rust 数据核：invoke 桩替代 mapper（读命令返回 [] 兜底）。
// SET_MEMBER_ROLE/ANNOUNCEMENT/JOIN_MODE 不信广播 extra、从服务端重拉，故需 GetGroupMember/GetGroupInfo 桩。
const { api, invoke, emit, handleUpdateChatMeta } = vi.hoisted(() => ({
  api: {
    GetGroupMember: vi.fn(async () => ({ members: {} })),
    GetGroupInfo: vi.fn(async () => ({})),
  },
  invoke: vi.fn(async () => []),
  emit: vi.fn(),
  handleUpdateChatMeta: vi.fn(async () => undefined),
}));

vi.mock("@/api/index", () => ({ default: api }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/database/sync/toEntity", () => ({
  toGroupMemberEntities: (_groupId: unknown, list: unknown[]) => list,
  toGroupMemberEntity: (_groupId: unknown, m: unknown) => m,
  toGroupMemberMap: (list: unknown[]) => list,
}));
// 公告/群名同步经 chat store 按 (toId, chatType) 定位真会话（chats 主键是会话 ID≠groupId），动态 import 也走此桩。
vi.mock("./chat", () => ({ useChatStore: () => ({ handleUpdateChatMeta }) }));
vi.mock("@/hooks/useEventBus", () => ({ globalEventBus: { emit, on: vi.fn(), off: vi.fn() } }));
vi.mock("@/hooks/useLogger", () => {
  const noop = vi.fn();
  const logger = {
    info: noop, warn: noop, error: noop, debug: noop,
    prettyInfo: noop, prettyWarn: noop, prettyError: noop, prettyDebug: noop, prettySuccess: noop,
  };
  return { logger, useLogger: () => logger };
});
vi.mock("@/utils/Storage", () => ({ storage: { get: () => "10001", set: vi.fn() } }));
vi.mock("./friends", () => ({ useFriendsStore: () => ({ groups: [], loadGroups: vi.fn() }) }));
vi.mock("./user", () => ({ useUserStore: () => ({ userId: "10001", userInfo: { name: "我" } }) }));

import { useGroupStore } from "./group";

const GROUP = "20001";
const OPERATOR = "10001";
const TARGET = "10003";
const OP_CODE = MessageType.GROUP_OPERATION.code;

const makeOp = (operationType: number, over: Record<string, unknown> = {}) =>
  ({
    operationType,
    groupId: GROUP,
    operatorId: OPERATOR,
    targetUserId: TARGET,
    operationTime: 1710000000000,
    ...over,
  }) as any;

const seedGroup = (store: ReturnType<typeof useGroupStore>) => {
  // 成员类操作有 currentGroupId 门控（防别的群同名成员操作污染当前视图），seed 必须模拟「已打开该群」。
  store.currentGroupId = GROUP;
  store.state.info = { groupId: GROUP, groupName: "老群名", muteAll: GroupMuteStatus.NORMAL.code, applyJoinType: 0 } as any;
  store.state.members = {
    [OPERATOR]: { userId: OPERATOR, role: GroupMemberRole.OWNER.code, mute: GroupMuteStatus.NORMAL.code },
    [TARGET]: { userId: TARGET, role: GroupMemberRole.MEMBER.code, mute: GroupMuteStatus.NORMAL.code },
  } as any;
};

describe("group store · applyGroupOperation（1005 群操作实时状态机）", () => {
  let store: ReturnType<typeof useGroupStore>;

  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    store = useGroupStore();
    seedGroup(store);
  });

  it("KICK_FROM_GROUP：从内存移除成员并落库删除", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.KICK_FROM_GROUP.code));

    expect(store.state.members[TARGET]).toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("member_remove", expect.objectContaining({ groupId: GROUP, userId: TARGET }));
  });

  it("兼容后端实时群操作信封：从 messageBody 读取 operationType", () => {
    store.applyGroupOperation(OP_CODE, {
      messageType: MessageType.GROUP_OPERATION.code,
      messageContentType: MessageContentType.GROUP_OPERATION.code,
      groupId: GROUP,
      fromId: OPERATOR,
      messageBody: makeOp(MessageContentType.KICK_FROM_GROUP.code),
    } as any);

    expect(store.state.members[TARGET]).toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("member_remove", expect.objectContaining({ groupId: GROUP, userId: TARGET }));
  });

  it("LEAVE_GROUP：退群者从成员表移除", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.LEAVE_GROUP.code));

    expect(store.state.members[TARGET]).toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("member_remove", expect.objectContaining({ groupId: GROUP, userId: TARGET }));
  });

  it("PROMOTE_TO_ADMIN / DEMOTE_FROM_ADMIN：就地改角色", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.PROMOTE_TO_ADMIN.code));
    expect(store.state.members[TARGET].role).toBe(GroupMemberRole.ADMIN.code);

    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.DEMOTE_FROM_ADMIN.code));
    expect(store.state.members[TARGET].role).toBe(GroupMemberRole.MEMBER.code);
  });

  it("TRANSFER_GROUP_OWNER：新群主升级、老群主降为普通成员", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.TRANSFER_GROUP_OWNER.code));

    expect(store.state.members[TARGET].role).toBe(GroupMemberRole.OWNER.code);
    expect(store.state.members[OPERATOR].role).toBe(GroupMemberRole.MEMBER.code);
  });

  it("MUTE_MEMBER：置禁言态并按 muteDuration 计算到期时间", () => {
    store.applyGroupOperation(
      OP_CODE,
      makeOp(MessageContentType.MUTE_MEMBER.code, { extra: { muteDuration: 60 } })
    );

    const member = store.state.members[TARGET];
    expect(member.mute).toBe(GroupMuteStatus.MUTED.code);
    expect(member.muteDuration).toBe(60);
    expect(member.muteEndTime).toBeGreaterThan(Date.now());
  });

  it("UNMUTE_MEMBER：清除禁言态与到期时间", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.MUTE_MEMBER.code, { extra: { muteDuration: 60 } }));
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.UNMUTE_MEMBER.code));

    const member = store.state.members[TARGET];
    expect(member.mute).toBe(GroupMuteStatus.NORMAL.code);
    expect(member.muteEndTime).toBeUndefined();
  });

  it("MUTE_ALL / UNMUTE_ALL：切换群级全员禁言", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.MUTE_ALL.code, { targetUserId: undefined }));
    expect(store.state.info!.muteAll).toBe(GroupMuteStatus.MUTED.code);

    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.UNMUTE_ALL.code, { targetUserId: undefined }));
    expect(store.state.info!.muteAll).toBe(GroupMuteStatus.NORMAL.code);
  });


  it("SET_MEMBER_ROLE：不信广播 extra（桌面端 Struct 解码可能丢失），从服务端重拉成员对齐", async () => {
    api.GetGroupMember.mockResolvedValueOnce({
      members: {
        [OPERATOR]: { userId: OPERATOR, role: GroupMemberRole.OWNER.code, mute: GroupMuteStatus.NORMAL.code },
        [TARGET]: { userId: TARGET, role: GroupMemberRole.ADMIN.code, mute: GroupMuteStatus.NORMAL.code },
      },
    } as any);

    store.applyGroupOperation(
      OP_CODE,
      makeOp(MessageContentType.SET_MEMBER_ROLE.code, { extra: { newRole: GroupMemberRole.ADMIN.code } })
    );

    await vi.waitFor(() => expect(store.state.members[TARGET]?.role).toBe(GroupMemberRole.ADMIN.code));
    expect(api.GetGroupMember).toHaveBeenCalledWith(expect.objectContaining({ groupId: GROUP }));
  });

  it("SET_GROUP_INFO：更新群名/头像", () => {
    store.applyGroupOperation(
      OP_CODE,
      makeOp(MessageContentType.SET_GROUP_INFO.code, { groupName: "新群名", groupAvatar: "/g.png" })
    );

    expect(store.state.info!.groupName).toBe("新群名");
    expect(store.state.info!.avatar).toBe("/g.png");
  });

  it("SET_GROUP_ANNOUNCEMENT：广播只是通知，内容以服务端重拉为准 + 同步会话 + 广播事件（含清空）", async () => {
    // 广播 extra 在链路上可能丢失，实现改为重拉群详情取权威公告（防把空串当新公告写进本地）。
    api.GetGroupInfo.mockResolvedValueOnce({ groupId: GROUP, notification: "新公告" } as any);
    store.applyGroupOperation(
      OP_CODE,
      makeOp(MessageContentType.SET_GROUP_ANNOUNCEMENT.code, { extra: { announcement: "新公告" } })
    );

    await vi.waitFor(() => expect(store.state.info!.notification).toBe("新公告"));
    // chats 主键是会话 ID≠groupId，须经 chat store 按 (toId, chatType) 定位真会话同步内存+DB
    expect(handleUpdateChatMeta).toHaveBeenCalledWith(
      { toId: GROUP, chatType: MessageType.GROUP_MESSAGE.code },
      { notification: "新公告" }
    );
    // 事件只带 groupId（横幅按 currentChat.toId 匹配，带 chatId=groupId 会被丢弃）
    expect(emit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ groupId: GROUP, content: "新公告" }));

    // 清空公告也必须走同一条路径
    api.GetGroupInfo.mockResolvedValueOnce({ groupId: GROUP, notification: "" } as any);
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.SET_GROUP_ANNOUNCEMENT.code, { extra: { announcement: "" }, description: "" }));
    await vi.waitFor(() => expect(store.state.info!.notification).toBe(""));
  });

  it("SET_GROUP_JOIN_MODE：不信广播 extra，正查看该群时从服务端重拉加群方式", async () => {
    api.GetGroupInfo.mockResolvedValueOnce({ groupId: GROUP, applyJoinType: 2 } as any);

    store.applyGroupOperation(
      OP_CODE,
      makeOp(MessageContentType.SET_GROUP_JOIN_MODE.code, { extra: { joinMode: 2 } })
    );

    await vi.waitFor(() => expect(store.state.info!.applyJoinType).toBe(2));
    expect(api.GetGroupInfo).toHaveBeenCalledWith(expect.objectContaining({ groupId: GROUP }));
  });

  it("REMOVE_GROUP（解散）：清空成员/群信息/当前群，并删除本地成员表", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.REMOVE_GROUP.code, { targetUserId: undefined }));

    expect(store.state.members).toEqual({});
    expect(store.state.info).toBeNull();
    expect(invoke).toHaveBeenCalledWith("member_remove_by_group", expect.objectContaining({ groupId: GROUP }));
  });

  it("无 groupId 时直接忽略，不产生任何副作用", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.KICK_FROM_GROUP.code, { groupId: undefined }));

    expect(store.state.members[TARGET]).toBeDefined();
    expect(invoke).not.toHaveBeenCalledWith("member_remove", expect.anything());
  });

  it("未知 operationType 不抛异常、不改状态", () => {
    expect(() => store.applyGroupOperation(OP_CODE, makeOp(999999))).not.toThrow();
    expect(store.state.members[TARGET].role).toBe(GroupMemberRole.MEMBER.code);
  });

  it("目标成员不在本地成员表时安全跳过（不新建脏数据）", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.PROMOTE_TO_ADMIN.code, { targetUserId: "99999" }));

    expect(store.state.members["99999"]).toBeUndefined();
  });
});
