import { resolveDeviceType } from "@/utils/deviceType";
import { invoke } from "@tauri-apps/api/core";
import api from "@/api/index";
import { Events, MessageContentType, MessageType, StoresEnum } from "@/constants";
import type { PageResult } from "@/database";
import type Chats from "@/database/entity/Chats";
import { useChatInput } from "@/hooks/useChatInput";
import useCrypto from "@/hooks/useCrypto";
import { globalEventBus } from "@/hooks/useEventBus";
import { useFile } from "@/hooks/useFile";
import { useIdleTaskExecutor } from "@/hooks/useIdleTaskExecutor";
import { logger } from "@/hooks/useLogger";
import { useWsClient } from "@/netcore/useWsClient";
import { useWsRequest } from "@/hooks/useWsRequest";
import type { IMessage, IMessageAction, IMessagePart, IMGroupMessage, IMSingleMessage, RecallMessageBody } from "@/models";
import type { CanonicalMessageBody, ChatMessage, ForwardRecord, MessageSendStatus, NormalizeChat } from "@/models/chatMessage";
import { hydrateStoredMessage, normalizeMessage, serializeMessageBody } from "@/models/chatMessage";
import type { IMessageEnvelope } from "@/types/ws";
import { toApiIdString } from "@/utils/apiIds";
import { buildChatSessionPayload } from "@/utils/chatCommand";
import { safeExecute } from "@/utils/ExceptionHandler";
import { compressImage } from "@/utils/imageCompress";
import { buildRecallActionPayload } from "@/utils/messageRecall";
import { resumableUploadFile } from "@/utils/resumableUpload";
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
  // 消息与会话读写全走 Rust 数据核，前端不再持有 mapper。
  const userStore = useUserStore();
  const chatStore = useChatStore();
  const groupStore = useGroupStore();
  const searchStore = useSearchStore();
  const { buildMessagePreview } = useChatInput();
  const { addTask } = useIdleTaskExecutor({ maxWorkTimePerIdle: 12 });
  const { md5 } = useCrypto();
  const { downloadFile, previewFile, openLocalPath, autoDownloadFile } = useFile();
  const { send: wsSend } = useWsClient();
  const wsRequest = useWsRequest();

  // ==================== 状态 ====================
  const state = reactive<MessageState>({
    messageList: [],
    historyList: [],
    currentUrls: [],
    loading: false,
    error: null
  });

  /** 每页拉取条数 */
  const PAGE_SIZE = 20;
  /** 是否还有更早的历史可上翻（游标分页：最后一页拉满即可能还有，故不需总数） */
  const hasMore = ref(false);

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
      // 原样透出三档名字，取舍交给 deriveSenderIdentity（与 Rust 读路径同口径）
      return member
        ? {
            name: member.name,
            avatar: member.avatar,
            groupNickname: member.groupNickname,
            friendRemark: member.friendRemark,
          }
        : undefined;
    },
  });

  /** 统一规范化：本地 DB 行 / 实时 IMessage → ChatMessage（消息体统一为对象） */
  const normalize = (raw: Record<string, unknown> | IMessage, chat?: Chats | null): ChatMessage =>
    normalizeMessage(raw as Record<string, unknown>, chat as NormalizeChat | null | undefined, buildNormalizeCtx());

  /** DB 行直取：Rust 已产出完全渲染就绪的 canonical（含 name/avatar），前端零派生 */
  const normalizeMany = (rows: Record<string, unknown>[]): ChatMessage[] =>
    rows.map(hydrateStoredMessage);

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

  // ==================== 消息操作 ====================
  const resetMessages = () => {
    state.messageList = [];
    state.historyList = [];
    state.currentUrls = [];
    hasMore.value = false;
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

  const normalizeUploadedBody = (raw: Record<string, any>, file: File): CanonicalMessageBody => {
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
        const body = pickForwardableBody(m.messageBody);
        if (m.messageContentType === MessageContentType.AUDIO.code) body.isRead = false;
        const payload = buildPayload(body, chat, m.messageContentType, {});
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
      deviceType: resolveDeviceType(),
      data: withStringIds(outgoing),
    };
    insertOptimisticMessage(outgoing, chat, code, requestId);
    try {
      await wsSend(envelope);
      const result = await pending;
      markSendStatus(requestId, "sent");
      return result;
    } catch (err) {
      // 原生队列拒绝时立即清理 tracker；否则它还会存活 15s 并制造迟到的未处理 rejection。
      wsRequest.reject(requestId, err instanceof Error ? err.message : "消息未进入 WebSocket 出站队列");
      void pending.catch(() => undefined);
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
   * 按 requestId 直接把占位消息置为失败并记录原因。
   *
   * 用于业务 SEND_FAILED(304)：connect 在消息进 MQ 时就回 ACK_RESP(301)，而 im-message 的业务校验
   * （敏感词拦截 / 禁言 / 拉黑）失败晚于 ACK，此时发送 Promise 已 resolve、reject 已空操作，
   * 必须由此路径直接落失败态，否则被拦截的消息会静默停在「已发送」。
   * 复用 {@link markSendStatus} 的守卫：仅当仍是未被下行回包认领的占位（messageId===tempId）才生效，
   * 已送达的消息忽略迟到失败信令。返回是否为「首次由非失败转失败」，供调用方去重提示（304 会因服务端重试重复下发）。
   */
  const markSendFailed = (tempId: string, reason?: string) => {
    const idx = state.messageList.findIndex(m => m.messageTempId === tempId);
    if (idx === -1) return false;
    const current = state.messageList[idx];
    if (current.messageId !== tempId) return false;
    const firstFailure = current.sendStatus !== "failed";
    state.messageList[idx] = { ...current, sendStatus: "failed", failReason: reason ?? current.failReason };
    return firstFailure;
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

    // 图片走单发媒体端点；其余（文件/视频等）走断点续传编排器：
    // 小文件内部仍单发（含秒传），大文件分片直传 + 断网/重启可续传。
    let uploadRes: any;
    if (contentType === MessageContentType.IMAGE.code) {
      const formData = new FormData();
      formData.append("file", file);
      uploadRes = await api.UploadImage(md5Str, formData);
    } else {
      uploadRes = await resumableUploadFile(file, md5Str, { contentType: file.type });
    }
    if (!uploadRes || typeof uploadRes !== "object") {
      throw new Error("文件上传失败：服务端未返回文件信息");
    }

    const body = normalizeUploadedBody({ ...uploadRes }, file);
    if (contentType === MessageContentType.AUDIO.code) {
      body.isRead = false;
    }
    logger.info("message", "[上传] 文件上传完成，准备发送媒体消息", {
      contentType,
      uploadRes,
      body,
    });
    const payload = buildPayload(body, chat, contentType, { replyMessage });
    await send(payload, chat);
    return uploadRes;
  };

  /**
   * 游标分页拉一页：`cursor` 为「当前最早一条」，取严格早于它的最新 PAGE_SIZE 条（null=最新一页）。
   * 由 Rust `message_page` 以 `sequence` 游标查询——sequence 会话内唯一且是顺序的唯一真相，本身即严格全序；
   * 与内存列表（`upsertOrderedWindowed` 亦按 sequence）同口径，翻上来的历史不会与实时消息错位。
   *
   * 游标的 sequence 缺失/为 0 时取 0（→ `sequence < 0` 空结果 → hasMore=false）。
   * **不能**回退成 null：那等于「再拉最新一页」，会重复前插并让 loadMore 空转。
   */
  const fetchPage = async (chat: Chats, cursor: ChatMessage | null): Promise<ChatMessage[]> => {
    const rows = await exec(() => invoke<Record<string, unknown>[]>("message_page", {
      ownerId: ownerId.value,
      peer: String(chat.toId),
      chatType: chat.chatType,
      beforeSequence: cursor ? (Number(cursor.sequence) || 0) : null,
      size: PAGE_SIZE,
      // 本人展示名/头像：本人态存 storage 非 SQLite，透传给 Rust 补 name/avatar（本人消息）
      selfName: userStore.userInfo?.name ?? "",
      selfAvatar: userStore.userInfo?.avatar ?? "",
    }), { fallback: [] }) || [];
    return normalizeMany(rows);
  };

  /** 首屏加载（会话打开）：拉最新一页。 */
  const getMessages = async (chat?: Chats | null) => {
    if (!chat) return;
    const rows = await fetchPage(chat, null);
    // reset 后列表为空；前插保住加载期间可能已到达的实时消息
    if (rows.length) state.messageList.unshift(...rows);
    hasMore.value = rows.length === PAGE_SIZE;
  };

  let loadingMore = false;
  /** 上翻加载更早历史：游标=当前最早一条，取更早一页前插。返回本次是否有新增。 */
  const loadMore = async (): Promise<boolean> => {
    if (loadingMore || !hasMore.value) return false;
    const chat = chatStore.currentChat;
    if (!chat) return false;
    const cursor = state.messageList[0] ?? null;
    loadingMore = true;
    try {
      const older = await fetchPage(chat, cursor);
      // 游标严格早于当前最早一条 → 与内存无重叠，直接前插（避免整表重建的 GC 抖动）
      if (older.length) state.messageList.unshift(...older);
      hasMore.value = older.length === PAGE_SIZE;
      return older.length > 0;
    } finally {
      loadingMore = false;
    }
  };

  /** 活跃会话内存中保留的最大消息条数（超出裁剪最旧，可从 DB 再拉；对齐主流 IM 滑动窗口） */
  const MAX_IN_MEMORY_MESSAGES = 600;

  /**
   * 收到一条消息：更新当前会话内存列表（去重 + 按 sequence 有序插入 + 内存窗口化）。
   * 落库由 Rust 数据核在 netcore 收帧时直落 canonical，前端不再落库。
   */
  const createMessage = (targetId: string | number, message: IMessage, _messageType: number) => {
    const normalized = normalize(message, chatStore.currentChat);
    const isCurrent = String(targetId) === String(chatStore.currentChat?.toId);
    if (isCurrent) {
      insertIntoMessageList(normalized);
    }
  };

  /** 幂等有序插入 + 内存窗口裁剪（纯逻辑见 utils/messageList，便于单测） */
  const insertIntoMessageList = (msg: ChatMessage) => {
    upsertOrderedWindowed(state.messageList, msg, MAX_IN_MEMORY_MESSAGES);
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

    // 落库+FTS 由 Rust 数据核处理：撤回把内容类型置为非文本，message_update 会同步删 FTS 索引
    addTask(async () => {
      await invoke("message_update", {
        ownerId: ownerId.value,
        chatType,
        messageId,
        patch: {
          messageBody: serializeMessageBody(recallBody),
          messageContentType: MessageContentType.RECALL_MESSAGE.code,
        },
      });
    });
  };

  const searchUrls = async (msg: { messageType: number; fromId?: string; groupId?: string; toId?: string }) => {
    const isSingleMsg = msg.messageType === MessageType.SINGLE_MESSAGE.code;
    const peer = isSingleMsg
      ? (String(msg.fromId) === ownerId.value ? msg.toId : msg.fromId)
      : msg.groupId;
    state.currentUrls = await exec(() => invoke<any[]>("message_media_urls", {
      ownerId: ownerId.value,
      chatType: msg.messageType,
      peer: String(peer ?? ""),
    }), { fallback: [] }) || [];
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
    invoke("message_update", {
      ownerId: ownerId.value,
      chatType: message.messageType,
      messageId: message.messageId,
      patch: dbUpdate,
    }).catch(e => logger.error("message", "更新消息失败", e));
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

    await invoke("message_clear_session", {
      ownerId: ownerId.value,
      chatType: chat.chatType,
      peer: String(chat.toId),
    });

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
        // 1. 清空消息实体表与 FTS5 索引（Rust 数据核，单聊+群聊）
        await invoke("message_clear_all", { ownerId: ownerId.value });

        // 2. 清空会话列表的消息预览与未读数（保留会话本身）
        await invoke("chat_clear_all_previews", { ownerId: ownerId.value });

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

    addTask(async () => {
      await invoke("message_delete", {
        ownerId: ownerId.value,
        chatType: message.messageType,
        messageId: message.messageId,
      });
    });
  };

  // ==================== 导出 ====================
  return {
    // 状态
    state,
    messageList: computed({ get: () => state.messageList, set: v => { state.messageList = v; } }),
    historyMessageList: computed({ get: () => state.historyList, set: v => { state.historyList = v; } }),
    currentUrls: computed({ get: () => state.currentUrls, set: v => { state.currentUrls = v; } }),
    loading: computed({ get: () => state.loading, set: v => { state.loading = v; } }),
    error: computed({ get: () => state.error, set: v => { state.error = v; } }),

    // 计算属性
    /** 是否还有更早历史可上翻（游标分页布尔，替代旧 remainingQuantity 计数） */
    hasMore: computed(() => hasMore.value),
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
    markSendFailed,
    sendSingle: send,
    uploadAndSendFile: uploadAndSend,
    handleMoreMessage: loadMore,
    locateTarget,
    handleRequestLocate: requestLocate,
    handleGetMessageList: getMessages,
    handleCreateMessage: createMessage,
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
    buildFormPayload: buildPayload,
    findMessageIndex: (id: string | number) => state.messageList.findIndex(m => String(m.messageId) === String(id)),
    buildPreviewFromMessage: buildMessagePreview,
  };
}, {
  persist: [
    { key: `${StoresEnum.MESSAGE}_session_message`, paths: ["state.messageList"], storage: sessionStorage }
  ]
});
