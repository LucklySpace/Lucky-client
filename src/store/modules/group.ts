import { invoke } from "@tauri-apps/api/core";
import api from "@/api/index";
import {
    Events,
    GroupMemberRole,
    GroupMuteStatus,
    MessageContentType,
    MessageType,
    StoresEnum
} from "@/constants";
import { toGroupMemberEntities, toGroupMemberEntity, toGroupMemberMap } from "@/database/sync/toEntity";
import { globalEventBus } from "@/hooks/useEventBus";
import { logger } from "@/hooks/useLogger";
import type { GroupOperationMessageBody } from "@/models";
import type {
    GroupApproveParams,
    GroupInfo,
    GroupInviteParams,
    GroupMember,
    GroupMemberActionParams,
    GroupSettingParams,
    GroupState
} from "@/types/group";
import { resolveMemberName } from "@/utils/displayName";
import { safeExecute } from "@/utils/ExceptionHandler";
import { unwrapGroupMembers } from "@/utils/groupCommand";
import { storage } from "@/utils/Storage";
import { defineStore } from "pinia";
import { computed, reactive, ref } from "vue";
import { useFriendsStore } from "./friends";
import { useUserStore } from "./user";

// 重新导出类型供外部使用
export type {
    GroupApproveParams,
    GroupInfo,
    GroupInviteParams,
    GroupMember,
    GroupMemberActionParams,
    GroupSettingParams,
    GroupState
};

// ==================== Store 定义 ====================

