import api from "@/api/index";
import { Events, isTextType, MessageContentType, MessageType, StoresEnum } from "@/constants";
import type { PageResult } from "@/database";
import { useMappers } from "@/database";
import type Chats from "@/database/entity/Chats";
import {
  groupEntityFromCanonical,
  messageBodyTextForFts,
  singleEntityFromCanonical,
} from "@/database/sync/toEntity";
import { useChatInput } from "@/hooks/useChatInput";
import useCrypto from "@/hooks/useCrypto";
import { globalEventBus } from "@/hooks/useEventBus";
import { useFile } from "@/hooks/useFile";
import { useIdleTaskExecutor } from "@/hooks/useIdleTaskExecutor";
import { logger } from "@/hooks/useLogger";
import { useWebSocketWorker } from "@/hooks/useWebSocketWorker";
import { useWsRequest } from "@/hooks/useWsRequest";
import type { IMessage, IMessageAction, IMessagePart, IMGroupMessage, IMSingleMessage, RecallMessageBody } from "@/models";
import type { CanonicalMessageBody, ChatMessage, ForwardRecord, MessageSendStatus, NormalizeChat } from "@/models/chatMessage";
import { normalizeMessage, serializeMessageBody } from "@/models/chatMessage";
import type { IMessageEnvelope } from "@/types/ws";
import { toApiIdString } from "@/utils/apiIds";
import { buildChatSessionPayload } from "@/utils/chatCommand";
import { safeExecute } from "@/utils/ExceptionHandler";
import { compressImage } from "@/utils/imageCompress";
import { buildRecallActionPayload } from "@/utils/messageRecall";
import { upsertOrderedWindowed } from "@/utils/messageList";
import { storage } from "@/utils/Storage";
import { defineStore } from "pinia";
import { computed, reactive, ref } from "vue";
import { useChatStore } from "./chat";
import { useGroupStore } from "./group";
import { useSearchStore } from "./search";
import { useUserStore } from "./user";

let fileEventBound = false;

// ==================== 类型定义 ====================

interface MessageState {
  messageList: ChatMessage[];
  historyList: ChatMessage[];
  currentUrls: string[];
  loading: boolean;
  error: string | null;
}

// ==================== Store 定义 ====================

