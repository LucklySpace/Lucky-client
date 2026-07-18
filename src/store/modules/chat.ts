import { resolveDeviceType } from "@/utils/deviceType";
import { invoke } from "@tauri-apps/api/core";
import { pickPreviewText } from "@/utils/messagePreview";
import api from "@/api/index";
import { Events, MessageContentType, MessageType, StoresEnum } from "@/constants";
import { DatabaseManager } from "@/database/orm/core/DatabaseManager";
import type Chats from "@/database/entity/Chats";
import { toEpochMillisOrUndefined } from "@/database/sync/toEntity";
import { AudioEnum, useAudioPlayer } from "@/hooks/useAudioPlayer";
import { useChatInput } from "@/hooks/useChatInput";
import { globalEventBus } from "@/hooks/useEventBus";
import { useWsClient } from "@/netcore/useWsClient";
import { useIdleTaskExecutor } from "@/hooks/useIdleTaskExecutor";
import { draftManager } from "@/hooks/useInputEditor";
import { logger } from "@/hooks/useLogger";
import type { IMessage, IMGroupMessage, IMSingleMessage } from "@/models";
import type { ChatSessionResponse } from "@/types/chat";
import { buildChatSessionPayload, hydrateSessionIdCache, ingestChatSession } from "@/utils/chatCommand";
import { safeExecute } from "@/utils/ExceptionHandler";
import { storage } from "@/utils/Storage";
import { ShowMainWindow } from "@/windows/main";
import { CreateRecordWindow } from "@/windows/record";
import { CreateScreenWindow } from "@/windows/screen";
import { defineStore } from "pinia";
import { computed, reactive } from "vue";
import { useGroupStore } from "./group";
import { useMessageStore } from "./message";
import { useSettingStore } from "./setting";
import { useUserStore } from "./user";

// ==================== 类型定义 ====================

interface ChatState {
  chatList: Chats[];
  currentChat: Chats | null;
  isShowDetail: boolean;
  ignoreList: string[];
  loading: boolean;
  error: string | null;
}

// ==================== Store 定义 ====================