export const useGroupStore = defineStore(StoresEnum.GROUP, () => {
    // ==================== 依赖 ====================
    const userStore = useUserStore();

    // ==================== 状态 ====================
    const state = reactive<GroupState>({
        members: {},
        info: null,
        loading: false,
        error: null
    });

    // 当前操作的群组 ID
    const currentGroupId = ref<string | null>(null);

    // ==================== 核心工具 ====================
    const ownerId = computed(() => userStore.userId || storage.get("userId"));

    const exec = <T>(fn: () => Promise<T>, opts?: { op?: string; fallback?: T }) =>
        safeExecute(fn, { operation: opts?.op, fallback: opts?.fallback, silent: !opts?.op });

    const normalizeMemberMap = (members: Record<string, GroupMember>): Record<string, GroupMember> => {
        const out: Record<string, GroupMember> = {};
        for (const [key, value] of Object.entries(members || {})) {
            if (!value) continue;
            const userId = String(value.userId ?? key);
            out[userId] = {
                ...value,
                userId,
                name: value.name || userId,
            };
        }
        return out;
    };

    const setMemberMap = (members: Record<string, GroupMember>) => {
        state.members = normalizeMemberMap(members);
    };

    const loadCachedMembers = async (groupId: string): Promise<boolean> => {
        const rows = await invoke<any[]>("member_by_group", { ownerId: ownerId.value, groupId });
        if (!rows.length) return false;
        setMemberMap(toGroupMemberMap(rows));
        return true;
    };

    const persistMember = (groupId: string | number, member: GroupMember | Record<string, unknown>) => {
        const row = toGroupMemberEntity(groupId, member);
        if (!row.id) return;
        void invoke("member_upsert", { ownerId: ownerId.value, member: row }).catch(err => {
            logger.warn("group", "群成员本地缓存写入失败", err);
        });
    };

    const persistCurrentMember = (groupId: string | number, userId: string | number) => {
        const member = state.members[String(userId)];
        if (member) persistMember(groupId, member);
    };

    const normalizeInviteMemberIds = (memberIds: Array<string | number>): string[] => {
        const seen = new Set<string>();
        const ids: string[] = [];
        for (const raw of memberIds || []) {
            const id = String(raw ?? "").trim();
            if (!id || id === String(ownerId.value ?? "") || state.members[id] || seen.has(id)) {
                continue;
            }
            seen.add(id);
            ids.push(id);
        }
        return ids;
    };

    // ==================== 计算属性 ====================
    const getters = {
        /** 当前群成员列表 */
        memberList: computed((): GroupMember[] => {
            const list = Object.values(state.members || {});
            const roleRank = (r?: number) =>
                r === GroupMemberRole.OWNER.code ? 0 :
                    r === GroupMemberRole.ADMIN.code ? 1 : 2;
            return list.sort((a, b) => {
                const ra = roleRank(a.role);
                const rb = roleRank(b.role);
                if (ra !== rb) return ra - rb;
                const na = resolveMemberName(a).toLowerCase();
                const nb = resolveMemberName(b).toLowerCase();
                return na.localeCompare(nb, "zh-CN");
            });
        }),

        /** 当前群成员（排除自己） */
        membersExcludeSelf: computed((): GroupMember[] => {
            const arr = Object.values(state.members || {}).filter(m => m?.userId !== ownerId.value);
            const roleRank = (r?: number) =>
                r === GroupMemberRole.OWNER.code ? 0 :
                    r === GroupMemberRole.ADMIN.code ? 1 : 2;
            arr.sort((a, b) => {
                const ra = roleRank(a.role);
                const rb = roleRank(b.role);
                if (ra !== rb) return ra - rb;
                const na = resolveMemberName(a).toLowerCase();
                const nb = resolveMemberName(b).toLowerCase();
                return na.localeCompare(nb, "zh-CN");
            });
            return arr.map(m => ({
                userId: String(m.userId ?? m),
                name: m.name ?? String(m.userId),
                avatar: m.avatar ?? undefined,
                role: m.role,
                groupNickname: m.groupNickname,
                friendRemark: m.friendRemark,
                mute: m.mute
            }));
        }),

        /** 当前用户在群中的成员信息 */
        currentMember: computed((): GroupMember | null => {
            const me = String(ownerId.value);
            return Object.values(state.members || {}).find(m => String(m?.userId) === me) ?? null;
        }),

        /** 当前用户在群中的角色 */
        currentRole: computed((): number => {
            const member = getters.currentMember.value;
            const role = member?.role ?? GroupMemberRole.MEMBER.code;
            return Number.isFinite(role) ? role : GroupMemberRole.MEMBER.code;
        }),

        /** 是否为群主 */
        isOwner: computed((): boolean => getters.currentRole.value === GroupMemberRole.OWNER.code),

        /** 是否为管理员 */
        isAdmin: computed((): boolean => getters.currentRole.value === GroupMemberRole.ADMIN.code),

        /** 是否有管理权限（群主或管理员） */
        hasAdminPermission: computed((): boolean =>
            getters.currentRole.value === GroupMemberRole.OWNER.code ||
            getters.currentRole.value === GroupMemberRole.ADMIN.code
        ),

        /** 群公告 */
        notification: computed((): string => state.info?.notification || ""),

        /** 群名称 */
        groupName: computed((): string => state.info?.groupName || ""),

        /** 禁言状态 */
        isMuted: computed((): boolean => getters.currentMember.value?.mute === GroupMuteStatus.MUTED.code || state.info?.muteAll === GroupMuteStatus.MUTED.code),

        /** 全员禁言状态 */
        isMuteAll: computed((): boolean => state.info?.muteAll === GroupMuteStatus.MUTED.code),

        /** 群成员数量 */
        memberCount: computed((): number => Object.keys(state.members || {}).length)
    };

    // ==================== 成员管理 ====================

    /**
     * 加载群成员列表
     * @param groupId 群组 ID
     */
    const syncMembersFromServer = async (
        groupId: string,
        opts: { activate?: boolean } = {}
    ): Promise<Record<string, GroupMember>> => {
        const res = await exec(
            () => api.GetGroupMember({ groupId, userId: ownerId.value }),
            { op: "syncGroupMembers" }
        );
        if (!res) return {};

        const members = normalizeMemberMap(unwrapGroupMembers(res));
        const rows = toGroupMemberEntities(groupId, Object.values(members));
        await invoke("member_remove_by_group", { ownerId: ownerId.value, groupId });
        if (rows.length) {
            await invoke("member_upsert_batch", { ownerId: ownerId.value, members: rows });
        }
        if (opts.activate) {
            setMemberMap(members);
        }
        return members;
    };

    const loadMembers = async (groupId: string): Promise<void> => {
        if (!groupId) return;

        state.loading = true;
        currentGroupId.value = groupId;

        await exec(() => loadCachedMembers(groupId), { op: "loadCachedGroupMembers", fallback: false });
        await syncMembersFromServer(groupId, { activate: true });

        state.loading = false;
    };

    /**
     * 加载群信息
     * @param groupId 群组 ID
     */
    const loadGroupInfo = async (groupId: string): Promise<GroupInfo | null> => {
        if (!groupId) return null;

        state.loading = true;
        const res = await exec(
            () => api.GetGroupInfo({ groupId, userId: ownerId.value }),
            { op: "loadGroupInfo" }
        );

        if (res) {
            state.info = res;
        }

        state.loading = false;
        return res ?? null;
    };

    /**
     * 邀请群成员
     * @param params 邀请参数
     */
    const inviteMembers = async (params: GroupInviteParams): Promise<void> => {
        const groupId = String(params.groupId ?? currentGroupId.value ?? "");
        if (!groupId) return;

        const memberIds = normalizeInviteMemberIds(params.memberIds);
        if (!memberIds.length) return;

        const result = await exec(() => api.InviteGroupMember({
            groupId,
            userId: ownerId.value,
            memberIds,
            message: params.message,
        }), { op: "inviteGroupMembers" });
        if (result === undefined) return;

        await Promise.all([
            syncMembersFromServer(groupId, { activate: currentGroupId.value === groupId }),
            loadGroupInfo(groupId),
        ]);
    };

    /**
     * 审批群邀请
     * @param params 审批参数
     */
    const approveInvite = async (params: GroupApproveParams): Promise<void> => {
        const result = await exec(() => api.ApproveGroup({
            requestId: params.requestId,
            groupId: params.groupId,
            userId: ownerId.value,
            inviterId: params.inviterId,
            approveStatus: params.approveStatus
        }), { op: "approveGroupInvite" });
        if (result !== undefined && params.groupId) {
            const groupId = String(params.groupId);
            await Promise.all([
                syncMembersFromServer(groupId, { activate: currentGroupId.value === groupId }),
                loadGroupInfo(groupId),
            ]);
        }
    };

    /**
     * 踢出群成员
     * @param params 操作参数
     */
    const kickMember = async (params: GroupMemberActionParams): Promise<boolean> => {
        if (!getters.hasAdminPermission.value) {
            state.error = "没有权限执行此操作";
            return false;
        }

        const result = await exec(() => api.KickGroupMember({
            groupId: params.groupId,
            userId: ownerId.value,
            targetUserId: params.targetUserId
        }), { op: "kickGroupMember" });

        if (result !== undefined) {
            // 从本地成员列表中移除
            if (state.members[params.targetUserId]) {
                delete state.members[params.targetUserId];
            }
            await invoke("member_remove", { ownerId: ownerId.value, groupId: params.groupId, userId: params.targetUserId });
            return true;
        }
        return false;
    };

    /**
     * 设置/取消管理员
     * @param params 操作参数
     */
    const setAdmin = async (params: GroupMemberActionParams): Promise<boolean> => {
        if (!getters.isOwner.value) {
            state.error = "只有群主才能设置管理员";
            return false;
        }

        const result = await exec(() => api.SetGroupAdmin({
            groupId: params.groupId,
            userId: ownerId.value,
            targetUserId: params.targetUserId,
            role: params.role ?? GroupMemberRole.ADMIN.code
        }), { op: "setGroupAdmin" });

        if (result !== undefined) {
            // 更新本地成员角色
            if (state.members[params.targetUserId]) {
                state.members[params.targetUserId].role = params.role ?? GroupMemberRole.ADMIN.code;
                persistCurrentMember(params.groupId, params.targetUserId);
            }
            return true;
        }
        return false;
    };

    /**
     * 移交群主
     * @param params 操作参数
     */
    const transferOwner = async (params: GroupMemberActionParams): Promise<boolean> => {
        if (!getters.isOwner.value) {
            state.error = "只有群主才能移交群主身份";
            return false;
        }

        const result = await exec(() => api.TransferGroupOwner({
            groupId: params.groupId,
            userId: ownerId.value,
            targetUserId: params.targetUserId
        }), { op: "transferGroupOwner" });

        if (result !== undefined) {
            // 更新本地成员角色
            const me = ownerId.value;
            if (state.members[me]) {
                state.members[me].role = GroupMemberRole.MEMBER.code;
                persistCurrentMember(params.groupId, me);
            }
            if (state.members[params.targetUserId]) {
                state.members[params.targetUserId].role = GroupMemberRole.OWNER.code;
                persistCurrentMember(params.groupId, params.targetUserId);
            }
            return true;
        }
        return false;
    };

    /**
     * 禁言/取消禁言成员
     * @param params 操作参数
     */
    const muteMember = async (params: GroupMemberActionParams): Promise<boolean> => {
        if (!getters.hasAdminPermission.value) {
            state.error = "没有权限执行此操作";
            return false;
        }

        const result = await exec(() => api.MuteGroupMember({
            groupId: params.groupId,
            userId: ownerId.value,
            targetUserId: params.targetUserId,
            mute: params.mute ?? GroupMuteStatus.MUTED.code,
            muteDuration: params.muteDuration ?? 0
        }), { op: "muteGroupMember" });

        if (result !== undefined) {
            // 更新本地成员禁言状态
            if (state.members[params.targetUserId]) {
                state.members[params.targetUserId].mute = params.mute;
                if (params.mute === GroupMuteStatus.MUTED.code && params.muteDuration) {
                    state.members[params.targetUserId].muteEndTime = Date.now() + params.muteDuration * 1000;
                } else {
                    state.members[params.targetUserId].muteEndTime = undefined;
                }
                state.members[params.targetUserId].muteDuration = params.muteDuration;
                persistCurrentMember(params.groupId, params.targetUserId);
            }
            return true;
        }
        return false;
    };

    /**
     * 更新群成员信息（群昵称/备注）
     * @param params 操作参数
     */
    const updateMemberInfo = async (params: GroupMemberActionParams): Promise<boolean> => {
        const result = await exec(() => api.UpdateGroupMember({
            groupId: params.groupId,
            userId: ownerId.value,
            targetUserId: params.targetUserId,
            groupNickname: params.groupNickname,
            remark: params.remark
        }), { op: "updateGroupMember" });

        if (result !== undefined) {
            // 更新本地成员信息。与服务端 PATCH 语义对齐：undefined=本次不改，空串=清空。
            // 不能写成 `if (params.groupNickname)`——那样空串会被当成「没传」，导致「清空昵称/备注」本地不生效。
            if (state.members[params.targetUserId]) {
                if (params.groupNickname !== undefined) {
                    state.members[params.targetUserId].groupNickname =
                        params.groupNickname === "" ? undefined : params.groupNickname;
                }
                if (params.remark !== undefined) {
                    state.members[params.targetUserId].remark = params.remark === "" ? undefined : params.remark;
                }
                persistCurrentMember(params.groupId, params.targetUserId);
            }
            return true;
        }
        return false;
    };

    // ==================== 群设置管理 ====================

    /**
     * 更新群信息
     * @param params 设置参数
     * @param chatId 会话 ID（可选）
     */
    const updateGroupInfo = async (
        params: GroupSettingParams,
        chatId?: string | number
    ): Promise<boolean> => {
        const payload = {
            groupId: params.groupId,
            userId: ownerId.value,
            ...(params.groupName ? { groupName: params.groupName } : {}),
            ...(params.avatar ? { avatar: params.avatar } : {}),
            ...(params.introduction ? { introduction: params.introduction } : {}),
            ...(params.notification !== undefined ? { notification: params.notification } : {}),
        };

        const result = await api.UpdateGroupInfo(payload);
        if (!result) {
            state.error = "更新群信息失败";
            return false;
        }

        // 更新本地状态
        if (state.info && String(state.info.groupId) === String(params.groupId)) {
            if (params.groupName) state.info.groupName = params.groupName;
            if (params.avatar) state.info.avatar = params.avatar;
            if (params.introduction) state.info.introduction = params.introduction;
            if (params.notification !== undefined) state.info.notification = params.notification;
        }

        // 更新 friends store 中的群列表
        const friendsStore = useFriendsStore();
        const gIdx = friendsStore.groups.findIndex((g: any) => String(g.groupId) === String(params.groupId));
        if (gIdx !== -1) {
            if (params.groupName) friendsStore.groups[gIdx].groupName = params.groupName;
            if (params.notification !== undefined) (friendsStore.groups[gIdx] as any).notification = params.notification;
        }
        if (friendsStore.shipInfo && String((friendsStore.shipInfo as any).groupId) === String(params.groupId)) {
            if (params.groupName) (friendsStore.shipInfo as any).groupName = params.groupName;
            if (params.notification !== undefined) (friendsStore.shipInfo as any).notification = params.notification;
        }

        // 更新 chats 数据库
        const chatKey = chatId ?? params.groupId;
        if (params.groupName) {
            await invoke("chat_update", { ownerId: ownerId.value, chatId: chatKey, patch: { name: params.groupName } });
        }
        if (params.notification !== undefined) {
            await invoke("chat_update", { ownerId: ownerId.value, chatId: chatKey, patch: { notification: params.notification } });
        }

        const groupPatch: Record<string, unknown> = { groupId: String(params.groupId) };
        if (params.groupName) groupPatch.groupName = params.groupName;
        if (params.avatar) groupPatch.avatar = params.avatar;
        if (params.introduction) groupPatch.introduction = params.introduction;
        if (params.notification !== undefined) groupPatch.notification = params.notification;
        if (Object.keys(groupPatch).length > 1) {
            await invoke("group_upsert", { ownerId: ownerId.value, group: groupPatch });
        }

        // 发送事件通知
        if (params.groupName) {
            globalEventBus.emit(Events.GROUP_RENAMED as any, {
                groupId: params.groupId,
                chatId: chatKey,
                groupName: params.groupName
            });
        }
        if (params.notification !== undefined) {
            globalEventBus.emit(Events.GROUP_NOTICE_CHANGED as any, {
                groupId: params.groupId,
                chatId: chatKey,
                content: params.notification
            });
        }

        return true;
    };

    /**
     * 设置群加入方式
     * @param groupId 群组 ID
     * @param joinMode 加入方式
     */
    const setJoinMode = async (groupId: string, joinMode: number): Promise<boolean> => {
        if (!getters.hasAdminPermission.value) {
            state.error = "没有权限执行此操作";
            return false;
        }

        const result = await exec(() => api.SetGroupJoinMode({
            groupId,
            userId: ownerId.value,
            applyJoinType: joinMode
        }), { op: "setGroupJoinMode" });

        if (result !== undefined) {
            if (state.info) {
                state.info.applyJoinType = joinMode;
            }
            return true;
        }
        return false;
    };

    /**
     * 设置/取消全员禁言
     * @param groupId 群组 ID
     * @param muteAll 禁言状态
     */
    const setMuteAll = async (groupId: string, muteAll: number): Promise<boolean> => {
        if (!getters.hasAdminPermission.value) {
            state.error = "没有权限执行此操作";
            return false;
        }

        const result = await exec(() => api.MuteAllGroupMembers({
            groupId,
            userId: ownerId.value,
            muteAll
        }), { op: "setMuteAll" });

        if (result !== undefined) {
            if (state.info) {
                state.info.muteAll = muteAll;
            }
            return true;
        }
        return false;
    };

    /**
     * 设置群公告
     * @param groupId 群组 ID
     * @param notification 公告内容
     * @param chatId 会话 ID（可选）
     */
    const setAnnouncement = async (
        groupId: string,
        notification: string,
        chatId?: string | number
    ): Promise<boolean> => {
        if (!getters.hasAdminPermission.value) {
            state.error = "没有权限执行此操作";
            return false;
        }

        const result = await exec(() => api.SetGroupAnnouncement({
            groupId,
            userId: ownerId.value,
            notification
        }), { op: "setGroupAnnouncement" });

        if (result !== undefined) {
            if (state.info) {
                state.info.notification = notification;
            }

            // 更新数据库
            const chatKey = chatId ?? groupId;
            await invoke("chat_update", { ownerId: ownerId.value, chatId: chatKey, patch: { notification } });

            // 发送事件通知
            globalEventBus.emit(Events.GROUP_NOTICE_CHANGED as any, {
                groupId,
                chatId: chatKey,
                content: notification
            });

            return true;
        }
        return false;
    };

    const normalizeGroupOperation = (raw: GroupOperationMessageBody | Record<string, any>): GroupOperationMessageBody => {
        const body = (raw as any)?.messageBody ?? (raw as any)?.message ?? raw ?? {};
        const groupId = body.groupId ?? (raw as any)?.groupId;
        const operatorId = body.operatorId ?? (raw as any)?.operatorId ?? (raw as any)?.fromId;
        const targetUserId = body.targetUserId ?? (raw as any)?.targetUserId;

        return {
            ...(body as any),
            groupId: groupId != null ? String(groupId) : groupId,
            operatorId: operatorId != null ? String(operatorId) : operatorId,
            targetUserId: targetUserId != null ? String(targetUserId) : targetUserId,
            operationType: Number(body.operationType ?? (raw as any)?.operationType),
        } as GroupOperationMessageBody;
    };

    const applyGroupOperation = (code: number, rawOp: GroupOperationMessageBody): void => {
        void code;
        const op = normalizeGroupOperation(rawOp as any);
        if (!op || !op.groupId) return;

        // 成员类操作只对「当前已加载成员的群」改内存/落库：state.members 只装当前群，
        // 不校验群号会被别的群的同名成员操作污染当前视图；非当前群下次打开由 loadMembers 从服务端拉全。
        const isCurrentGroup = (gid: string | number | undefined) =>
            gid != null && String(currentGroupId.value ?? "") === String(gid);
        const currentMember = (gid: string | number | undefined, uid: string | undefined) =>
            isCurrentGroup(gid) && uid ? state.members[uid] : undefined;

        const handlers: Record<number, (o: GroupOperationMessageBody) => void> = {
            [MessageContentType.KICK_FROM_GROUP.code]: (o) => {
                if (isCurrentGroup(o.groupId) && o.targetUserId) delete state.members[o.targetUserId];
                if (o.targetUserId) void invoke("member_remove", { ownerId: ownerId.value, groupId: o.groupId, userId: o.targetUserId });
            },
            [MessageContentType.PROMOTE_TO_ADMIN.code]: (o) => {
                const m = currentMember(o.groupId, o.targetUserId);
                if (m) { m.role = GroupMemberRole.ADMIN.code; persistCurrentMember(o.groupId, o.targetUserId!); }
            },
            [MessageContentType.DEMOTE_FROM_ADMIN.code]: (o) => {
                const m = currentMember(o.groupId, o.targetUserId);
                if (m) { m.role = GroupMemberRole.MEMBER.code; persistCurrentMember(o.groupId, o.targetUserId!); }
            },
            [MessageContentType.TRANSFER_GROUP_OWNER.code]: (o) => {
                const prev = currentMember(o.groupId, o.operatorId);
                if (prev) { prev.role = GroupMemberRole.MEMBER.code; persistCurrentMember(o.groupId, o.operatorId!); }
                const next = currentMember(o.groupId, o.targetUserId);
                if (next) { next.role = GroupMemberRole.OWNER.code; persistCurrentMember(o.groupId, o.targetUserId!); }
            },
            [MessageContentType.MUTE_MEMBER.code]: (o) => {
                const m = currentMember(o.groupId, o.targetUserId);
                if (m) {
                    // 禁言「开/关」由操作类型决定（可信）；时长在 extra 里（桌面端 Struct 解码丢失时不可信，
                    // 退化为「无期限」展示），权威值在下次 loadMembers 从服务端对齐。
                    m.mute = GroupMuteStatus.MUTED.code;
                    const dur = Number((o.extra?.muteDuration as any) ?? 0);
                    m.muteEndTime = dur > 0 ? Date.now() + dur * 1000 : undefined;
                    m.muteDuration = dur;
                    persistCurrentMember(o.groupId, o.targetUserId!);
                }
            },
            [MessageContentType.UNMUTE_MEMBER.code]: (o) => {
                const m = currentMember(o.groupId, o.targetUserId);
                if (m) {
                    m.mute = GroupMuteStatus.NORMAL.code;
                    m.muteEndTime = undefined;
                    m.muteDuration = undefined;
                    persistCurrentMember(o.groupId, o.targetUserId!);
                }
            },
            [MessageContentType.MUTE_ALL.code]: (o) => {
                if (state.info && String(state.info.groupId) === String(o.groupId)) {
                    state.info.muteAll = GroupMuteStatus.MUTED.code;
                }
            },
            [MessageContentType.UNMUTE_ALL.code]: (o) => {
                if (state.info && String(state.info.groupId) === String(o.groupId)) {
                    state.info.muteAll = GroupMuteStatus.NORMAL.code;
                }
            },
            [MessageContentType.SET_MEMBER_ROLE.code]: (o) => {
                // 目标角色在 extra.newRole（桌面端可能解码丢失）；不猜，当前群直接从服务端重拉成员对齐。
                if (isCurrentGroup(o.groupId)) void loadMembers(o.groupId);
            },
            [MessageContentType.SET_GROUP_INFO.code]: (o) => {
                // 群名/头像是广播 body 的固定字段（后端每条都从 DB 带上，可信），直接用。
                if (state.info && String(state.info.groupId) === String(o.groupId)) {
                    if (o.groupName) state.info.groupName = o.groupName;
                    if (o.groupAvatar) state.info.avatar = o.groupAvatar;
                }
                // 群名/头像显示在会话列表与聊天标题——即便该群未打开也要同步。chats 主键是会话 ID≠groupId，
                // 交给 chat store 按 (toId=groupId, chatType=群) 定位真会话改内存+DB；再广播改名事件刷新标题。
                const patch: Record<string, string> = {};
                if (o.groupName) patch.name = o.groupName;
                if (o.groupAvatar) patch.avatar = o.groupAvatar;
                if (Object.keys(patch).length) {
                    void import("./chat").then(({ useChatStore }) =>
                        (useChatStore() as any).handleUpdateChatMeta(
                            { toId: o.groupId, chatType: MessageType.GROUP_MESSAGE.code }, patch)
                    ).catch(err => logger.warn("group", "同步群名/头像到会话失败", err));
                    if (o.groupName) {
                        globalEventBus.emit(Events.GROUP_RENAMED as any, { groupId: o.groupId, groupName: o.groupName });
                    }
                }
            },
            [MessageContentType.SET_GROUP_ANNOUNCEMENT.code]: (o) => {
                // 广播只是「公告变了」的通知，不是内容载体——内容以后端为准：
                // 重新拉群详情（服务端 enrichDetail 从 im_group_notice 取 top notice 填 notification）。
                // 此前直接信广播里的 extra/description，extra 在链路上丢失时会把空串当新公告写进本地，
                // 面板/横幅显示「暂无公告」。
                void (async () => {
                    try {
                        const info = await api.GetGroupInfo({ groupId: o.groupId, userId: ownerId.value });
                        const content = String(info?.notification ?? "").trim();
                        if (state.info && String(state.info.groupId) === String(o.groupId)) {
                            state.info.notification = content;
                        }
                        // chats 表主键是会话 ID（服务端 im_session 每成员一行的 PK），≠ groupId——
                        // 不能拿 groupId 当 chatId 直接 chat_update（会打空）。交给 chat store 按
                        // (toId=groupId, chatType=群) 定位真会话：内存 chatList/currentChat 与 DB 一起更新。
                        // 动态引入避免与 chat.ts 对本模块的静态引用成环。
                        const { useChatStore } = await import("./chat");
                        await (useChatStore() as any).handleUpdateChatMeta(
                            { toId: o.groupId, chatType: MessageType.GROUP_MESSAGE.code },
                            { notification: content }
                        );
                        // 只带 groupId：横幅按 currentChat.toId 匹配。带 chatId=groupId 会撞上
                        // 真会话 ID 的比对而被横幅丢弃（正开着的会话也不刷新）。
                        globalEventBus.emit(Events.GROUP_NOTICE_CHANGED as any, {
                            groupId: o.groupId,
                            content
                        });
                    } catch (err) {
                        logger.warn("group", "拉取最新群公告失败", err);
                    }
                })();
            },
            [MessageContentType.SET_GROUP_JOIN_MODE.code]: (o) => {
                // joinMode 在 extra（桌面端 Struct 解码可能丢失）。仅在正查看该群时以后端为准重拉，避免写进错值。
                if (!(state.info && String(state.info.groupId) === String(o.groupId))) return;
                void (async () => {
                    try {
                        const info = await api.GetGroupInfo({ groupId: o.groupId, userId: ownerId.value });
                        if (info && state.info && String(state.info.groupId) === String(o.groupId)) {
                            state.info.applyJoinType = info.applyJoinType;
                        }
                    } catch (err) {
                        logger.warn("group", "拉取最新入群方式失败", err);
                    }
                })();
            },
            [MessageContentType.REMOVE_GROUP.code]: (o) => {
                if (state.info && state.info.groupId === o.groupId) {
                    state.members = {};
                    state.info = null;
                    currentGroupId.value = null;
                }
                void invoke("member_remove_by_group", { ownerId: ownerId.value, groupId: o.groupId });
            },
            [MessageContentType.JOIN_GROUP.code]: (o) => {
                // 只刷新当前打开的群成员——loadMembers 会把 currentGroupId/state.members 切成 o.groupId，
                // 无条件调用会让「别的群有人加入」劫持掉你正在看的群的成员列表。
                if (isCurrentGroup(o.groupId)) void loadMembers(o.groupId);
            },
            [MessageContentType.LEAVE_GROUP.code]: (o) => {
                if (isCurrentGroup(o.groupId) && o.targetUserId) delete state.members[o.targetUserId];
                if (o.targetUserId) void invoke("member_remove", { ownerId: ownerId.value, groupId: o.groupId, userId: o.targetUserId });
            },
        };

        try {
            const handler = handlers[op.operationType];
            if (handler) {
                handler(op);
            } else {
                logger.warn("group", `未处理的群组操作类型: ${op.operationType}`, op);
            }
        } catch (e) {
            logger.error("group", "应用群组操作失败", e);
        }
    };

    /**
     * 解散群组
     * @param groupId 群组 ID
     */
    const dismissGroup = async (groupId: string): Promise<boolean> => {
        if (!getters.isOwner.value) {
            state.error = "只有群主才能解散群组";
            return false;
        }

        const result = await exec(() => api.DismissGroup({
            groupId,
            userId: ownerId.value
        }), { op: "dismissGroup" });

        if (result !== undefined) {
            // 清空本地状态
            state.members = {};
            state.info = null;
            currentGroupId.value = null;
            await invoke("member_remove_by_group", { ownerId: ownerId.value, groupId });
            return true;
        }
        return false;
    };

    /**
     * 退出群聊
     * @param groupId 群组 ID
     */
    const quitGroup = async (groupId: string): Promise<boolean> => {
        if (getters.isOwner.value) {
            state.error = "群主不能退出群聊，请先移交群主身份或解散群组";
            return false;
        }

        const result = await exec(() => api.QuitGroups({
            groupId,
            userId: ownerId.value
        }), { op: "quitGroup" });

        if (result !== undefined) {
            // 清空本地状态
            state.members = {};
            state.info = null;
            currentGroupId.value = null;
            await invoke("member_remove_by_group", { ownerId: ownerId.value, groupId });
            return true;
        }
        return false;
    };

    // ==================== 工具方法 ====================

    /**
     * 重置状态
     */
    const reset = () => {
        state.members = {};
        state.info = null;
        state.loading = false;
        state.error = null;
        currentGroupId.value = null;
    };

    /**
     * 设置成员数据（供外部直接设置）
     * @param members 成员数据
     */
    const setMembers = (members: Record<string, GroupMember>) => {
        setMemberMap(members);
        if (currentGroupId.value) {
            const rows = toGroupMemberEntities(currentGroupId.value, Object.values(state.members));
            void invoke("member_remove_by_group", { ownerId: ownerId.value, groupId: currentGroupId.value })
                .then(() => rows.length ? invoke("member_upsert_batch", { ownerId: ownerId.value, members: rows }) : undefined)
                .catch(err => logger.warn("group", "群成员本地缓存批量写入失败", err));
        }
    };

    /**
     * 获取成员信息
     * @param userId 用户 ID
     */
    const getMember = (userId: string): GroupMember | null => {
        return state.members[userId] ?? null;
    };

    /**
     * 检查是否存在指定成员
     * @param userId 用户 ID
     */
    const hasMember = (userId: string): boolean => {
        return !!state.members[String(userId)];
    };

    /**
     * 检查用户是否为管理员或群主
     * @param userId 用户 ID
     */
    const isAdminOrOwner = (userId: string): boolean => {
        const member = state.members[userId];
        if (!member) return false;
        return member.role === GroupMemberRole.OWNER.code || member.role === GroupMemberRole.ADMIN.code;
    };

    /**
     * 检查用户是否被禁言
     * @param userId 用户 ID
     */
    const isMuted = (userId: string): boolean => {
        const member = state.members[userId];
        if (!member) return false;

        // 检查全员禁言
        if (state.info?.muteAll === GroupMuteStatus.MUTED.code) {
            // 管理员和群主不受全员禁言影响
            if (!isAdminOrOwner(userId)) return true;
        }

        // 检查个人禁言
        if (member.mute === GroupMuteStatus.MUTED.code) {
            // 检查禁言是否过期
            if (member.muteEndTime && member.muteEndTime < Date.now()) {
                member.mute = GroupMuteStatus.NORMAL.code;
                return false;
            }
            return true;
        }

        return false;
    };

    // ==================== 导出 ====================
    return {
        // 状态
        state,
        currentGroupId,
        members: computed({ get: () => state.members, set: v => { state.members = v; } }),
        info: computed({ get: () => state.info, set: v => { state.info = v; } }),
        loading: computed({ get: () => state.loading, set: v => { state.loading = v; } }),
        error: computed({ get: () => state.error, set: v => { state.error = v; } }),

        // 计算属性
        getMemberList: getters.memberList,
        getMembersExcludeSelf: getters.membersExcludeSelf,
        getCurrentMember: getters.currentMember,
        getCurrentRole: getters.currentRole,
        getIsOwner: getters.isOwner,
        getIsAdmin: getters.isAdmin,
        getHasAdminPermission: getters.hasAdminPermission,
        getNotification: getters.notification,
        getGroupName: getters.groupName,
        getIsMuted: getters.isMuted,
        getIsMuteAll: getters.isMuteAll,
        getMemberCount: getters.memberCount,
        getOwnerId: ownerId,

        // 成员管理
        loadMembers,
        syncMembersFromServer,
        loadCachedMembers,
        loadGroupInfo,
        inviteMembers,
        approveInvite,
        kickMember,
        setAdmin,
        transferOwner,
        muteMember,
        updateMemberInfo,

        // 群设置管理
        updateGroupInfo,
        setJoinMode,
        setMuteAll,
        setAnnouncement,
        dismissGroup,
        quitGroup,

        // 工具方法
        reset,
        setMembers,
        getMember,
        hasMember,
        isAdminOrOwner,
        isMuted,
        applyGroupOperation,

        // 状态管理
        setLoading: (v: boolean) => { state.loading = v; },
        setError: (e: string | null) => { state.error = e; if (e) logger.error("group", e); }
    };
}, {
    persist: [
        {
            key: `${StoresEnum.GROUP}_local`,
            paths: [],
            storage: localStorage
        },
        {
            key: `${StoresEnum.GROUP}_session`,
            paths: ["state.members", "state.info", "currentGroupId"],
            storage: sessionStorage
        }
    ]
});
