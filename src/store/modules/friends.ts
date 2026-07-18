import { invoke } from "@tauri-apps/api/core";
import api from "@/api/index";
import { Events, MAX_REMARK_LEN, MessageType, StoresEnum } from "@/constants";
import { toFriendEntities, toGroupEntities } from "@/database/sync/toEntity";
import type Chats from "@/database/entity/Chats";
import { globalEventBus } from "@/hooks/useEventBus";
import { useChatStore } from "@/store/modules/chat";
import { useMessageStore } from "@/store/modules/message";
import { resolveFriendName } from "@/utils/displayName";
import { storage } from "@/utils/Storage";
import { computed, ref } from "vue";
import { useUserStore } from "./user";

// 定义联系人接口
interface Friend {
  userId: string;
  friendId: string;
  /** 该好友的用户昵称 */
  name: string;
  /** 我给他设的备注（私有）。显示口径见 resolveFriendName：remark > name */
  remark?: string;
  avatar?: string;
  location?: string;
  flag?: number;
  selfSignature?: string;
}

// 使用 setup 语法重构 Pinia store
export const useFriendsStore = defineStore(StoresEnum.FRIENDS, () => {
  // 初始化其他 stores
  const userStore = useUserStore();
  const chatMessageStore = useChatStore();
  const messageStore = useMessageStore();
  const logger = useLogger();

  // 定义响应式状态
  const contacts = ref<any[]>([]);
  const groups = ref<any[]>([]);
  const newFriends = ref<any[]>([]);
  const shipInfo = ref<any>({});
  const type = ref<"contacts" | "groups" | "newFriends" | "">("contacts");
  const ignore = ref<boolean>(false);
  const promiseTry = <T>(fn: () => T | Promise<T>) => Promise.resolve().then(fn);

  // Getters
  /**
   * 获取总未读消息数
   * @returns 所有会话未读消息的总和
   */
  const getTotalNewFriends = computed(() =>
    ignore.value ? newFriends.value.filter(c => Number(c.approveStatus) === 0).length ?? 0 : 0
  );

  // 当前用户id
  const getOwnerId = computed(() => userStore.userId || storage.get("userId"));

  // Actions
  /**
   * 添加联系人
   * @param friend 联系人信息
   * @param message 附加消息
   * @param remark 备注
   * @returns 请求结果
   */
  const handleAddContact = async (friend: Friend, message: string, _remark: string = "") => {
    return (
      (await api.RequestContact({
        fromId: getOwnerId.value,
        toId: friend.friendId,
        message,
      })) || []
    );
  };

  /**
   * 审批联系人
   * @param requstInfo 联系人申请信息
   * @param approveStatus 状态  1:同意  2:拒绝
   * @returns 请求结果
   */
  const handleApproveContact = async (requstInfo: any, approveStatus: number) => {
    return (
      (await api.ApproveContact({
        id: requstInfo.id,
        approveStatus
      })) || []
    );
  };

  /**
   * 删除联系人
   * @param chat 会话
   * @throws 删除失败时抛出错误
   */
  const handleDeleteContact = async (chat: Chats): Promise<void> => {
    try {
      if (!chat) {
        throw new Error("会话信息不能为空");
      }

      logger.info("friends", "开始删除联系人", { chatId: chat.chatId, chatType: chat.chatType });

      // 当前会话为单聊
      if (chat.chatType === MessageType.SINGLE_MESSAGE.code) {
        await api.DeleteContact({ fromId: getOwnerId.value, toId: chat.toId });

        // 删除聊天记录
        await messageStore.handleClearMessage(chat);

        // 删除会话
        await chatMessageStore.handleDeleteChat(chat);

        // 删除联系人数据
        try {
          await invoke("friend_delete", { ownerId: getOwnerId.value, friendId: chat.toId });
        } catch (error) {
          logger.error("friends", "删除联系人数据失败", error);
        }

        // 本地联系人列表即时更新
        try {
          const idx = contacts.value.findIndex((c: any) => String(c.friendId) === String(chat.toId));
          if (idx !== -1) {
            contacts.value.splice(idx, 1);
          }
          if (shipInfo.value && String(shipInfo.value.friendId) === String(chat.toId)) {
            shipInfo.value = {};
          }
        } catch (error) {
          logger.warn("friends", "更新本地联系人列表失败", error);
        }

        // 异步重载联系人以与服务端对齐（非阻塞）
        loadContacts().catch(err => logger.warn("friends", "重载联系人列表失败", err));

        logger.info("friends", "删除单聊联系人完成", { toId: chat.toId });
      } else {
        // 退出群聊
        await api.QuitGroups({ userId: getOwnerId.value, groupId: chat.toId });

        // 删除聊天记录
        await messageStore.handleClearMessage(chat);

        // 删除会话
        await chatMessageStore.handleDeleteChat(chat);

        // 本地群列表即时更新
        try {
          await invoke("group_delete", { ownerId: getOwnerId.value, groupId: chat.toId });
          const gIdx = groups.value.findIndex((g: any) => String(g.groupId) === String(chat.toId));
          if (gIdx !== -1) {
            groups.value.splice(gIdx, 1);
          }
          if (shipInfo.value && String((shipInfo.value as any).groupId) === String(chat.toId)) {
            shipInfo.value = {};
          }
        } catch (error) {
          logger.warn("friends", "更新本地群列表失败", error);
        }

        // 异步刷新群列表
        loadGroups().catch(err => logger.warn("friends", "重载群列表失败", err));

        logger.info("friends", "退出群聊完成", { groupId: chat.toId });
      }

      // 广播会话变更以便标题等订阅方清空展示
      try {
        globalEventBus.emit(Events.CHAT_CHANGED as any, { chatId: null } as any);
      } catch (error) {
        logger.warn("friends", "广播会话变更事件失败", error);
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : "删除联系人失败";
      logger.error("friends", "删除联系人失败", error);
      throw new Error(errorMsg);
    }
  };

  /**
   * 查询好友申请列表
   * @throws 查询失败时抛出错误
   */
  const loadNewFriends = async (): Promise<void> => {
    try {
      const newList = await api.GetNewFriends({ userId: getOwnerId.value });

      // 全量快照：只有「真正的数组」才是权威快照——空数组表示“无申请”，需清空本地
      // （否则处理完最后一条申请后，实时通知触发的刷新无法清除旧列表）。
      // null/undefined 属响应异常，必须跳过：若先 ?? [] 再判断，会把异常当成“无申请”而误清空。
      if (!Array.isArray(newList)) {
        logger.debug("friends", "好友申请列表响应非数组，跳过");
        return;
      }

      if (ignore.value) {
        ignore.value = false;
      }

      newFriends.value = [...newList].sort((a, b) => {
        const ta = Number((a as { createTime?: number }).createTime) || 0;
        const tb = Number((b as { createTime?: number }).createTime) || 0;
        return tb - ta;
      });

      logger.info("friends", "好友申请列表加载完成", { count: newList.length });
    } catch (error) {
      logger.error("friends", "好友申请列表加载失败", error);
      throw error;
    }
  };

  /**
   * 查询群聊列表
   * @throws 查询失败时抛出错误
   */
  const loadGroups = async (): Promise<void> => {
    const ownerId = getOwnerId.value;
    if (!ownerId) return;

    try {
      const newList = await api.GetGroups({ userId: ownerId });

      // 服务端 groups() 返回全量快照：只有「真正的数组」才是权威集合，据此对账——
      // upsert 现存群 + 删除本地多余群（退群/解散/被踢的被动方也能即时消失；空数组则清空）。
      // null/undefined 属响应异常，必须跳过：若先 ?? [] 再判断，会把异常当成“无群”而删光本地全部群。
      if (!Array.isArray(newList)) {
        logger.debug("friends", "群列表响应非数组，跳过");
        return;
      }

      const rows = toGroupEntities(newList);
      if (rows.length > 0) {
        await invoke("group_upsert_batch", { ownerId, groups: rows });
      }

      const serverIds = new Set(rows.map((r: any) => String(r.groupId)));
      const local = (await invoke<any[]>("group_list", { ownerId })) ?? [];
      const staleIds = local
        .map((g: any) => String(g.groupId))
        .filter((id: string) => id && !serverIds.has(id));
      for (const id of staleIds) {
        await invoke("group_delete", { ownerId, groupId: id });
      }

      logger.info("friends", "群列表加载完成", { count: rows.length, removed: staleIds.length });
    } catch (error) {
      logger.error("friends", "群列表加载失败", error);
      throw error;
    } finally {
      groups.value = (await invoke<any[]>("group_list", { ownerId })) ?? [];
    }
  };

  /**
   * 查询联系人列表
   * @throws 查询失败时抛出错误
   */
  const loadContacts = async (): Promise<void> => {
    const ownerId = getOwnerId.value;
    if (!ownerId) return;

    try {
      const last = await invoke<{ sequence?: number } | null>("friend_last", { ownerId });
      const sequence = last?.sequence ?? 0;

      const newList =
        (await api.GetContacts({
          userId: ownerId,
          sequence,
        })) ?? [];

      if (!Array.isArray(newList) || newList.length === 0) {
        logger.prettyDebug("friends", "联系人列表无更新");
        return;
      }

      const rows = toFriendEntities(ownerId, newList);
      await invoke("friend_upsert_batch", { ownerId, friends: rows });
      logger.prettyInfo("friends", "联系人列表加载完成", { count: rows.length });
    } catch (error) {
      logger.prettyError("friends", "联系人列表加载失败", error);
      throw error;
    } finally {
      contacts.value = (await invoke<any[]>("friend_list", { ownerId })) ?? [];
    }
  };

  /**
   * 搜索联系人信息
   * @param keyword 关键词
   * @returns 搜索结果
   */
  const handleSearchFriendInfo = async (keyword: string) => {
    return (
      (await api.SearchContactInfoList({ keyword })) || []
    );
  };

  /**
   * 获取联系人详细信息
   * @param toId 对方ID
   * @returns 联系人信息
   */
  const handleGetContactInfo = async (toId: string) => {
    return (
      (await api.GetContactInfo({
        fromId: getOwnerId.value,
        toId
      })) || {}
    );
  };

  /**
   * 修改好友备注
   */
  const updateFriendRemark = async (friendId: string, remark: string) => {
    // 空串=清空备注（服务端契约：null/空白都视为清空）。不能因为 next 为空就 return——
    // 那样「清空备注」会被静默丢弃，请求根本发不出去。
    const next = String(remark ?? "").trim();
    if (!friendId) return;
    if (next.length > MAX_REMARK_LEN) throw new Error('REMARK_TOO_LONG');

    const entry = shipInfo.value && String(shipInfo.value.friendId) === String(friendId)
      ? shipInfo.value
      : contacts.value?.find?.((c: any) => String(c?.friendId) === String(friendId));
    const current = String(entry?.remark ?? "").trim();
    if (current === next) return;

    await api.UpdateFriendRemark({ fromId: getOwnerId.value, toId: friendId, remark: next });

    const stored = next || undefined;
    await promiseTry(async () => {
      const idx = contacts.value.findIndex((c: any) => String(c?.friendId) === String(friendId));
      if (idx !== -1) contacts.value[idx].remark = stored;
      if (shipInfo.value && String(shipInfo.value.friendId) === String(friendId)) shipInfo.value.remark = stored;
    }).catch(() => undefined);

    // 会话标题按显示口径回落：清空备注后应显示对方昵称，而不是留下空标题
    await chatMessageStore.handleUpdateChatMeta(
      { toId: friendId, chatType: MessageType.SINGLE_MESSAGE.code },
      { name: resolveFriendName({ remark: stored, name: entry?.name, friendId }) }
    );

    await promiseTry(() => {
      globalEventBus.emit(Events.FRIEND_REMARK_UPDATED as any, { friendId, remark: stored } as any);
    }).catch(() => undefined);

    await promiseTry(async () => {
      await invoke("friend_update", { ownerId: getOwnerId.value, friendId, patch: { remark: next } });
    }).catch(() => undefined);
  };

  /**
   * 更新群组信息（群名称/公告）
   */

  // 返回 store 实例的所有属性和方法
  /**
   * 重置好友/群/新朋友内存态（登出 / 切号 / 强制下线时调用）。
   * 只清内存，防止旧账号联系人污染新账号；下次登录由 loadContacts/loadGroups 重新拉取。
   */
  const reset = () => {
    contacts.value = [];
    groups.value = [];
    newFriends.value = [];
    shipInfo.value = {};
    type.value = "contacts";
  };

  return {
    // 状态
    contacts,
    groups,
    shipInfo,
    newFriends,
    type,
    ignore,

    // Getters
    getTotalNewFriends,
    getOwnerId,

    // Actions
    reset,
    handleAddContact,
    handleApproveContact,
    handleDeleteContact,
    loadNewFriends,
    loadGroups,
    loadContacts,
    handleSearchFriendInfo,
    handleGetContactInfo,
    updateFriendRemark
  };
}, {
  persist: [
    {
      key: `${StoresEnum.FRIENDS}_local`,
      paths: ["ignore"],
      storage: localStorage
    },
    {
      key: `${StoresEnum.FRIENDS}_session`,
      paths: [],
      storage: sessionStorage
    }
  ]
});
