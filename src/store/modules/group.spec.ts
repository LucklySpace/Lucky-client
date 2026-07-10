// @vitest-environment jsdom
// group store 的 pinia persist 配置在模块加载时即引用 localStorage，故需 DOM 环境。
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GroupMemberRole, GroupMuteStatus, MessageContentType, MessageType } from "@/constants";

const { api, chatsMapper, groupMembersMapper, groupsMapper, emit } = vi.hoisted(() => ({
  api: { GetGroupMembers: vi.fn(async () => []) },
  chatsMapper: { updateById: vi.fn(async () => undefined) },
  groupMembersMapper: {
    removeMember: vi.fn(async () => undefined),
    removeByGroupId: vi.fn(async () => undefined),
    insertOrUpdate: vi.fn(async () => undefined),
    batchInsertOrUpdate: vi.fn(async () => undefined),
    selectList: vi.fn(async () => []),
  },
  groupsMapper: { updateById: vi.fn(async () => undefined), selectList: vi.fn(async () => []) },
  emit: vi.fn(),
}));

vi.mock("@/api/index", () => ({ default: api }));
vi.mock("@/database", () => ({ useMappers: () => ({ chatsMapper, groupsMapper, groupMembersMapper }) }));
vi.mock("@/database/sync/toEntity", () => ({
  toGroupMemberEntities: (list: unknown[]) => list,
  toGroupMemberEntity: (m: unknown) => m,
  toGroupMemberMap: (list: unknown[]) => list,
}));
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
    expect(groupMembersMapper.removeMember).toHaveBeenCalledWith(GROUP, TARGET);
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
    expect(groupMembersMapper.removeMember).toHaveBeenCalledWith(GROUP, TARGET);
  });

  it("LEAVE_GROUP：退群者从成员表移除", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.LEAVE_GROUP.code));

    expect(store.state.members[TARGET]).toBeUndefined();
    expect(groupMembersMapper.removeMember).toHaveBeenCalledWith(GROUP, TARGET);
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

  it("SET_MEMBER_ROLE：按 extra.newRole 设置角色", () => {
    store.applyGroupOperation(
      OP_CODE,
      makeOp(MessageContentType.SET_MEMBER_ROLE.code, { extra: { newRole: GroupMemberRole.ADMIN.code } })
    );

    expect(store.state.members[TARGET].role).toBe(GroupMemberRole.ADMIN.code);
  });

  it("SET_GROUP_INFO：更新群名/头像", () => {
    store.applyGroupOperation(
      OP_CODE,
      makeOp(MessageContentType.SET_GROUP_INFO.code, { groupName: "新群名", groupAvatar: "/g.png" })
    );

    expect(store.state.info!.groupName).toBe("新群名");
    expect(store.state.info!.avatar).toBe("/g.png");
  });

  it("SET_GROUP_ANNOUNCEMENT：同步群信息 + 会话实体 + 广播事件（含清空）", () => {
    store.applyGroupOperation(
      OP_CODE,
      makeOp(MessageContentType.SET_GROUP_ANNOUNCEMENT.code, { extra: { announcement: "新公告" } })
    );

    expect(store.state.info!.notification).toBe("新公告");
    expect(chatsMapper.updateById).toHaveBeenCalledWith(GROUP, expect.objectContaining({ notification: "新公告" }));
    expect(emit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ groupId: GROUP, content: "新公告" }));

    // 清空公告也必须走同一条路径
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.SET_GROUP_ANNOUNCEMENT.code, { extra: { announcement: "" }, description: "" }));
    expect(store.state.info!.notification).toBe("");
  });

  it("SET_GROUP_JOIN_MODE：按 extra.joinMode 更新加群方式", () => {
    store.applyGroupOperation(
      OP_CODE,
      makeOp(MessageContentType.SET_GROUP_JOIN_MODE.code, { extra: { joinMode: 2 } })
    );

    expect(store.state.info!.applyJoinType).toBe(2);
  });

  it("REMOVE_GROUP（解散）：清空成员/群信息/当前群，并删除本地成员表", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.REMOVE_GROUP.code, { targetUserId: undefined }));

    expect(store.state.members).toEqual({});
    expect(store.state.info).toBeNull();
    expect(groupMembersMapper.removeByGroupId).toHaveBeenCalledWith(GROUP);
  });

  it("无 groupId 时直接忽略，不产生任何副作用", () => {
    store.applyGroupOperation(OP_CODE, makeOp(MessageContentType.KICK_FROM_GROUP.code, { groupId: undefined }));

    expect(store.state.members[TARGET]).toBeDefined();
    expect(groupMembersMapper.removeMember).not.toHaveBeenCalled();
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