export const useMessageStore = defineStore(StoresEnum.MESSAGE, () => {
  // ==================== 依赖 ====================
  const { singleMessageMapper, groupMessageMapper, chatsMapper } = useMappers();
  const userStore = useUserStore();
  const chatStore = useChatStore();
  const groupStore = useGroupStore();
  const searchStore = useSearchStore();
  const { buildMessagePreview } = useChatInput();
  const { addTask } = useIdleTaskExecutor({ maxWorkTimePerIdle: 12 });
  const { md5 } = useCrypto();
  const { downloadFile, previewFile, openLocalPath, autoDownloadFile } = useFile();
  const { send: wsSend } = useWebSocketWorker();
  const wsRequest = useWsRequest();

  // ==================== 状态 ====================
  const state = reactive<MessageState>({
    messageList: [],
    historyList: [],
    currentUrls: [],
    loading: false,
    error: null
  });

  const page = reactive({ num: 1, size: 20, total: 0 });

  /**
   * 定位信号：由搜索等场景发起「跳转并高亮某条命中消息」的请求。
   * 消息列表视图（MessageView，持有虚拟滚动实例）监听该信号，负责按需加载历史、
   * 用 scrollToItem 定位并高亮。每次请求 token 变化以便重复定位同一条也能触发。
   */
  const locateTarget = ref<{ messageId: string; token: number } | null>(null);
  const requestLocate = (messageId: string | number) => {
    const id = String(messageId ?? "").trim();
    if (!id) return;
    locateTarget.value = { messageId: id, token: Date.now() + Math.random() };
  };

  // ==================== 核心工具 ====================
  const ownerId = computed(() => userStore.userId || storage.get("userId"));
  const isSingle = (chat?: Chats | null) => chat?.chatType === MessageType.SINGLE_MESSAGE.code;
  const mapper = (type: number) => type === MessageType.SINGLE_MESSAGE.code ? singleMessageMapper : groupMessageMapper;

  // ==================== 内部工具 ====================
  const exec = <T>(fn: () => Promise<T>, opts?: { op?: string; fallback?: T }) =>
    safeExecute(fn, { operation: opts?.op, fallback: opts?.fallback, silent: !opts?.op });

  type FileActionPayload = { message: ChatMessage; body?: Record<string, any> };

  /** 规范化所需上下文（本人资料 + 群成员查询） */
  const buildNormalizeCtx = () => ({
    ownerId: ownerId.value,
    self: { name: userStore.userInfo?.name, avatar: userStore.userInfo?.avatar },
    getMember: (fromId: string) => {
      const member = groupStore.getMember(fromId);
      return member ? { name: member.name, avatar: member.avatar } : undefined;
    },
  });

  /** 统一规范化：本地 DB 行 / 实时 IMessage → ChatMessage（消息体统一为对象） */
  const normalize = (raw: Record<string, unknown> | IMessage, chat?: Chats | null): ChatMessage =>
    normalizeMessage(raw as Record<string, unknown>, chat as NormalizeChat | null | undefined, buildNormalizeCtx());

  /** 批量规范化：ctx 只构建一次（含 getMember 闭包），避免每行都新建上下文对象 */
  const normalizeMany = (rows: Record<string, unknown>[], chat?: Chats | null): ChatMessage[] => {
    const ctx = buildNormalizeCtx();
    const target = chat as NormalizeChat | null | undefined;
    return rows.map(row => normalizeMessage(row, target, ctx));
  };

  /**
   * 构建消息发送参数
   */
  const buildPayload = (content: any, chat: Chats, contentType: number, meta: any = {}) => {
    const messageBody = { ...content };
    if (meta.replyMessage) messageBody.replyMessage = meta.replyMessage;
    if (meta.mentionedUserIds?.length) messageBody.mentionedUserIds = [...new Set(meta.mentionedUserIds)];
    if (meta.mentionAll) messageBody.mentionAll = meta.mentionAll;

    return {
      fromId: ownerId.value,
      // denorm 发送者展示信息随消息下发（对标主流 IM），接收端优先采用，兼容退群/注销成员
      senderNickname: userStore.userInfo?.name,
      senderAvatar: userStore.userInfo?.avatar,
      messageBody,
      messageTempId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      messageTime: Date.now(),
      messageContentType: contentType,
      messageType: chat?.chatType,
      [isSingle(chat) ? "toId" : "groupId"]: chat?.toId || ""
    };
  };

  /**
   * 规范消息 → DB 记录
   * 群消息与群操作(GROUP_OPERATION 信封 1005，但语义属群，带 groupId)都落群消息表。
   */
  const toRecord = (msg: ChatMessage) =>
    Number(msg.messageType) === MessageType.GROUP_MESSAGE.code
      || Number(msg.messageType) === MessageType.GROUP_OPERATION.code
      || msg.groupId != null
      ? groupEntityFromCanonical(msg)
      : singleEntityFromCanonical(msg);

  // ==================== 消息操作 ====================
  const resetMessages = () => {
    state.messageList = [];
    state.historyList = [];
    state.currentUrls = [];
    Object.assign(page, { num: 1, total: 0 });
  };

  const FILE_CONTENT_TYPE: Record<string, number> = {
    image: MessageContentType.IMAGE.code,
    video: MessageContentType.VIDEO.code,
    file: MessageContentType.FILE.code,
  };

  const fileSuffixOf = (name?: string | null, type?: string | null) => {
    const fromName = String(name || "").split(".").pop();
    if (fromName && fromName !== name) return fromName.toLowerCase();
    const fromType = String(type || "").split("/").pop();
    return fromType && fromType !== type ? fromType.toLowerCase() : "";
  };

  const normalizeUploadedBody = (raw: Record<string, any>, file: File) => {
    const name = raw.name || raw.fileName || file.name;
    const path = raw.path || raw.url || raw.downloadUrl || "";
    if (!path) {
      throw new Error("文件上传失败：服务端未返回文件地址");
    }
    return {
      name,
      size: raw.size ?? raw.fileSize ?? file.size,
      type: raw.type || file.type || "",
      suffix: raw.suffix || fileSuffixOf(name, raw.type || file.type),
      path,
      thumbnailPath: raw.thumbnailPath || raw.thumbPath || path,
    };
  };

  const sendOnePart = async (part: IMessagePart, chat: Chats): Promise<void> => {
    if (part.type === "text") {
      const payload = buildPayload(
        { text: part.content },
        chat,
        MessageContentType.TEXT.code,
        {
          replyMessage: part.replyMessage,
          mentionedUserIds: part.mentionedUserIds ?? [],
          mentionAll: part.mentionAll,
        }
      );
      await exec(() => send(payload, chat), { op: "sendText" });
      return;
    }

    if (part.type === "sticker") {
      // 随体带上 url/name，接收端可直接渲染，免每条消息一次 GetEmojiInfo
      const stickerBody: Record<string, unknown> = { id: part.content };
      if (part.url) stickerBody.url = part.url;
      if (part.name) stickerBody.name = part.name;
      const payload = buildPayload(stickerBody, chat, MessageContentType.STICKER.code, {});
      await exec(() => send(payload, chat), { op: "sendText" });
      return;
    }


    if (part.file && FILE_CONTENT_TYPE[part.type] != null) {
      await exec(
        () => uploadAndSend(part.file!, chat, FILE_CONTENT_TYPE[part.type], part.replyMessage),
        { op: "sendFile" }
      );
    }
  };

  /**
 * 给任意好友/群组发送消息
 */
  const sendMessageToSomeone = async (parts: IMessagePart[], chats: Chats[]) => {
    if (!parts?.length || !chats?.length) return;
    const allChatPromises = chats.map(chat =>
      Promise.all(parts.map(part => sendOnePart(part, chat)))
    );
    await Promise.all(allChatPromises);
  };

  const sendMessage = async (parts: IMessagePart[]) => {
    const chat = chatStore.currentChat;
    if (!parts?.length || !chat) return;
    await Promise.all(parts.map(p => sendOnePart(p, chat)));
  };

  /**
   * 提取可转发的消息体：保留内容字段，剔除回复/@/撤回等上下文元数据。
   * 转发媒体时复用已上传资源地址，避免二次上传、保证全类型保真。
   */
  const FORWARDABLE_BODY_KEYS: (keyof CanonicalMessageBody)[] =
    ["text", "path", "thumbnailPath", "name", "size", "type", "duration", "suffix", "id", "parts", "title", "records"];

  const pickForwardableBody = (body?: CanonicalMessageBody | null): CanonicalMessageBody => {
    const src = body ?? {};
    const out: CanonicalMessageBody = {};
    for (const k of FORWARDABLE_BODY_KEYS) {
      if (src[k] != null) (out as Record<string, unknown>)[k] = src[k];
    }
    return out;
  };

  /**
   * 转发消息（全类型保真）。
   * @param messages 源消息（canonical）
   * @param chats 目标会话
   * @param opts.merge 合并为一张「聊天记录」卡片(FORWARD)；否则逐条转发
   * @param opts.title 合并卡片标题（由调用方按 i18n 生成）
   * @param opts.leaveWord 附言（作为一条文本随后发送）
   */
  const forwardMessages = async (
    messages: ChatMessage[],
    chats: Chats[],
    opts: { merge?: boolean; title?: string; leaveWord?: string } = {}
  ): Promise<void> => {
    if (!messages?.length || !chats?.length) return;

    const sendLeaveWord = async (chat: Chats) => {
      const word = opts.leaveWord?.trim();
      if (!word) return;
      const payload = buildPayload({ text: word }, chat, MessageContentType.TEXT.code, {});
      await exec(() => send(payload, chat), { op: "forwardLeaveWord" });
    };

    if (opts.merge) {
      const records: ForwardRecord[] = messages.map(m => ({
        fromId: String(m.fromId ?? ""),
        name: m.name,
        messageContentType: m.messageContentType,
        messageBody: pickForwardableBody(m.messageBody),
        messageTime: m.messageTime,
      }));
      for (const chat of chats) {
        const payload = buildPayload(
          { title: opts.title || "聊天记录", records },
          chat,
          MessageContentType.FORWARD.code,
          {}
        );
        await exec(() => send(payload, chat), { op: "forwardMerge" });
        await sendLeaveWord(chat);
      }
      return;
    }

    // 逐条转发：每条按其内容类型重建 payload（复用地址，不重新上传）
    for (const chat of chats) {
      for (const m of messages) {
        const payload = buildPayload(pickForwardableBody(m.messageBody), chat, m.messageContentType, {});
        await exec(() => send(payload, chat), { op: "forwardOne" });
      }
      await sendLeaveWord(chat);
    }
  };

  /**
   * 发送消息到服务端（WebSocket 上行），并立即在本地列表插入乐观占位。
   *
   * 上行封装为 IMessageWrap 信封：{ code, requestId, deviceType, data:<消息体> }。
   * - fromId 由服务端按鉴权身份填充（客户端 data 里的 fromId 会被覆盖，防伪造）。
   * - requestId 由客户端生成（复用 messageTempId），服务端受理后回送 ACK_RESP(301) 关联；
   *   连接断开时消息进入 worker 发送缓冲、重连后补发；超时或业务失败则 reject 上抛供 UI 提示。
   *
   * 占位条目的生命周期：sending → 收到 ACK_RESP 转 sent → 收到自己的下行回包时，
   * 由 upsertOrderedWindowed 按 messageTempId 认领并替换为带真实 messageId/sequence 的消息。
   * 失败（业务 SEND_FAILED / 回执超时）则标记 failed，可经 resendMessage 重发。
   */
  const send = async (payload: any, chat: Chats) => {
    const requestId: string = payload?.messageTempId
      || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const code = isSingle(chat)
      ? MessageType.SINGLE_MESSAGE.code
      : MessageType.GROUP_MESSAGE.code;

    // messageTempId 同时是 requestId 与占位认领键，必须随消息上行：缺失时服务端会回填
    // messageTempId=messageId，回包便认领不到本地占位，占位将永远停在 sending。
    const outgoing = { ...payload, messageTempId: requestId };

    const pending = wsRequest.track(requestId);
    const envelope: IMessageEnvelope = {
      code,
      requestId,
      deviceType: import.meta.env.VITE_DEVICE_TYPE,
      data: withStringIds(outgoing),
    };
    insertOptimisticMessage(outgoing, chat, code, requestId);
    wsSend(envelope);
    try {
      const result = await pending;
      markSendStatus(requestId, "sent");
      return result;
    } catch (err) {
      markSendStatus(requestId, "failed");
      throw err;
    }
  };

  /**
   * 乐观插入：消息一提交就以占位条目出现在列表里，不等服务端回包，发送方立刻看到自己的消息。
   *
   * 占位只进内存列表、不落库——它的 messageId 是临时值（复用 messageTempId 保证列表 key 唯一），
   * 落库会与随后到达的真实回包产生两行。真实消息由 handleCreateMessage 正常持久化。
   * 只有发往当前会话的消息才需要占位（其余会话未渲染，回包时自会落库）。
   */
  const insertOptimisticMessage = (payload: any, chat: Chats, code: number, tempId: string) => {
    if (!chat || String(chat.toId ?? "") !== String(chatStore.currentChat?.toId ?? "")) return;
    insertIntoMessageList(normalize({
      ...payload,
      messageId: tempId,
      messageTempId: tempId,
      messageType: code,
      sequence: 0,
      readStatus: 0,
      sendStatus: "sending",
    }, chat));
  };

  /**
   * 推进占位条目的发送态。
   *
   * 仅当条目仍是占位（messageId 未被真实回包替换）时才改写：下行回包可能早于 ACK_RESP 到达，
   * 此时消息确已送达，迟到的回执超时不得把它改回 failed。
   */
  const markSendStatus = (tempId: string, status: MessageSendStatus) => {
    const idx = state.messageList.findIndex(m => m.messageTempId === tempId);
    if (idx === -1) return;
    const current = state.messageList[idx];
    if (current.messageId !== tempId) return;
    state.messageList[idx] = { ...current, sendStatus: status };
  };

  /**
   * 重发一条失败的占位消息。沿用原 messageTempId，占位认领语义不变。
   *
   * 注意这是 at-least-once：若上次失败其实是「已入队但回执丢失」，重发会在服务端产生第二条消息
   * （服务端按 messageId 幂等，而 messageId 由服务端生成）。因此只在用户显式点击时调用。
   */
  const resendMessage = async (messageTempId: string) => {
    const chat = chatStore.currentChat;
    if (!chat || !messageTempId) return;
    const idx = state.messageList.findIndex(
      m => m.messageTempId === messageTempId && m.sendStatus === "failed"
    );
    if (idx === -1) return;
    const [failed] = state.messageList.splice(idx, 1);
    const payload = {
      ...buildPayload(failed.messageBody, chat, failed.messageContentType, {}),
      messageTempId,
    };
    await exec(() => send(payload, chat), { op: "resendMessage" });
  };

  /**
   * 恢复本会话消息列表（sessionStorage）后调用：进程重启后 sending 的在途请求已不存在，
   * 其占位永远等不到回执，统一降级为 failed 供用户重发。
   */
  const recoverPendingSends = () => {
    for (let i = 0; i < state.messageList.length; i++) {
      const m = state.messageList[i];
      if (m.sendStatus === "sending") {
        state.messageList[i] = { ...m, sendStatus: "failed" };
      }
    }
  };

  /**
   * 出站消息体 ID 强制字符串化：proto 编码时字符串走 string_value、数字走 number_value(double)，
   * 后者会让 >2^53 的雪花 ID 丢精度（服务端收到 "10003.0" 之类）。故 toId/groupId/fromId
   * 及 @ 用户 ID 一律以字符串出站。fromId 服务端会按鉴权覆盖，此处一并规范仅为一致。
   */
  const withStringIds = (payload: any): any => {
    if (!payload || typeof payload !== "object") return payload;
    const data = { ...payload };
    for (const key of ["fromId", "toId", "groupId"]) {
      if (data[key] != null && data[key] !== "") data[key] = toApiIdString(data[key]) ?? data[key];
    }
    if (Array.isArray(data.messageBody?.mentionedUserIds)) {
      data.messageBody = {
        ...data.messageBody,
        mentionedUserIds: data.messageBody.mentionedUserIds.map((u: any) => toApiIdString(u) ?? u),
      };
    }
    return data;
  };

  const uploadAndSend = async (file: File, chat: Chats, contentType: number, replyMessage?: any) => {
    // 图片发送前压缩（离主线程、原生编码；不适用/失败自动回退原图）
    if (contentType === MessageContentType.IMAGE.code) {
      file = await compressImage(file);
    }
    const md5Str = String(await md5(file));
    const formData = new FormData();
    formData.append("file", file);

    const uploadRes: any =
      contentType === MessageContentType.IMAGE.code
        ? await api.UploadImage(md5Str, formData)
        : await api.UploadFile(md5Str, formData);
    if (!uploadRes || typeof uploadRes !== "object") {
      throw new Error("文件上传失败：服务端未返回文件信息");
    }

    const body = normalizeUploadedBody({ ...uploadRes }, file);
    logger.info("message", "[上传] 文件上传完成，准备发送媒体消息", {
      contentType,
      uploadRes,
      body,
    });
    const payload = buildPayload(body, chat, contentType, { replyMessage });
    await send(payload, chat);
    return uploadRes;
  };

  let loadingMore = false;
  const loadMore = async (): Promise<boolean> => {
    if (loadingMore) return false;
    const chat = chatStore.currentChat;
    if (!chat) return false;
    loadingMore = true;
    try {
      if (!page.total) await getMessageCount();
      if (page.num * page.size >= page.total) return false;
      const beforeLength = state.messageList.length;
      page.num++;
      await getMessages(chat);
      return state.messageList.length > beforeLength;
    } finally {
      loadingMore = false;
    }
  };

  const getMessages = async (chat?: Chats | null) => {
    if (!chat) return;
    if (!page.total) await getMessageCount();
    const offset = (page.num - 1) * page.size;
    const msgs = await exec(() => mapper(chat.chatType).findMessage(ownerId.value, chat.toId, offset, page.size), { fallback: [] }) || [];
    const normalized = normalizeMany(msgs as Record<string, unknown>[], chat);
    // 就地前插，避免每次翻页整体重建数组带来的 GC 抖动
    if (normalized.length) state.messageList.unshift(...normalized);
  };

  const getMessageCount = async () => {
    const chat = chatStore.currentChat;
    if (!chat) return;
    page.total = await exec(() => mapper(chat.chatType).findMessageCount(chat.ownerId || chat.toId, chat.toId), { fallback: 0 }) || 0;
  };

  /** 活跃会话内存中保留的最大消息条数（超出裁剪最旧，可从 DB 再拉；对齐主流 IM 滑动窗口） */
  const MAX_IN_MEMORY_MESSAGES = 600;

  /**
   * 写入一条收到的消息：更新当前会话列表并落库。
   * 列表更新走去重 + 按 sequence 有序插入 + 内存窗口化，保证乱序/重发不产生重复或错序。
   */
  const createMessage = (targetId: string | number, message: IMessage, messageType: number) => {
    // 只规范化一次，列表展示与落库共用同一份 ChatMessage
    const normalized = normalize(message, chatStore.currentChat);
    const isCurrent = String(targetId) === String(chatStore.currentChat?.toId);
    logger.info("message", "[接收] createMessage", {
      targetId,
      currentToId: chatStore.currentChat?.toId,
      isCurrent,
      messageId: normalized.messageId,
      contentType: normalized.messageContentType,
      text: normalized.messageBody?.text,
    });
    if (isCurrent) {
      insertIntoMessageList(normalized);
      logger.info("message", "[列表] 已插入内存消息列表", {
        messageId: normalized.messageId,
        listLen: state.messageList.length,
      });
    }
    persistMessage(normalized, messageType);
  };

  /** 幂等有序插入 + 内存窗口裁剪（纯逻辑见 utils/messageList，便于单测） */
  const insertIntoMessageList = (msg: ChatMessage) => {
    upsertOrderedWindowed(state.messageList, msg, MAX_IN_MEMORY_MESSAGES);
  };

  /**
   * 将规范消息持久化到 DB 并更新 FTS（仅文本）
   */
  const persistMessage = (message: ChatMessage, messageType: number) => {
    const record = toRecord(message);
    const m = mapper(messageType);
    logger.info("message", "[入库] 准备写入消息", {
      messageId: record.messageId,
      messageType,
      contentType: record.messageContentType,
      fromId: record.fromId,
      toId: (record as { toId?: string }).toId,
      groupId: (record as { groupId?: string }).groupId,
      messageBody: record.messageBody,
    });
    addTask(async () => {
      // 普通表入库：用 insertOrUpdate（幂等 upsert），与 FTS 一致——实时消息可能因
      // 断线重连/离线补发被重复投递，plain INSERT 会因 messageId 主键冲突整条失败。
      try {
        await m.insertOrUpdate(record);
        logger.info("message", "[入库] 普通表写入完成", { messageId: record.messageId });
      } catch (err) {
        logger.error("message", "[入库] 普通表写入失败", {
          messageId: record.messageId,
          messageType,
          errMessage: (err as Error)?.message ?? String(err),
          errStack: (err as Error)?.stack,
          record,
        });
      }
      // FTS 入库：独立 try/catch
      try {
        const contentType = Number(message.messageContentType);
        const ftsText =
          message.messageBody?.text ??
          messageBodyTextForFts(record.messageBody as string);
        if (isTextType(contentType) && ftsText) {
          await m.insertOrUpdateFTS({ ...record, messageBody: ftsText });
          logger.info("message", "[入库] FTS 写入完成", { messageId: record.messageId });
        }
      } catch (err) {
        logger.error("message", "[入库] FTS 写入失败", {
          messageId: record.messageId,
          errMessage: (err as Error)?.message ?? String(err),
        });
      }
    });
  };

  const recallMessage = async (message: IMSingleMessage | IMGroupMessage, opts: { reason?: string; recallTime?: number } = {}) => {
    if (!message?.messageId) return { ok: false, msg: "invalid message" };

    let payload: ReturnType<typeof buildRecallActionPayload>;
    try {
      payload = buildRecallActionPayload(message, ownerId.value, chatStore.currentChat, opts);
    } catch (err) {
      const msg = (err as Error)?.message ?? "invalid recall target";
      logger.warn("message", "撤回消息参数不完整", { messageId: message.messageId, msg });
      return { ok: false, msg };
    }

    const result = await exec(() => api.RecallMessage({ action: payload }), { op: "recallMessage" });
    if (result !== undefined) logger.debug("message", "消息已撤回", result);
  };

  /**
   * 处理撤回消息
   */
  const handleRecall = async (data: IMessageAction) => {
    const messageBody = data.messageBody as RecallMessageBody;
    const messageId = String(messageBody?.messageId ?? "");
    if (!messageId) return;
    const chatType = Number(messageBody.chatType ?? MessageType.SINGLE_MESSAGE.code);
    const m = mapper(chatType);

    // 撤回态用内容类型标识（见 isRecalledMessage）；展示名由消息自身的 isOwner/name 派生。
    const recallBody: CanonicalMessageBody = {
      operatorId: messageBody.operatorId ?? "",
      recallTime: messageBody.recallTime ?? Date.now(),
      reason: messageBody.reason ?? "",
    };

    const idx = state.messageList.findIndex(msg => String(msg.messageId) === messageId);
    if (idx !== -1) {
      const existing = state.messageList[idx];
      // 仅发送方本地保留原文供「重新编辑」；接收方不保留(隐私)。仅对纯文本消息有意义。
      if (existing?.isOwner && existing?.messageContentType === MessageContentType.TEXT.code) {
        const original = existing?.messageBody?.text;
        if (typeof original === "string" && original.length > 0) {
          recallBody.reeditText = original;
        }
      }
      state.messageList[idx] = {
        ...existing,
        messageBody: recallBody,
        messageContentType: MessageContentType.RECALL_MESSAGE.code,
      };
    }

    addTask(async () => {
      await m.updateById(messageId, {
        messageBody: serializeMessageBody(recallBody),
        messageContentType: MessageContentType.RECALL_MESSAGE.code,
      });
      await m.deleteFTSById(messageId);
    });
  };

  const searchUrls = async (msg: { messageType: number; fromId?: string; groupId?: string; toId?: string }) => {
    state.currentUrls = await exec(() => mapper(msg.messageType).findMessageUrl(msg.fromId || msg.groupId, msg.toId), { fallback: [] }) || [];
  };

  /**
   * 搜索当前会话的历史消息
   */
  const searchHistory = async (pageInfo: PageResult<any>, searchStr?: string | string[]): Promise<{ list: any[]; total: number }> => {
    const chat = chatStore.currentChat;
    if (!chat?.toId) return { list: [], total: 0 };

    const chatContext = {
      toId: chat.toId,
      chatType: chat.chatType,
      name: chat.name,
      avatar: chat.avatar
    };

    const memberMap = new Map(groupStore.getMembersExcludeSelf.map(m => [m.userId, m]));
    const userContext = {
      ownerId: ownerId.value,
      userInfo: userStore.userInfo ?? {},
      groupMembers: memberMap
    };

    return searchStore.searchChatHistory(chatContext, userContext, pageInfo, searchStr);
  };

  const updateMessage = (message: Pick<ChatMessage, "messageId" | "messageType">, update: Partial<ChatMessage>) => {
    // DB 需要 messageBody 为 JSON 字符串；内存保持对象形态。
    const dbUpdate: Record<string, unknown> = { ...update };
    if (update.messageBody !== undefined) dbUpdate.messageBody = serializeMessageBody(update.messageBody);
    mapper(message.messageType).updateById(message.messageId, dbUpdate);
    const idx = state.messageList.findIndex(m => m.messageId === message.messageId);
    if (idx !== -1) state.messageList[idx] = { ...state.messageList[idx], ...update };
  };

  const resolveFilePayload = (payload?: FileActionPayload) => {
    const message = payload?.message;
    const body = payload?.body ?? {};
    return { message, body: { ...body } };
  };

  const updateFileMessage = (message: ChatMessage, body: CanonicalMessageBody) => {
    if (!message?.messageId) return;
    updateMessage(message, { messageBody: body });
  };

  const handleFileOpen = async (payload: FileActionPayload) => {
    const { message, body } = resolveFilePayload(payload);
    if (!message) return;
    if (body.name && body.path) {
      const localPath = await previewFile(body.name, body.path, body.local);
      if (localPath && localPath !== body.local) {
        updateFileMessage(message, { ...body, local: localPath });
      }
      return;
    }
    if (body.name && body.local) {
      const localPath = await previewFile(body.name, "", body.local);
      if (!localPath) {
        updateFileMessage(message, { ...body, local: null });
      }
    }
  };

  const handleFilePreview = async (payload: FileActionPayload) => {
    const { message, body } = resolveFilePayload(payload);
    if (body.name && body.path) {
      const localPath = await previewFile(body.name, body.path, body.local);
      if (message && localPath && localPath !== body.local) {
        updateFileMessage(message, { ...body, local: localPath });
      }
      return;
    }
    if (message && body.name && body.local) {
      const localPath = await previewFile(body.name, "", body.local);
      if (!localPath) {
        updateFileMessage(message, { ...body, local: null });
      }
    }
  };

  const handleFileDownload = async (payload: FileActionPayload) => {
    const { message, body } = resolveFilePayload(payload);
    if (!message || !body.name || !body.path) return;
    const localPath = await downloadFile(body.name, body.path);
    if (localPath) {
      updateFileMessage(message, { ...body, local: localPath });
    }
  };

  const handleFileOpenPath = async (payload: FileActionPayload) => {
    const { body } = resolveFilePayload(payload);
    if (body.local) {
      await openLocalPath(body.local);
    }
  };

  const handleFileAutoDownload = async (payload: FileActionPayload) => {
    const { message, body } = resolveFilePayload(payload);
    if (!message || body.local || !body.name || !body.path) return;
    const size = Number(body.size);
    if (!Number.isFinite(size)) return;
    const localPath = await autoDownloadFile(body.name, body.path, size);
    if (localPath) {
      updateFileMessage(message, { ...body, local: localPath });
    }
  };

  if (!fileEventBound) {
    fileEventBound = true;
    globalEventBus.on(Events.MESSAGE_FILE_OPEN, handleFileOpen);
    globalEventBus.on(Events.MESSAGE_FILE_PREVIEW, handleFilePreview);
    globalEventBus.on(Events.MESSAGE_FILE_DOWNLOAD, handleFileDownload);
    globalEventBus.on(Events.MESSAGE_FILE_OPEN_PATH, handleFileOpenPath);
    globalEventBus.on(Events.MESSAGE_FILE_AUTO_DOWNLOAD, handleFileAutoDownload);
  }

  const clearMessages = async (chat: Chats) => {
    const synced = await exec(
      () => api.ClearChat(buildChatSessionPayload(chat, ownerId.value)),
      { op: "clearChatHistory" }
    );
    if (synced === null) return;

    if (!isSingle(chat)) {
      await groupMessageMapper.clearChatHistory(String(chat.toId), String(ownerId.value));
    } else {
      await singleMessageMapper.deleteByFormIdAndToId(String(ownerId.value), String(chat.toId));
      await singleMessageMapper.deleteByFormIdAndToIdVirtual(String(ownerId.value), String(chat.toId));
    }

    const idx = chatStore.chatList.findIndex(c => c.chatId === chat.chatId);
    if (idx !== -1) {
      chatStore.chatList[idx].message = "";
      chatStore.chatList[idx].unread = 0;
      chatStore.chatList[idx].messageTime = Date.now();
    }
    if (chatStore.currentChat?.chatId === chat.chatId) {
      Object.assign(chatStore.currentChat, { message: "", unread: 0 });
    }

    resetMessages();
    await getMessages(chat);
  };

  /**
   * 清空本地全部聊天记录（单聊 + 群聊，含 FTS5 索引），并重置会话预览与当前消息列表。
   *
   * 仅清理本地缓存，不会向服务端发起删除；下次拉取历史时可重新同步。
   * @returns 是否清理成功
   */
  const clearAllMessages = async (): Promise<boolean> => {
    const ok = await exec(
      async () => {
        // 1. 清空消息实体表与 FTS5 索引表（truncateTable 已重写为同时清理索引）
        await singleMessageMapper.truncateTable();
        await groupMessageMapper.truncateTable();

        // 2. 清空会话列表的消息预览与未读数（保留会话本身）
        await chatsMapper.clearAllPreviews();

        // 3. 同步内存中的会话状态
        chatStore.chatList.forEach(chat => {
          chat.message = "";
          chat.unread = 0;
        });
        if (chatStore.currentChat) {
          chatStore.currentChat.message = "";
          chatStore.currentChat.unread = 0;
        }

        // 4. 重置当前打开会话的消息视图
        resetMessages();
        return true;
      },
      { op: "clearAllChatHistory" }
    );
    return ok === true;
  };

  const deleteMessage = async (message: any) => {
    const idx = state.messageList.findIndex(m => m.messageId === message.messageId);
    if (idx !== -1) state.messageList.splice(idx, 1);

    const m = mapper(message.messageType);
    addTask(async () => {
      await m.deleteById(message.messageId);
      await m.deleteFTSById(message.messageId);
    });
  };

  // ==================== 导出 ====================
  return {
    // 状态
    state, page,
    messageList: computed({ get: () => state.messageList, set: v => { state.messageList = v; } }),
    historyMessageList: computed({ get: () => state.historyList, set: v => { state.historyList = v; } }),
    currentUrls: computed({ get: () => state.currentUrls, set: v => { state.currentUrls = v; } }),
    loading: computed({ get: () => state.loading, set: v => { state.loading = v; } }),
    error: computed({ get: () => state.error, set: v => { state.error = v; } }),

    // 计算属性
    remainingQuantity: computed(() => Math.max(0, page.total - page.num * page.size)),
    getOwnerId: ownerId,

    // 状态管理
    setLoading: (v: boolean) => { state.loading = v; },
    setError: (e: string | null) => { state.error = e; if (e) logger.error("message", e); },

    // 消息操作
    handleResetMessage: resetMessages,
    handleSendMessage: sendMessage,
    handleSendMessageToSomeone: sendMessageToSomeone,
    handleResendMessage: resendMessage,
    handleRecoverPendingSends: recoverPendingSends,
    sendSingle: send,
    uploadAndSendFile: uploadAndSend,
    handleMoreMessage: loadMore,
    locateTarget,
    handleRequestLocate: requestLocate,
    handleGetMessageList: getMessages,
    handleGetMessageCount: getMessageCount,
    handleCreateMessage: createMessage,
    handleInsertToDatabase: persistMessage,
    handleSendRecallMessage: recallMessage,
    handleReCallMessage: handleRecall,
    handleForwardMessages: forwardMessages,
    handleSearchMessageUrl: searchUrls,
    handleHistoryMessage: searchHistory,
    handleUpdateMessage: updateMessage,
    handleClearMessage: clearMessages,
    handleClearAllMessage: clearAllMessages,
    handleDeleteMessageFromList: deleteMessage,

    // 工具
    isSingleChat: isSingle,
    getMapperByType: mapper,
    buildFormPayload: buildPayload,
    toDbRecord: toRecord,
    normalizeMessageForUI: normalize,
    findMessageIndex: (id: string | number) => state.messageList.findIndex(m => String(m.messageId) === String(id)),
    chooseByIMessageType: (type: number) => ({ mapper: mapper(type), isSingle: type === MessageType.SINGLE_MESSAGE.code }),
    buildPreviewFromMessage: buildMessagePreview,
  };
}, {
  persist: [
    { key: `${StoresEnum.MESSAGE}_session_message`, paths: ["state.messageList"], storage: sessionStorage }
  ]
});