export const useChatStore = defineStore(StoresEnum.CHAT, () => {
  // ==================== 依赖 ====================
  // 会话读写全走 Rust 数据核（chat_* 命令）。
  const userStore = useUserStore();
  const settingStore = useSettingStore();
  const {
    buildMessagePreview,
    buildDraftMessagePreview,
    findChatIndex
  } = useChatInput();
  const { addTask } = useIdleTaskExecutor({ maxWorkTimePerIdle: 12 });
  const { play } = useAudioPlayer();

  // ==================== 状态 ====================
  const state = reactive<ChatState>({
    chatList: [],
    currentChat: null,
    isShowDetail: false,
    ignoreList: [],
    loading: false,
    error: null
  });

  // 群组 Store（延迟初始化避免循环依赖）
  let _groupStore: ReturnType<typeof useGroupStore> | null = null;
  const getGroupStore = () => {
    if (!_groupStore) _groupStore = useGroupStore();
    return _groupStore;
  };
  let _messageStore: ReturnType<typeof useMessageStore> | null = null;
  const getMessageStore = () => {
    if (!_messageStore) _messageStore = useMessageStore();
    return _messageStore;
  };

  // ==================== 核心工具 ====================
  const ownerId = computed(() => userStore.userId || storage.get("userId"));
  const isSingle = (chat?: Chats | null) => chat?.chatType === MessageType.SINGLE_MESSAGE.code;
  // 会话查找索引（按 toId/chatId → 会话对象），惰性重建。
  // 指纹 = (数组引用, 长度)：push / splice / 整体替换都会改变指纹从而自动失效；
  // 纯就地更新（不改成员）与排序不影响成员，索引保持有效。广播洪峰下（大量既有会话来消息、
  // 成员不变）索引只建一次，单条消息的会话查找从 O(M) 线性降为 O(1)，是「会话越多越卡」的关键解药。
  let _index: { arr: Chats[]; len: number; byToId: Map<string, Chats>; byChatId: Map<string, Chats> } | null = null;
  const ensureIndex = () => {
    const arr = state.chatList;
    if (_index && _index.arr === arr && _index.len === arr.length) return _index;
    const byToId = new Map<string, Chats>();
    const byChatId = new Map<string, Chats>();
    for (const c of arr) {
      const t = String(c.toId);
      if (!byToId.has(t)) byToId.set(t, c); // first-wins，对齐原 Array.find 语义
      byChatId.set(String(c.chatId), c);
    }
    _index = { arr, len: arr.length, byToId, byChatId };
    return _index;
  };

  const findChatByToId = (toId: any) => ensureIndex().byToId.get(String(toId));
  const findChatObjById = (id: any) => ensureIndex().byChatId.get(String(id));
  const findIdx = (id: any) => findChatIndex(state.chatList, id);
  const sameId = (left: unknown, right: unknown) => left != null && right != null && String(left) === String(right);

  const isCurrentChat = (chat?: Chats | null) => {
    const current = state.currentChat;
    if (!chat || !current) return false;
    if (sameId(chat.chatId, current.chatId)) return true;
    return sameId(chat.toId, current.toId) && Number(chat.chatType) === Number(current.chatType);
  };

  const isMessageFromSelf = (message?: IMessage | null) => {
    if (!message?.fromId) return false;
    return sameId(message.fromId, ownerId.value);
  };

  // ==================== 正在输入（typing） ====================
  // 瞬时状态，不落库不入 state 持久层：键为 chatId，对端持续输入不断续期，停手 TYPING_EXPIRY 后消失。
  const typingByChat = reactive<Record<string, boolean>>({});
  const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let lastTypingSentAt = 0;
  /** 发送节流窗口（ms），须小于 TYPING_EXPIRY 以保证对端指示不闪断。 */
  const TYPING_THROTTLE = 3000;
  /** 对端指示存活时长（ms），超时未再收到则自动消失。 */
  const TYPING_EXPIRY = 5000;

  /** 打字时调用：节流后经 WS 上行转发给对端（仅单聊）。尽力而为——不落库、不做 ACK。 */
  const sendTyping = () => {
    const chat = state.currentChat;
    if (!chat || !isSingle(chat)) return;
    const now = Date.now();
    if (now - lastTypingSentAt < TYPING_THROTTLE) return;
    lastTypingSentAt = now;
    try {
      useWsClient().send({
        code: MessageType.MESSAGE_OPERATION.code,
        requestId: `typing-${ownerId.value}-${now}`,
        deviceType: resolveDeviceType(),
        data: {
          fromId: ownerId.value,
          toId: chat.toId,
          messageType: MessageType.MESSAGE_OPERATION.code,
          messageContentType: MessageContentType.TYPING.code,
          messageBody: { typing: true }
        }
      });
    } catch (err) {
      logger.warn("chat", "发送正在输入失败", err);
    }
  };

  /** 收到对端 typing：定位与该发送者的单聊会话，置位并（重）启过期定时器。 */
  const applyRemoteTyping = (data: any) => {
    const fromId = data?.fromId != null ? String(data.fromId) : "";
    if (!fromId) return;
    const chat = findChatByToId(fromId);
    if (!chat || !isSingle(chat)) return;
    const key = String(chat.chatId);
    typingByChat[key] = true;
    const prev = typingTimers.get(key);
    if (prev) clearTimeout(prev);
    typingTimers.set(key, setTimeout(() => {
      delete typingByChat[key];
      typingTimers.delete(key);
    }, TYPING_EXPIRY));
  };

  // ==================== 计算属性 ====================
  const getters = {
    currentName: computed(() => state.currentChat?.name || ""),
    currentType: computed(() => state.currentChat?.chatType),
    totalUnread: computed(() => state.chatList.reduce((s, c) => c.isMute === 0 ? s + (c.unread || 0) : s, 0)),
    isGroup: computed(() => state.currentChat?.chatType === MessageType.GROUP_MESSAGE.code),
    unreadChats: computed(() => state.chatList.filter(c => c.unread > 0)),
    /** 群成员（排除自己），委托给 groupStore */
    membersExcludeSelf: computed(() => getGroupStore().getMembersExcludeSelf),
    /** 群成员 Map，委托给 groupStore */
    groupMembers: computed(() => getGroupStore().members)
  };

  // ==================== 内部工具 ====================
  const exec = <T>(fn: () => Promise<T>, opts?: { op?: string; fallback?: T }) =>
    safeExecute(fn, { operation: opts?.op, fallback: opts?.fallback, silent: !opts?.op });

  const sortList = () => {
    state.chatList.sort((a, b) => (b.isTop || 0) - (a.isTop || 0) || (b.messageTime || 0) - (a.messageTime || 0));
  };

  // 合并排序：把「每条消息一次整表排序」的 O(K·M·logM) 压成「每帧一次」。
  // 消息洪峰下，未读/预览随 updateWithMsg 就地即时更新，仅列表「顺序」延到下一帧统一排一次——
  // 与浏览器重绘节拍对齐，视觉无感却消灭了主要卡顿源。用户主动操作路径仍走同步 sortList()。
  let _sortHandle: number | null = null;
  const scheduleSort = () => {
    if (_sortHandle != null) return;
    const run = () => { _sortHandle = null; sortList(); };
    _sortHandle = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(run)
      : (setTimeout(run, 16) as unknown as number);
  };
  const cancelScheduledSort = () => {
    if (_sortHandle == null) return;
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(_sortHandle);
    clearTimeout(_sortHandle as unknown as ReturnType<typeof setTimeout>);
    _sortHandle = null;
  };

  const upsert = (chat: Partial<Chats> & { chatId?: any }): Chats | null => {
    if (!chat?.chatId) return null;
    const existing = findChatObjById(chat.chatId);
    if (existing) {
      Object.assign(existing, chat);
      return existing;
    }
    state.chatList.push(chat as Chats);
    return chat as Chats;
  };

  const persist = (chat: Partial<Chats>) => {
    if (!chat?.chatId) return;
    addTask(() => invoke("chat_upsert", { ownerId: ownerId.value, chat }));
  };

  const emitChange = () => {
    if (state.currentChat) {
      globalEventBus.emit(Events.CHAT_CHANGED, {
        chatId: state.currentChat.chatId,
        toId: state.currentChat.toId,
        chatType: state.currentChat.chatType,
        name: state.currentChat.name,
        notification: (state.currentChat as any)?.notification
      });
    }
  };

  const updateChatMeta = async (
    target: { chatId?: string | number; toId?: string | number; chatType?: number },
    patch: Partial<Pick<Chats, "name" | "avatar" | "notification">>
  ): Promise<boolean> => {
    const idx = state.chatList.findIndex(chat => {
      if (target.chatId != null && sameId(chat.chatId, target.chatId)) return true;
      return target.toId != null
        && sameId(chat.toId, target.toId)
        && (target.chatType == null || Number(chat.chatType) === Number(target.chatType));
    });
    const chat = idx >= 0 ? state.chatList[idx] : null;
    const chatId = chat?.chatId ?? target.chatId;
    if (!chatId) return false;

    if (chat) Object.assign(chat, patch);
    if (state.currentChat && (sameId(state.currentChat.chatId, chatId)
      || (target.toId != null && sameId(state.currentChat.toId, target.toId)
        && (target.chatType == null || Number(state.currentChat.chatType) === Number(target.chatType))))) {
      Object.assign(state.currentChat, patch);
    }

    await invoke("chat_update", { ownerId: ownerId.value, chatId, patch });
    emitChange();
    return true;
  };


  /**
   * 构建消息预览（实时计算）
   */
  const buildPreview = (msg?: IMessage) => {
    if (!msg) return null;
    try {
      // buildMessagePreview 已按「@我 / @所有人」生成红色 badge，正文里的 @ 名字保持纯文本；
      // 不再对所有 @ 名字全量标红（原 textReplaceMention 会误标非本人/非@全体的提及）
      return buildMessagePreview(msg, { currentUserId: ownerId.value, highlightClass: "mention-highlight", asHtml: true });
    } catch { return null; }
  };


  // ==================== 会话操作 ====================
  const initChat = async () => {
    if (state.chatList.length) return;
    // 防御：未登录 / 数据库未就绪时直接跳过，避免 mapper 触发
    // "Database connection denied: require login and userId" 的用户可见报错。
    if (!DatabaseManager.isReady()) return;
    state.loading = true;
    const data = await exec(() => invoke<Chats[]>("chat_list", { ownerId: ownerId.value }), { op: "initChat" });
    if (Array.isArray(data) && data.length) {
      state.chatList = data;
      hydrateSessionIdCache(data);
    }
    state.loading = false;
  };

  /**
   * 重置会话内存态（登出 / 切号 / 强制下线时调用）。
   * 只清内存，不动本地库（库已按 users/{userId} 物理隔离）。清空后 initChat 的
   * `chatList.length` 短路失效，新账号才能从自己的库重新水合，杜绝旧号会话残留。
   */
  const reset = () => {
    state.chatList = [];
    state.currentChat = null;
    state.isShowDetail = false;
    state.ignoreList = [];
    state.loading = false;
    state.error = null;
    cancelScheduledSort();
    _index = null;
    countedMessageIds.clear();
    getGroupStore().reset();
  };

  const changeChat = async (chatOrId: Chats | string | number | null) => {
    saveDraft();
    if (!chatOrId) { state.currentChat = null; return; }

    const id = typeof chatOrId === "object" ? chatOrId.chatId : chatOrId;
    const idx = findIdx(id);
    let chat: Chats | null = null;

    if (idx === -1) {
      if (typeof chatOrId === "object") {
        chat = upsert(chatOrId);
      } else {
        state.currentChat = null;
        state.error = "会话不存在";
        return;
      }
    } else {
      chat = state.chatList[idx];
      // 预览统一以纯文本(originalText)存储，直接采用 DB 值，无需再反解高亮
      const dbChat = await exec(() => invoke<Chats | null>("chat_get", { ownerId: ownerId.value, chatId: chat!.chatId }));
      if (dbChat) chat.message = dbChat.message ?? "";
      sortList();
    }

    getMessageStore().handleResetMessage();
    state.currentChat = chat;

    // 群聊：加载群成员
    if (getters.isGroup.value && chat) {
      const groupStore = getGroupStore();
      await groupStore.loadMembers(String(chat.toId));
    }
    emitChange();
    await getMessageStore().handleGetMessageList(chat);
  };

  const changeChatByTarget = async (target: Record<string, any>, chatType: number) => {
    const targetId = target.friendId ?? target.groupId;
    const existIdx = state.chatList.findIndex(c => c.toId === targetId && c.chatType === chatType);

    if (existIdx !== -1) {
      await updateRead(state.chatList[existIdx], 0);
      state.currentChat = state.chatList[existIdx];
    } else {
      state.loading = true;
      const res = await exec(
        () => api.CreateChat({ ownerId: ownerId.value, toId: targetId, chatType }),
        { op: "createChat" }
      ) as ChatSessionResponse | null;
      if (res) {
        ingestChatSession(res);
        const chatRow = res as unknown as Chats;
        updateWithMsg(chatRow);
        upsert(chatRow);
        sortList();
        state.currentChat = chatRow;
      }
      state.loading = false;
    }
    emitChange();
  };

  const updateRead = async (chat: Chats, unread = 0) => {
    const idx = findIdx(chat?.chatId);
    if (idx === -1) return;
    // 本地已读即读到当前最新序列：记录 readSeq（单调不回退）供多端一致；未读直接清零（真实计数模型）
    const readSeq = Math.max(Number(state.chatList[idx].readSeq) || 0, Number(chat.sequence) || 0);
    state.chatList[idx].unread = unread;
    state.chatList[idx].readSeq = readSeq;
    addTask(() => {
      invoke("chat_update", { ownerId: ownerId.value, chatId: chat.chatId, patch: { unread, readSeq } });
      api.ReadChat({
        ownerId: ownerId.value,
        toId: chat.toId,
        chatType: chat.chatType,
        sequence: chat.sequence,
      });
    });
  };

  /**
   * 多端已读同步：收到服务端 READ_CURSOR_UPDATED 广播（本人任一设备已读）后，
   * 更新对应会话的已读游标与未读并落库，使各端红点一致清除。
   * 已读游标单调不回退；未读以<b>服务端为权威</b>（后端收到消息时真实计数 +1、已读时清零），
   * 不再用 max(0, sequence - readSeq) 减法——序号本地化(block-size>1)会产生序号空洞、减法会虚高未读。
   */
  const applyReadCursor = (
    payload: { toId?: string | number; chatType?: number; readSeq?: number; unread?: number } | null
  ) => {
    if (!payload || payload.toId == null) return;
    const chatType = payload.chatType != null ? Number(payload.chatType) : null;
    const idx = state.chatList.findIndex(
      c => String(c.toId) === String(payload.toId) && (chatType == null || c.chatType === chatType)
    );
    if (idx === -1) return;
    const chat = state.chatList[idx];
    const nextReadSeq = Math.max(Number(chat.readSeq) || 0, Number(payload.readSeq) || 0);
    // 采用服务端广播的权威未读；缺省（旧服务端未带 unread）时，一次已读广播即视为清零
    const unread = Math.max(0, Number(payload.unread) || 0);
    chat.readSeq = nextReadSeq;
    chat.unread = unread;
    addTask(() => invoke("chat_update", { ownerId: ownerId.value, chatId: chat.chatId, patch: { unread, readSeq: nextReadSeq } }));
  };

  /** 从消息中解析会话 toId（私聊取对方 ID，群聊取群 ID） */
  const getToIdFromMessage = (msg: IMessage): string | number | null => {
    if (!msg) return null;
    const myId = String(ownerId.value);
    const single = msg as IMSingleMessage;
    const group = msg as IMGroupMessage;
    if (group.groupId != null) return group.groupId;
    return String(single.fromId) === myId ? single.toId : single.fromId;
  };

  const createOrUpdate = async (message: IMessage | undefined, existingChat: Chats | null) => {
    let chat = existingChat;
    if (chat) {
      triggerNotify(chat, message);
      // O(1) 命中既有会话对象（既有会话直接就地更新，缺失则视为新建并 upsert）
      const existing = findChatObjById(chat.chatId);
      updateWithMsg(existing ?? chat, message, !existing);
      if (!existing) upsert(chat);
    } else if (message) {
      const toId = getToIdFromMessage(message);
      if (toId != null) {
        const chatType = (message as IMGroupMessage).groupId != null
          ? MessageType.GROUP_MESSAGE.code
          : MessageType.SINGLE_MESSAGE.code;
        const created = await exec(
          () => api.CreateChat({ ownerId: ownerId.value, toId, chatType }),
          { op: "createChat" }
        ) as ChatSessionResponse | null;
        if (created) {
          ingestChatSession(created);
          chat = created as unknown as Chats;
          triggerNotify(chat, message);
          updateWithMsg(chat, message, true);
          upsert(chat);
        }
      }
    }
    if (chat) scheduleSort();
    state.loading = false;
  };

  // 未读计数去重：记住近期已计数的 messageId。断线重连/离线补发/后端重投会让同一条消息到达多次，
  // 消息列表与 DB 按 messageId 幂等去重，但未读是独立计数器——若不去重会被「翻倍」。有界防增长，登出清空。
  const countedMessageIds = new Set<string>();
  const COUNTED_CAP = 1000;
  const claimUnreadOnce = (id: string): boolean => {
    if (!id) return true; // 无 id 无法去重，视为新消息照常计数
    if (countedMessageIds.has(id)) return false; // 已计过 → 不再 +1
    countedMessageIds.add(id);
    if (countedMessageIds.size > COUNTED_CAP) {
      const it = countedMessageIds.values();
      for (let i = 0; i < COUNTED_CAP / 5; i++) {
        const next = it.next();
        if (next.done) break;
        countedMessageIds.delete(next.value);
      }
    }
    return true;
  };

  const updateWithMsg = (chat: Chats, message?: IMessage, isNew = false) => {
    if (!chat) return;
    const now = Date.now();

    if (!message) {
      Object.assign(chat, { message: "", messageTime: now, sequence: now, unread: 0 });
      persist({ ...chat, message: "" });
      return;
    }

    // 存智能预览 HTML（buildMessagePreview 产出：仅 @我/@所有人 带红 badge，正文纯文本转义）
    // title/aria 由 ItemView 用 stripHtml 派生纯文本；Chats 的 FTS 只索引 name，存 HTML 不影响检索
    const preview = buildPreview(message);
    const text = preview?.html ?? pickPreviewText(preview);
    const isCurrent = String(chat.toId) === String(state.currentChat?.toId);
    const isSelf = String(message.fromId) === String(ownerId.value);

    // 只有非当前会话、非新建会话、非自己发、且该 messageId 未计过，才 +1 未读（去重防翻倍）
    if (!isCurrent && !isNew && !isSelf && claimUnreadOnce(String(message.messageId ?? ""))) {
      chat.unread = (chat.unread || 0) + 1;
    }

    chat.message = text;
    // 校验时间戳，避免误把雪花 ID/非法值写进 messageTime（会导致会话列表时间显示「未知」）
    chat.messageTime = toEpochMillisOrUndefined(message.messageTime) ?? now;
    chat.sequence = message.sequence || now;
    persist({ ...chat, message: text });
  };

  const deleteChat = async (chat: Chats) => {
    const idx = findIdx(chat?.chatId);
    if (idx !== -1) {
      addTask(() => invoke("chat_delete", { ownerId: ownerId.value, chatId: chat.chatId }));
      state.chatList.splice(idx, 1);
    }

    if (state.currentChat?.chatId === chat?.chatId) {
      state.currentChat = null;
      getMessageStore().handleResetMessage();
      getGroupStore().reset();
    }
    draftManager.clear(chat?.chatId);
  };

  const togglePin = async (chat: Chats) => {
    const idx = findIdx(chat?.chatId);
    if (idx === -1) return;
    const prev = state.chatList[idx].isTop;
    const isTop = prev === 1 ? 0 : 1;
    state.chatList[idx].isTop = isTop;
    const ok = await exec(
      () => api.UpdateChat(buildChatSessionPayload(chat, ownerId.value, { isTop })),
      { op: "updateChatTop" }
    );
    if (ok === null || ok === undefined) {
      state.chatList[idx].isTop = prev;
      return;
    }
    if (typeof ok === "object" && ok !== null && "isTop" in ok) {
      state.chatList[idx].isTop = Number((ok as ChatSessionResponse).isTop ?? isTop);
      ingestChatSession(ok as ChatSessionResponse);
    }
    await invoke("chat_update", { ownerId: ownerId.value, chatId: chat.chatId, patch: { isTop: state.chatList[idx].isTop } });
    sortList();
  };

  const toggleMute = async (chat: Chats) => {
    const idx = findIdx(chat?.chatId);
    if (idx === -1) return;
    const prev = state.chatList[idx].isMute;
    const isMute = prev === 1 ? 0 : 1;
    state.chatList[idx].isMute = isMute;
    const ok = await exec(
      () => api.UpdateChat(buildChatSessionPayload(chat, ownerId.value, { isMute })),
      { op: "updateChatMute" }
    );
    if (ok === null || ok === undefined) {
      state.chatList[idx].isMute = prev;
      return;
    }
    if (typeof ok === "object" && ok !== null && "isMute" in ok) {
      state.chatList[idx].isMute = Number((ok as ChatSessionResponse).isMute ?? isMute);
      ingestChatSession(ok as ChatSessionResponse);
    }
    await invoke("chat_update", { ownerId: ownerId.value, chatId: chat.chatId, patch: { isMute: state.chatList[idx].isMute } });
    sortList();
  };

  const ignoreAll = () => {
    getters.unreadChats.value.forEach(c => {
      const id = String(c.chatId);
      if (!state.ignoreList.includes(id)) state.ignoreList.push(id);
    });
  };

  const jumpToChat = () => state.currentChat && exec(ShowMainWindow);
  const getChat = (id: any) => state.chatList.find(c => c.chatId === id);
  const toggleDetail = () => { state.isShowDetail = !state.isShowDetail; };

  // ==================== 草稿 ====================
  const setDraft = (chatId: string | number, html: string) => draftManager.set(chatId, html);
  const getDraft = (chatId: string | number) => draftManager.get(chatId);
  const clearDraft = (chatId: string | number) => draftManager.clear(chatId);
  const hasDraft = (chatId: string | number) => draftManager.has(chatId);

  const saveDraft = () => {
    const chatId = state.currentChat?.chatId;
    if (!chatId) return;
    const html = getDraft(chatId);
    if (!html) return;
    const preview = buildDraftMessagePreview(String(chatId), html);
    if (preview) upsert({ chatId, message: preview, messageTime: Date.now() } as any);
  };

  // ==================== 工具 ====================
  const showScreenshot = () => CreateScreenWindow(screen.availWidth, screen.availHeight);
  const showRecord = () => CreateRecordWindow(screen.availWidth, screen.availHeight);
  const triggerNotify = (chat: Chats, message?: IMessage) => {
    if (!message || !settingStore.notification.message || chat.isMute !== 0) return;
    if (isMessageFromSelf(message) || isCurrentChat(chat)) return;
    play(AudioEnum.MESSAGE_ALERT);
  };

  // ==================== 导出 ====================
  return {
    // 状态
    state,
    chatList: computed({ get: () => state.chatList, set: v => { state.chatList = v; } }),
    currentChat: computed({ get: () => state.currentChat, set: v => { state.currentChat = v; } }),
    currentChatGroupMemberMap: computed({ get: () => getGroupStore().members, set: v => { getGroupStore().members = v; } }),
    isShowDetail: computed({ get: () => state.isShowDetail, set: v => { state.isShowDetail = v; } }),
    ignoreAllList: computed({ get: () => state.ignoreList, set: v => { state.ignoreList = v; } }),
    groupInfo: computed({ get: () => getGroupStore().info, set: v => { getGroupStore().info = v; } }),
    loading: computed({ get: () => state.loading, set: v => { state.loading = v; } }),
    error: computed({ get: () => state.error, set: v => { state.error = v; } }),
    chatDraftMap: computed(() => draftManager.getAll()),

    // 计算属性
    getCurrentName: getters.currentName,
    getCurrentType: getters.currentType,
    getTotalUnread: getters.totalUnread,
    getChatIsGroup: getters.isGroup,
    getHaveMessageChat: getters.unreadChats,
    getCurrentGroupMembersExcludeSelf: getters.membersExcludeSelf,
    getOwnerId: ownerId,
    getChatById: computed(() => (id: string | number) => state.chatList.find(c => c.chatId === id) ?? null),
    getChatByToId: findChatByToId,
    getShowDetailBtn: computed(() => !!state.currentChat),
    getShowDetail: computed(() => state.isShowDetail),
    /** 当前会话对端是否正在输入 */
    getCurrentTyping: computed(() => !!(state.currentChat && typingByChat[String(state.currentChat.chatId)])),

    // 正在输入
    sendTyping,
    handleApplyTyping: applyRemoteTyping,

    // 状态管理
    setLoading: (v: boolean) => { state.loading = v; },
    setError: (e: string | null) => { state.error = e; if (e) logger.error("chat", e); },

    // 会话操作
    handleInitChat: initChat,
    reset,
    handleChangeCurrentChat: changeChat,
    handleChangeCurrentChatByTarget: changeChatByTarget,
    handleUpdateChatMeta: updateChatMeta,
    handleUpdateReadStatus: updateRead,
    handleApplyReadCursor: applyReadCursor,
    handleCreateOrUpdateChat: createOrUpdate,
    handleUpdateChatWithMessage: updateWithMsg,
    handleDeleteChat: deleteChat,
    handlePinChat: togglePin,
    handleMuteChat: toggleMute,
    handleSortChatList: sortList,
    handleIgnoreAll: ignoreAll,
    handleJumpToChat: jumpToChat,
    handleGetChat: getChat,
    handleChatDetail: toggleDetail,
    upsertChat: upsert,
    persistPreviewToDb: persist,
    buildPreviewFromMessage: buildPreview,
    fetchChatFromServer: (ownerId: string | number, sessionId: string | number) =>
      exec(
        () => api.GetChat({ ownerId, sessionId }),
        { op: "fetchChat" }
      ) as Promise<Chats | null>,
    triggerNotification: triggerNotify,

    // 草稿
    setDraft, getDraft, clearDraft, hasDraft, saveDraftAsPreview: saveDraft,

    getGroupStore,

    // 工具
    handleShowScreenshot: showScreenshot,
    handleShowRecord: showRecord,
    isSingleChat: isSingle
  };
}, {
  persist: [
    { key: `${StoresEnum.CHAT}_local`, paths: ["state.ignoreList"], storage: localStorage },
    { key: `${StoresEnum.CHAT}_session_chat`, paths: ["state.chatList", "state.currentChat"], storage: sessionStorage }
  ],
  sync: { paths: ["state.chatList"], targetWindows: [StoresEnum.NOTIFY], sourceWindow: StoresEnum.MAIN }
});
