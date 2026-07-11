// ==================== 导入 ====================

// 常量和类型
import { Events, MessageType } from "@/constants";
import type { MessageRecordVo } from "@/types/apiVo";
import type { BusinessNotificationEvent } from "@/types/message";
import { sendNativeNotification } from "@/utils/nativeNotify";
import { ElNotification } from "element-plus";
import type { IMGroupMessage, IMSingleMessage } from "./models";
import { IMessage, IMessageAction } from "./models";

// 数据库
import { initDatabase, useMappers } from "@/database";
import { DatabaseManager } from "@/database/orm/core/DatabaseManager";

// Hooks
import { globalEventBus } from "@/hooks/useEventBus";
import { useIdleTaskExecutor } from "@/hooks/useIdleTaskExecutor";
import { initAllCache } from "@/hooks/useImageCache";
import { useTauriEvent } from "@/hooks/useTauriEvent";
import { useTray } from "@/hooks/useTray";
import { useWebSocketWorker } from "@/hooks/useWebSocketWorker";
import { wsRequestRegistry } from "@/hooks/useWsRequest";
import type { IMessageEnvelope } from "@/types/ws";
import { useGlobalShortcut } from "./hooks/useGlobalShortcut";

// i18n
import { getMessagePreviewText } from "@/utils/messagePreview";

// Store
import { useCallStore } from "@/store/modules/call";
import { useChatStore } from "@/store/modules/chat";
import { useFriendsStore } from "@/store/modules/friends";
import { useGroupStore } from "@/store/modules/group";
import { useMessageStore } from "@/store/modules/message";
import { useSettingStore } from "@/store/modules/setting";
import { useUserStore } from "@/store/modules/user";

// 工具
import { MessageQueue, Priority } from "@/utils/MessageQueue";
import ObjectUtils from "@/utils/ObjectUtils";

// 路由和窗口
import router from "@/router";
import { appIsMinimizedOrHidden, ShowMainWindow } from "@/windows/main";
import { calculateHideNotifyWindow, hideNotifyWindow, showOrCreateNotifyWindow } from "@/windows/notify";
import { CreateScreenWindow } from "@/windows/screen";

// API 和 Tauri
import api from "@/api/index";
import type Chats from "@/database/entity/Chats";
import {
  groupEntitiesFromHistory,
  messageBodyTextForFts,
  singleEntitiesFromHistory,
  toChatEntities,
} from "@/database/sync/toEntity";
import { hydrateSessionIdCache, ingestChatSessionList, resolveSessionId } from "@/utils/chatCommand";
import { boot, withBootTiming } from "@/utils/logMessage";
import { resolveBusinessNotificationRoute } from "@/utils/businessNotification";
import { toHistoryChatType } from "@/utils/messageCommand";
import { downloadDir } from "@tauri-apps/api/path";
import { exit } from "@tauri-apps/plugin-process";

// ==================== 工具函数 ====================

/** 安全调度空闲任务 */
const scheduleIdleTask = (fn: () => void, delay = 50) => {
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(fn);
  } else {
    setTimeout(fn, delay);
  }
};

const { connect, disconnect, destroy: wsDestroy, onMessage, onReconnect, send, state: wsState } = useWebSocketWorker();

// ==================== 主管理器 ====================

/**
 * IM 客户端主初始化管理器
 * - 关键路径：用户 → 数据库 → 聊天存储 → WebSocket
 * - 后台任务：文件目录、数据同步、托盘、快捷键
 */
class MainManager {
  private static instance: MainManager;
  /**
   * 已完成初始化的 userId（null = 未初始化 / 已 teardown）。
   * 取代原来的布尔 `initialized`：布尔态在「登出→再次登录」时仍为 true，会让 initClient
   * 直接短路、connect() 永不再执行，导致二次登录 WebSocket 死链。改为按 userId 归零后可重建。
   */
  private initializedUserId: string | null = null;
  private initPromise: Promise<void> | null = null;
  /**
   * 会话世代号（epoch）。每次 teardown 递增；跨会话的异步回调可据此丢弃过期结果，
   * 防止旧账号的在途请求污染新账号（切号串号根治手段）。
   */
  private sessionEpoch = 0;
  /** SESSION_TEARDOWN 是否已订阅（仅在构造时订阅一次，且永不随 teardown 移除） */
  private teardownSubscribed = false;

  // ====== 命名常量（取代魔法数字） ======
  /** IdleTaskExecutor 每帧最大工作时间 */
  private static readonly IDLE_WORK_TIME = 12;
  /** 消息队列每帧最大执行时间 (ms) */
  private static readonly QUEUE_MAX_FRAME_TIME = 6;
  /** 消息队列初始批大小 */
  private static readonly QUEUE_INIT_BATCH = 20;
  /** 消息队列最大批大小 */
  private static readonly QUEUE_MAX_BATCH = 200;
  /** 消息队列背压阈值 */
  private static readonly QUEUE_BACKPRESSURE = 500;
  /** ACK 去重集合上限 */
  private static readonly ACKED_IDS_MAX_SIZE = 2000;
  /** 历史消息同步每页数量 */
  private static readonly HISTORY_PAGE_LIMIT = 100;
  /** 空闲任务调度延迟 — 首波 */
  private static readonly IDLE_TASK_DELAY_FIRST = 50;
  /** 空闲任务调度延迟 — 第二波 */
  private static readonly IDLE_TASK_DELAY_SECOND = 200;
  /** 空闲任务调度延迟 — 第三波 */
  private static readonly IDLE_TASK_DELAY_THIRD = 500;
  /** 离线消息同步最大并发数 */
  private static readonly MAX_CONCURRENT_SYNC = 5;
  /** 离线补发最小触发间隔：重连风暴下避免把补发接口打穿 */
  private static readonly OFFLINE_REPLAY_MIN_INTERVAL = 30_000;

  // ====== 消息处理器分发表 ======
  private static readonly MESSAGE_HANDLERS: Record<number, (data: any, code: number, ctx: MainManager, msg: IMessageEnvelope) => Promise<void> | void> = {
    [MessageType.REGISTER_SUCCESS.code]: (_, __, ctx) => ctx.triggerOfflineReplay(),
    [MessageType.HEART_BEAT_PONG.code]: () => { /* noop */ },
    [MessageType.REGISTER_FAILED.code]: (_, __, ctx) => ctx.log.prettyError("ws", boot.fail("连接注册")),
    [MessageType.HEART_BEAT_FAILED.code]: (_, __, ctx) => ctx.log.prettyWarn("ws", boot.fail("心跳")),
    [MessageType.FORCE_LOGOUT.code]: (data, __, ctx) => ctx.stores.user.forceLogout(data?.message || "您的账号在其他设备登录"),
    [MessageType.LOGIN_EXPIRED.code]: (_, __, ctx) => ctx.stores.user.forceLogout("登录已过期，请重新登录"),
    [MessageType.REFRESH_TOKEN.code]: (_, __, ctx) => ctx.stores.user.refreshToken(),
    // 多端已读同步：本人任一设备已读 → 更新本地已读游标与未读
    [MessageType.READ_CURSOR_UPDATED.code]: (data, __, ctx) => ctx.stores.chat.handleApplyReadCursor(data),
    // 上行受理回执：按 requestId 兑现对应的发送 Promise（详见 useWsRequest）。
    // requestId 优先取自 data（im-message 回推路径只在 data 里带），回退到信封顶层（im-connect 直发路径）。
    [MessageType.ACK_RESP.code]: (data, __, ___, msg) => {
      const requestId = data?.requestId ?? msg?.requestId ?? msg?.request_id;
      if (requestId) wsRequestRegistry.resolve(String(requestId), data);
    },
    // 上行业务失败：reject 对应发送 Promise，交由 UI 提示
    [MessageType.SEND_FAILED.code]: (data, __, ___, msg) => {
      const requestId = data?.requestId ?? msg?.requestId ?? msg?.request_id;
      const reason = data?.reason ?? msg?.message;
      if (requestId) wsRequestRegistry.reject(String(requestId), reason);
    },
    // 业务实时通知（好友/群状态变更）：按 eventType 刷新对应本地列表
    [MessageType.BUSINESS_NOTIFICATION.code]: (data, __, ctx) => ctx.handleBusinessNotification(data),
    // 系统通知（公告/维护/登录提醒等）：展示 title/content，尊重 silent/priority
    [MessageType.SYSTEM_NOTIFICATION.code]: (data, __, ctx) => ctx.handleSystemNotification(data),
    [MessageType.SINGLE_MESSAGE.code]: (data, code, ctx) => ctx.handleChatMessage(code, data),
    [MessageType.GROUP_MESSAGE.code]: (data, code, ctx) => ctx.handleChatMessage(code, data),
    [MessageType.VIDEO_MESSAGE.code]: (data, __, ctx) => ctx.stores.call.handleCallMessage(data),
    [MessageType.GROUP_OPERATION.code]: (data, code, ctx) => {
      // 1005 群操作：既就地更新成员状态，也作为系统灰条插入聊天流（微信同款）
      ctx.stores.group.applyGroupOperation(code, data);
      ctx.insertGroupOperationMessage(code, data);
    },
    [MessageType.MESSAGE_OPERATION.code]: (data, __, ctx) => {
      ctx.stores.message.handleReCallMessage(IMessageAction.fromPlain(data));
    },
  };

  // ====== 消息优先级映射 ======
  private static readonly MESSAGE_PRIORITIES: Record<number, number> = {
    [MessageType.FORCE_LOGOUT.code]: Priority.URGENT,
    [MessageType.LOGIN_EXPIRED.code]: Priority.URGENT,
    [MessageType.VIDEO_MESSAGE.code]: Priority.HIGH,
    [MessageType.HEART_BEAT_PONG.code]: Priority.LOW,
    [MessageType.REGISTER_SUCCESS.code]: Priority.LOW,
  };

  // 延迟初始化的依赖
  private readonly log = useLogger();
  private readonly exec = useIdleTaskExecutor({ maxWorkTimePerIdle: MainManager.IDLE_WORK_TIME });
  private readonly messageQueue = new MessageQueue<any>({
    maxFrameTime: MainManager.QUEUE_MAX_FRAME_TIME,
    initialBatchSize: MainManager.QUEUE_INIT_BATCH,
    maxBatchSize: MainManager.QUEUE_MAX_BATCH,
    backpressureThreshold: MainManager.QUEUE_BACKPRESSURE,
    enablePriority: true,
  }, async batch => {
    for (const item of batch) {
      try {
        await this.processQueuedMessage(item);
      } catch (error) {
        this.log.prettyError("ws", "消息处理失败", error);
      }
    }
  });
  private readonly tray = useTray();
  private readonly tauriEvent = useTauriEvent();
  /** 轻量 ACK 去重（与 lucky-mobile ChatCoordinatorController 对齐） */
  private readonly ackedMessageIds = new Set<string>();
  /** 是否已在本轮连接中触发过离线补发 */
  private offlineReplayTriggered = false;
  /** 上次真正发出补发请求的时刻，配合 OFFLINE_REPLAY_MIN_INTERVAL 节流 */
  private lastOfflineReplayAt = 0;
  /** 节流窗口内的待执行补发（窗口末尾合并触发一次） */
  private offlineReplayTimer: ReturnType<typeof setTimeout> | null = null;

  /** 事件监听器引用表（用于 destroy 时清理） */
  private readonly eventHandlers = new Map<string, (...args: any[]) => void>();
  /** WebSocket 消息订阅取消函数 */
  private wsUnsubscribe: (() => void) | null = null;
  /** WS 重连事件取消订阅函数 */
  private wsReconnectUnsubscribe: (() => void) | null = null;
  /** WS 初始化重试定时器（token 未就绪/首连失败时的退避重试） */
  private wsInitRetryTimer: ReturnType<typeof setTimeout> | null = null;

  // Store 实例
  private readonly stores = {
    user: useUserStore(),
    chat: useChatStore(),
    message: useMessageStore(),
    call: useCallStore(),
    setting: useSettingStore(),
    friend: useFriendsStore(),
    group: useGroupStore(),
  };

  // Mapper 实例
  private readonly mappers = useMappers();

  private constructor() {
    this.subscribeTeardown();
  }

  static getInstance(): MainManager {
    return (MainManager.instance ??= new MainManager());
  }

  /**
   * 订阅会话拆除事件（登出 / 切号 / 强制下线由 userStore 统一发出）。
   * 该订阅独立于 {@link eventHandlers}，teardown 不会移除它，否则登出后再也收不到下一次拆除。
   */
  private subscribeTeardown(): void {
    if (this.teardownSubscribed) return;
    this.teardownSubscribed = true;
    globalEventBus.on(Events.SESSION_TEARDOWN, () => {
      void this.teardown();
    });
  }

  // ==================== 公共 API ====================

  /** 初始化客户端（主入口，幂等且随 userId 变化重建） */
  async initClient(): Promise<void> {
    const currentUserId = this.stores.user.userId || null;

    // 已为「同一用户」初始化：幂等短路
    if (this.initializedUserId && this.initializedUserId === currentUserId) return;
    // 已为「其他用户」初始化（未经登出直接切号的兜底）：先拆除旧会话，再重建
    if (this.initializedUserId && this.initializedUserId !== currentUserId) {
      await this.teardown();
    }
    // 同一轮初始化正在进行：复用在途 Promise，避免双挂载重复初始化
    if (this.initPromise) return this.initPromise;

    // 记录本轮初始化的世代号。若初始化过程中发生 teardown（登出/切号），epoch 递增，
    // 结束时据此丢弃结果并回收，避免「登出打断初始化」后旧会话被静默复活。
    const initEpoch = this.sessionEpoch;

    this.initPromise = (async () => {
      const t0 = performance.now();
      this.log.prettyInfo("core", boot.start("客户端初始化"));

      try {
        // 1. 初始化语言
        this.initLanguage();

        // 2. 初始化用户信息
        await this.initUser();

        // 关键前置：未认证（无 userId）则不再触碰依赖数据库/长连接的后续步骤。
        // 否则 initDatabase 因无 userId 被跳过、而 initChatStore→selectList 仍会执行，
        // 触发底层 "Database connection denied: require login and userId"（登录页/令牌过期冷启动的红色报错根因）。
        // 保持 initializedUserId=null，登录成功后由登录流程重新 initClient 完整初始化。
        if (!this.stores.user.userId) {
          this.log.prettyInfo("core", boot.skip("未登录，跳过数据库/长连接初始化"));
          return;
        }

        // 3. 初始化数据库
        await this.initDatabase();

        // 4. 初始化聊天存储
        await this.initChatStore();

        // 4.1 sessionStorage 恢复的「发送中」占位已无在途请求，降级为失败态供重发
        this.stores.message.handleRecoverPendingSends();

        // 5. 初始化 WebSocket（弹性重试：token 未就绪/首连失败会退避重试，不阻塞主流程）
        void this.initWebSocketResilient();

        // 6. 初始化其他依赖
        this.initEventListeners();

        // 本轮初始化期间若发生过 teardown（epoch 变化），说明用户已登出/切号：
        // 不认领初始化态，并再拆一次回收本轮已建立的 WS/监听器，避免旧会话复活。
        if (this.sessionEpoch !== initEpoch) {
          this.log.prettyWarn("core", "初始化期间检测到会话拆除，丢弃本轮初始化结果");
          void this.teardown();
          return;
        }

        // 7. 初始化后台任务
        this.initBackgroundTasks();

        // 以「初始化结束时实际就绪的 userId」为准（initSession 可能在此期间从 token 恢复出 userId）。
        // 若仍为空（未登录），保持 null 以便后续登录后可重新初始化。
        this.initializedUserId = this.stores.user.userId || currentUserId;

        this.log.prettySuccess("core", boot.done("客户端初始化", Math.round(performance.now() - t0)));

      } catch (err) {
        this.initializedUserId = null;
        this.log.prettyError("core", boot.fail("客户端初始化", Math.round(performance.now() - t0)), err);
        throw err;
      }
    })().finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  /**
   * 拆除会话资源（登出 / 切号 / 强制下线统一出口，幂等）。
   * 由 {@link Events.SESSION_TEARDOWN} 触发，也可在 initClient 检测到 userId 变更时主动调用。
   * 关键：把 {@link initializedUserId} 归零，使随后的「重新登录」能再次走完整初始化并重连 WS，
   * 并清空会话相关内存态，杜绝旧账号数据污染新账号。
   */
  async teardown(): Promise<void> {
    // 未初始化则无需拆除（幂等，防止登出事件重复触发做无用功）
    if (this.initializedUserId == null && this.initPromise == null) return;

    this.log.prettyInfo("core", boot.start("会话拆除"));
    // 递增世代号：此刻之后回来的旧会话异步回调应被丢弃
    this.sessionEpoch++;
    try {
      // WebSocket 清理（disconnect + 彻底销毁 worker，重登时由 initWebSocket 重新建连）
      disconnect();
      wsDestroy();
      this.wsUnsubscribe?.();
      this.wsUnsubscribe = null;

      // WS 重连监听清理
      this.wsReconnectUnsubscribe?.();
      this.wsReconnectUnsubscribe = null;

      // 待执行的离线补发清理，避免拆除后仍发起请求
      if (this.offlineReplayTimer != null) {
        clearTimeout(this.offlineReplayTimer);
        this.offlineReplayTimer = null;
      }

      // WS 初始化重试定时器清理
      if (this.wsInitRetryTimer) {
        clearTimeout(this.wsInitRetryTimer);
        this.wsInitRetryTimer = null;
      }

      // 业务事件监听器清理（SESSION_TEARDOWN 订阅不在此表内，不会被移除）
      this.eventHandlers.forEach((handler, event) => {
        globalEventBus.off(event, handler);
      });
      this.eventHandlers.clear();

      // 消息队列清理
      this.messageQueue.stopAndClear("session teardown");

      // 会话相关内存态重置（只清内存，本地库已按 users/{userId} 隔离）
      this.resetSessionStores();

      // 数据库复位为「未就绪」：关闭旧用户连接并清除全局 userId。多账号客户端的隔离基石——
      // 登出/切号后、下次登录 initDatabase 之前，任何漏网查询都被安全拒绝，
      // 而非静默连到上一个用户的库造成串号读写。await 确保连接确实关闭后再放行下一次登录。
      await DatabaseManager.reset();

      // 会话内状态标志复位
      this.ackedMessageIds.clear();
      this.offlineReplayTriggered = false;
      this.lastOfflineReplayAt = 0;

      this.initializedUserId = null;
      this.log.prettySuccess("core", boot.done("会话拆除"));
    } catch (err) {
      // 即便清理途中出错，也必须归零 initializedUserId，否则会卡住无法重新初始化
      this.initializedUserId = null;
      this.log.prettyError("core", boot.fail("会话拆除"), err);
    }
  }

  /** @deprecated 使用 {@link teardown}；保留别名兼容潜在外部调用。 */
  async destroy(): Promise<void> {
    return this.teardown();
  }

  /**
   * 重置会话相关 Pinia 内存态（chat/message/friends/group）。
   * 逐个 try 包裹：任一 store 重置抛错不应中断整体拆除。userInfo/token 由 userStore.logout 负责。
   */
  private resetSessionStores(): void {
    const resets: Array<[string, () => void]> = [
      ["chat", () => this.stores.chat.reset()],
      ["message", () => this.stores.message.handleResetMessage()],
      ["friend", () => this.stores.friend.reset()],
      ["group", () => this.stores.group.reset()],
    ];
    for (const [name, fn] of resets) {
      try {
        fn();
      } catch (err) {
        this.log.prettyWarn("core", `会话内存态重置失败: ${name}`, err);
      }
    }
  }

  // ==================== 关键路径初始化 ====================

  private initLanguage(): void {
    this.log.prettyDebug("i18n", boot.done("语言环境确认"));
  }

  private initUser(): Promise<void> {
    return withBootTiming(
      "user",
      "用户信息加载",
      async () => {
        await this.stores.user.initSession();
      },
      this.log
    );
  }

  private initDatabase(): Promise<void> {
    // 未登录时跳过数据库初始化（登录后会重新初始化）
    if (!this.stores.user.userId) {
      return Promise.resolve();
    }
    return withBootTiming(
      "db",
      "数据库初始化",
      () => initDatabase(this.stores.user.userId, { deferFTS: true }),
      this.log
    );
  }

  private initChatStore(): Promise<void> {
    return withBootTiming("chat", "会话存储初始化", () => this.stores.chat.handleInitChat(), this.log);
  }

  initImageCache() {
    return withBootTiming("image", "图片缓存初始化", () => initAllCache(this.stores.user.userId), this.log);
  }

  /**
   * 初始化 WebSocket 连接
   * - 先注册消息处理回调，再建立连接
   * - 添加用户认证参数
   * - 保存取消订阅函数，启动重连状态监听
   */
  private async initWebSocket(): Promise<void> {
    return withBootTiming(
      "ws",
      "WebSocket 连接",
      async () => {
        const currentUserId = this.stores.user.userId;
        const accessToken = await this.stores.user.getAccess();

        if (!accessToken || !currentUserId) {
          throw new Error("无有效的 Token 或用户 ID");
        }

        const url = new URL(import.meta.env.VITE_API_SERVER_WS);
        url.searchParams.append("uid", currentUserId);
        url.searchParams.append("token", accessToken);

        // 保存取消订阅函数，避免事件泄漏
        this.wsUnsubscribe?.();
        this.wsUnsubscribe = onMessage((e: IMessageEnvelope) => {
          this.log.prettyDebug("ws", "收到消息", e);
          this.handleMessage(e);
        });

        connect(url.toString(), {
          payload: {
            code: MessageType.REGISTER.code,
            token: accessToken,
            data: "registrar",
            deviceType: import.meta.env.VITE_DEVICE_TYPE,
          },
          heartbeat: { code: MessageType.HEART_BEAT_PING.code, token: accessToken, data: "heartbeat" },
          interval: import.meta.env.VITE_API_SERVER_HEARTBEAT,
          protocol: import.meta.env.VITE_API_PROTOCOL_TYPE,
        });

        // 订阅重连事件（事件驱动，替代 3s 轮询）：重连后仅重置补发标记，
        // 由随后到达的 REGISTER_SUCCESS 统一触发离线补发，避免在重新注册完成前补发导致丢失。
        this.wsReconnectUnsubscribe?.();
        this.wsReconnectUnsubscribe = onReconnect(() => {
          // 连接已重新打开（是否真正可用以随后的 REGISTER_SUCCESS 为准）。
          // 此处仅重置补发标记，使这轮连接的 REGISTER_SUCCESS 能触发一次离线补发。
          this.log.prettyInfo("ws", "WebSocket 连接已重新打开，等待注册确认");
          this.offlineReplayTriggered = false;
        });
      },
      this.log
    );
  }

  /**
   * 弹性初始化 WebSocket：带退避重试。
   *
   * 刷新页面后 access token 可能已过期或 Stronghold 尚未就绪，`getAccess()` 返回 null 使
   * {@link initWebSocket} 抛错。原来是一次性 `.catch` 降级离线、永不重试 → 表现为“刷新后连不上”。
   * 这里失败时先触发一次 token 刷新（异步，内部会 wsUpdateToken），再退避重试，直到成功或达上限。
   */
  private async initWebSocketResilient(attempt = 0): Promise<void> {
    const MAX_ATTEMPTS = 8;
    try {
      await this.initWebSocket();
      this.log.prettySuccess("ws", "WebSocket 初始化成功");
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS) {
        this.log.prettyWarn("ws", `WebSocket 初始化连续 ${MAX_ATTEMPTS} 次失败，降级为离线模式`, err);
        return;
      }
      // token 缺失/过期：触发一次刷新（fire-and-forget，成功后会 wsUpdateToken，下一次重试即可拿到有效 token）
      try { this.stores.user.refreshToken(); } catch { /* 刷新自身失败不阻断重试 */ }
      const delay = Math.min(1000 * 2 ** attempt, 15000);
      this.log.prettyWarn("ws", `WebSocket 初始化失败，${delay}ms 后重试（第 ${attempt + 1} 次）`, err);
      this.wsInitRetryTimer = setTimeout(() => {
        void this.initWebSocketResilient(attempt + 1);
      }, delay);
    }
  }

  private initEventListeners(): void {
    const onRecall = (payload: any) => {
      this.stores.message.handleSendRecallMessage(payload);
    };
    this.eventHandlers.set(Events.MESSAGE_RECALL, onRecall);
    globalEventBus.on(Events.MESSAGE_RECALL, onRecall);

    const onDelete = (payload: any) => {
      this.stores.message.handleDeleteMessageFromList(payload);
    };
    this.eventHandlers.set(Events.MESSAGE_DELETE, onDelete);
    globalEventBus.on(Events.MESSAGE_DELETE, onDelete);

    const onUpdate = (payload: any) => {
      if (!payload?.message || !payload?.patch) return;
      this.stores.message.handleUpdateMessage(payload.message, payload.patch);
    };
    this.eventHandlers.set(Events.MESSAGE_UPDATE, onUpdate);
    globalEventBus.on(Events.MESSAGE_UPDATE, onUpdate);

    const onGroupInvite = async (payload: any) => {
      if (!payload?.params) return;
      try {
        await this.stores.group.approveInvite(payload.params);
        payload.resolve?.();
      } catch (err) {
        payload.reject?.(err);
      }
    };
    this.eventHandlers.set(Events.GROUP_INVITE_APPROVE, onGroupInvite);
    globalEventBus.on(Events.GROUP_INVITE_APPROVE, onGroupInvite);
  }

  // ==================== 后台任务 ====================

  private initBackgroundTasks(): void {
    scheduleIdleTask(async () => {
      this.log.prettyInfo("background", boot.start("后台任务"));

      const firstWave = [this.initDownloadPath(), this.initSystemTray(), this.initShortcuts()];
      const firstResults = await Promise.allSettled(firstWave);
      firstResults.forEach((r, i) => {
        if (r.status === "rejected") this.log.prettyWarn("background", `优先任务 #${i + 1} 失败`, r.reason);
      });
    }, MainManager.IDLE_TASK_DELAY_FIRST);

    scheduleIdleTask(() => {
      this.initImageCache().catch(err => {
        this.log.prettyWarn("image", "图片缓存初始化失败", err);
      });
    }, MainManager.IDLE_TASK_DELAY_SECOND);

    scheduleIdleTask(async () => {
      const secondWave = [this.syncAllData()];
      const secondResults = await Promise.allSettled(secondWave);
      secondResults.forEach((r, i) => {
        if (r.status === "rejected") this.log.prettyWarn("background", `延后任务 #${i + 1} 失败`, r.reason);
      });
      this.log.prettySuccess("background", boot.done("后台任务"));
    }, MainManager.IDLE_TASK_DELAY_THIRD);
  }

  private async initDownloadPath(): Promise<void> {
    if (ObjectUtils.isEmpty(this.stores.setting.file.path)) {
      this.stores.setting.file.path = await downloadDir();
      this.log.prettyDebug("file", "下载目录已设置", this.stores.setting.file.path);
    }
  }

  private async syncAllData(): Promise<void> {
    return withBootTiming("sync", "远端数据同步", async () => {
      // syncChatSessions 必须先完成（依赖会话数据）
      await this.syncChatSessions();
      // 离线消息和好友同步无依赖关系，可并行
      await Promise.all([
        this.syncOfflineMessages(),
        Promise.resolve(this.syncFriends()),
        this.syncGroupMemberCaches(),
      ]);
    }, this.log);
  }

  private async syncGroupMemberCaches(): Promise<void> {
    const groupChats = (this.stores.chat.chatList || [])
      .filter(chat => Number(chat.chatType) === MessageType.GROUP_MESSAGE.code && chat.toId != null);
    if (!groupChats.length) return;

    const groupIds = Array.from(new Set(groupChats.map(chat => String(chat.toId))));
    const workerCount = Math.min(3, groupIds.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < groupIds.length) {
        const groupId = groupIds[cursor++];
        try {
          await this.stores.group.syncMembersFromServer(groupId);
        } catch (err) {
          this.log.prettyWarn("group", `群成员缓存同步失败: ${groupId}`, err);
        }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, worker));
  }

  private syncFriends(): void {
    const { friend } = this.stores;
    friend.loadNewFriends();
    friend.loadGroups();
    friend.loadContacts();
  }

  /**
   * 触发服务端离线消息补发（需在 WS 注册成功后调用）。
   *
   * 每次重连都会重置 {@link offlineReplayTriggered}，于是重连风暴会把 REGISTER_SUCCESS
   * 一比一放大成补发请求。这里做节流：窗口内的多次触发合并为窗口末尾的一次调用，
   * 既压住风暴，又保证「风暴停止后的最后一次重连」仍会补发，不会被静默丢掉。
   */
  private triggerOfflineReplay(): void {
    if (this.offlineReplayTriggered) return;
    const ownerId = this.stores.user.userId;
    if (!ownerId) return;

    const waitMs = MainManager.OFFLINE_REPLAY_MIN_INTERVAL - (Date.now() - this.lastOfflineReplayAt);
    if (waitMs > 0) {
      // 已排队则不重复排；到点后重走本方法（届时 flag 与登录态重新判定）
      if (this.offlineReplayTimer != null) return;
      this.offlineReplayTimer = setTimeout(() => {
        this.offlineReplayTimer = null;
        this.triggerOfflineReplay();
      }, waitMs);
      return;
    }

    this.lastOfflineReplayAt = Date.now();
    this.offlineReplayTriggered = true;
    api.ReplayOfflineMessages().catch(err => {
      this.offlineReplayTriggered = false;
      this.log.prettyWarn("message", "离线消息补发失败", err);
    });
  }

  private async syncOfflineMessages(): Promise<void> {
    const { singleMessageMapper, groupMessageMapper, chatsMapper } = this.mappers;
    const ownerId = this.stores.user.userId;
    if (!ownerId) return;

    const chats: Chats[] = (await chatsMapper.selectList()) ?? [];
    if (!chats.length) {
      this.log.prettyDebug("message", boot.skip("无本地会话，历史消息"));
      return;
    }

    // Worker 池模式：固定并发数，共享 chat 迭代器
    const chatIterator = chats[Symbol.iterator]();
    const workerCount = Math.min(MainManager.MAX_CONCURRENT_SYNC, chats.length);
    const workers = Array.from({ length: workerCount }, () =>
      this.syncChatHistoryWorker(chatIterator, ownerId, singleMessageMapper, groupMessageMapper)
    );
    await Promise.all(workers);

    this.log.prettySuccess("message", boot.done("消息历史同步"));
  }

  /**
   * 单个历史同步 Worker：从共享迭代器不断取 chat 处理，直到耗尽
   */
  private async syncChatHistoryWorker(
    chatIterator: IterableIterator<Chats>,
    ownerId: string,
    singleMessageMapper: any,
    groupMessageMapper: any,
  ): Promise<void> {
    for (const chat of chatIterator) {
      try {
        const sessionId = await resolveSessionId(chat, ownerId);
        if (!sessionId) {
          this.log.prettyWarn("message", `会话 ${chat.chatId} 缺少 sessionId，跳过历史同步`);
          continue;
        }

        const isSingle = chat.chatType === MessageType.SINGLE_MESSAGE.code;
        const mapper = isSingle ? singleMessageMapper : groupMessageMapper;
        const persistCtx = {
          ownerId,
          messageTypeCode: chat.chatType,
          toId: chat.toId,
          groupId: chat.toId,
        };
        let minSequence = isSingle
          ? await singleMessageMapper.getMaxSequence(String(ownerId), String(chat.toId))
          : await groupMessageMapper.getMaxSequence(String(ownerId), String(chat.toId));

        while (true) {
          const query = {
            messageTypeCode: chat.chatType,
            chatType: toHistoryChatType(chat.chatType),
            userId: ownerId,
            sessionId,
            minSequence,
            limit: MainManager.HISTORY_PAGE_LIMIT,
          };

          const res = isSingle
            ? await api.GetSingleMessageList(query)
            : await api.GetGroupMessageList(query);

          if (!res?.length) break;

          const rows = isSingle
            ? singleEntitiesFromHistory(res as MessageRecordVo[], persistCtx)
            : groupEntitiesFromHistory(res as MessageRecordVo[], persistCtx);

          await mapper.batchInsert(rows);

          const ftsRows = rows
            .map(row => {
              const text = messageBodyTextForFts(row.messageBody as string);
              return text ? { ...row, messageBody: text } : null;
            })
            .filter((r): r is NonNullable<typeof r> => r != null);
          if (ftsRows.length) {
            mapper.batchInsertFTS5(ftsRows, undefined, 200, this.exec);
          }

          const maxSeq = res.reduce(
            (max, m) => Math.max(max, Number((m as { sequence?: number }).sequence) || 0),
            minSequence
          );
          if (maxSeq <= minSequence || res.length < MainManager.HISTORY_PAGE_LIMIT) break;
          minSequence = maxSeq;
        }
      } catch (err) {
        this.log.prettyWarn("message", `会话 ${chat.chatId} 历史同步失败`, err);
      }
    }
  }

  private async syncChatSessions(): Promise<void> {
    const { chatsMapper } = this.mappers;
    const { chat } = this.stores;
    const ownerId = this.stores.user.userId;

    try {
      const lastChat = await chatsMapper.findLastChat();
      const sequence = lastChat?.[0]?.sequence ?? 0;
      const res: any = await api.GetChatList({ ownerId: ownerId, sequence });

      if (Array.isArray(res) && res.length > 0) {
        ingestChatSessionList(res);
        const rows = toChatEntities(res, (item) => {
          let parsedMessage = item.message;
          try {
            if (typeof item.message === "string" && item.message) {
              parsedMessage = JSON.parse(item.message);
            }
          } catch {
            /* 忽略解析错误 */
          }
          return this.formatMessagePreview(parsedMessage, item.messageContentType as number);
        });

        await chatsMapper.batchInsertOrUpdate(rows);
        chatsMapper.batchInsertOrUpdateFTS(rows);
        hydrateSessionIdCache(rows);
      }
      this.log.prettySuccess("chat", boot.done("会话列表同步"));
    } catch (err) {
      this.log.prettyWarn("chat", boot.fail("会话列表同步"), err);
    } finally {
      chat.chatList = (await chatsMapper.selectList()) ?? [];
      hydrateSessionIdCache(chat.chatList);
      chat.handleSortChatList();
    }
  }

  private async initSystemTray(): Promise<void> {
    const { user, chat, message: messageStore } = this.stores;

    await this.tray.initSystemTray({
      id: "app-tray",
      tooltip: `${import.meta.env.VITE_APP_NAME}: ${user.name}(${user.userId})`,
      icon: "icons/32x32.png",
      empty_icon: "icons/empty.png",
      flashTime: 500,
      menuItems: [
        { id: "open", text: "打开窗口", action: ShowMainWindow },
        { id: "quit", text: "退出", action: () => exit(0) },
      ],
      trayClick: ({ button, buttonState, type }: any) => {
        if (button === "Left" && buttonState === "Up" && type === "Click") {
          ShowMainWindow();
          this.tray.flash(false);
        }
      },
      trayEnter: async ({ position }: any) => {
        const unreadChats = chat.getHaveMessageChat;
        if (unreadChats.length === 0) return;

        showOrCreateNotifyWindow(unreadChats.length, position);

        await this.tauriEvent.onceEventDebounced(
          "notify-win-click",
          async ({ payload }: any) => {
            const item = chat.getChatById(payload?.chatId);
            if (!item) return;

            try {
              router.push("/message");
              await Promise.all([chat.handleChangeCurrentChat(item), messageStore.handleResetMessage()]);
              await ShowMainWindow();
              await Promise.all([
                messageStore.handleGetMessageList(item),
                chat.handleUpdateReadStatus(item),
                hideNotifyWindow(),
              ]);
            } catch (e) {
              this.log.prettyError("tray", "通知点击处理失败", e);
            }
          },
          100
        );
      },
      trayMove: () => { },
      trayLeave: calculateHideNotifyWindow,
    });

    this.log.prettySuccess("tray", boot.done("系统托盘"));
  }

  private async initShortcuts(): Promise<void> {
    useGlobalShortcut([
      {
        name: "screenshot",
        // 优先使用用户在设置里保存的组合，避免每次启动被硬编码默认值覆盖
        combination: this.stores.setting.getShortcut("screenshot") || "Ctrl+Shift+M",
        handler: () => {
          this.log.prettyDebug("shortcut", "触发截图快捷键");
          // 使用完整屏幕尺寸（screen.width/height），而非 availWidth/availHeight，
          // 后者排除了菜单栏与 Dock，会导致覆盖窗口盖不住这两块区域。
          CreateScreenWindow(screen.width, screen.height);
        },
      },
    ]).init();

    this.log.prettySuccess("shortcut", boot.done("全局快捷键"));
  }

  // ==================== 消息处理 ====================

  private handleMessage(res: IMessageEnvelope): void {
    // 根据消息类型确定优先级
    const priority = this.getMessagePriority(res.code);

    // 使用消息队列 避免消息风暴
    this.messageQueue.push(res, priority).catch(error => {
      this.log.prettyError("ws", `消息队列处理失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private async processQueuedMessage(item: IMessageEnvelope): Promise<void> {
    const { code, data } = item;
    const handler = code != null ? MainManager.MESSAGE_HANDLERS[code] : undefined;
    if (handler) {
      await handler(data, code as number, this, item);
      return;
    }
    // 无 data 的未知消息直接忽略
    if (!data) return;
    this.log.prettyWarn("ws", `未注册的消息处理器: code=${code}`);
  }

  /** 根据消息类型获取优先级 */
  private getMessagePriority(code: number): number {
    return MainManager.MESSAGE_PRIORITIES[code] ?? Priority.NORMAL;
  }

  /**
   * 解析聊天消息的目标会话 ID（私聊取对方 ID，群聊取群 ID）
   */
  private resolveChatTargetId(message: IMessage, code: number): string | number | null {
    if (!message) return null;
    if (code === MessageType.SINGLE_MESSAGE.code) {
      const single = message as IMSingleMessage;
      // myId 必须 String 归一：userId 运行时可能是 number（服务端返回），
      // 否则 String(fromId) === myId(number) 恒 false，会把「自己发出」的消息
      // 误判为对方消息，targetId 取成自己 → 不等于当前会话 toId → 消息不入列表。
      const myId = String(this.stores.user.userId ?? "");
      return String(single.fromId) === myId ? single.toId : single.fromId;
    }
    if (code === MessageType.GROUP_MESSAGE.code) {
      return (message as IMGroupMessage).groupId;
    }
    return null;
  }

  private async handleChatMessage(code: number, data: any): Promise<void> {
    const { chat, setting, message: messageStore } = this.stores;
    this.log.prettyInfo("ws", "[接收] handleChatMessage 进入", { code, hasData: !!data });
    const message = IMessage.fromPlainByType(data);
    this.log.prettyInfo("ws", "[接收] fromPlainByType 完成", {
      messageId: message?.messageId,
      contentType: message?.messageContentType,
      bodyText: (message?.messageBody as { text?: string })?.text,
    });
    if (!message) return;

    const targetId = this.resolveChatTargetId(message, code);
    this.log.prettyInfo("ws", "[接收] 解析 targetId", { targetId, currentToId: chat.currentChat?.toId });
    if (targetId == null) return;

    if (setting.notification.message && (await appIsMinimizedOrHidden())) {
      this.tray.flash(true);
    }

    const existingChat = chat.getChatByToId(targetId);
    // 会话更新：await + try/catch，避免 async 拒绝被静默吞掉
    try {
      await chat.handleCreateOrUpdateChat(message, existingChat ?? null);
    } catch (e) {
      this.log.prettyError("ws", "[接收] 会话创建/更新失败", e);
    }
    try {
      messageStore.handleCreateMessage(targetId, message, code);
    } catch (e) {
      this.log.prettyError("ws", "[接收] 写入消息失败", e);
    }

    // ACK：仅对“非自己发送”的实时消息确认；失败不阻塞、不回滚去重（ACK 幂等）
    this.ackIfNeeded(message);
  }

  /**
   * 群操作系统消息（code=1005）：applyGroupOperation 之外，把该操作作为系统灰条插入聊天流。
   * 后端已持久化(群消息表)并返回历史，此处仅补实时展示；写库幂等(按 messageId upsert)，重载不重复。
   */
  private insertGroupOperationMessage(code: number, data: any): void {
    try {
      const message = IMessage.fromPlainByType(data);
      if (!message) return;
      const groupId = (message as any)?.groupId ?? data?.groupId;
      if (groupId == null) return;
      this.stores.message.handleCreateMessage(groupId, message, code);
    } catch (e) {
      this.log.prettyWarn("ws", "群操作系统消息插入失败", e);
    }
  }

  /**
   * 业务实时通知（code=903）：服务端在好友/群等业务状态变更时推送，
   * 客户端据此刷新对应本地列表，实现免手动刷新的实时同步。
   * eventType 采用点分命名空间：friend.request.* / friend.relation.* / group.*。
   */
  private async handleBusinessNotification(event: BusinessNotificationEvent | undefined): Promise<void> {
    const eventType = event?.eventType;
    const route = resolveBusinessNotificationRoute(eventType);
    if (!route) {
      this.log.prettyDebug("ws", `未识别的业务通知类型: ${eventType ?? "<empty>"}`);
      return;
    }

    const { friend, group } = this.stores;
    const refresh: Record<typeof route.target, () => Promise<void>> = {
      newFriends: () => friend.loadNewFriends(),
      contacts: () => friend.loadContacts(),
      groups: () => friend.loadGroups(),
    };

    try {
      await refresh[route.target]();
      const groupId = String(event?.attributes?.groupId ?? event?.entityId ?? "");
      if (groupId && route.refreshGroupInfo) {
        await group.loadGroupInfo(groupId);
      }
      if (groupId && route.refreshGroupMembers) {
        await group.loadMembers(groupId);
      }
      this.log.prettyDebug("ws", `业务通知已应用: ${eventType}`);
    } catch (err) {
      this.log.prettyWarn("ws", `业务通知刷新失败: ${eventType}`, err);
    }
  }

  /**
   * 系统通知（code=900）：展示 title/content。与服务端约定一致——
   * title/content/priority/silent 由服务端置于 attributes 下发。silent 时仅记录不打扰；
   * priority>=2 视为重要，弹窗告警且不自动关闭。
   */
  private handleSystemNotification(event: BusinessNotificationEvent | undefined): void {
    if (!event) return;
    const attrs = event.attributes ?? {};
    const title = String(attrs.title ?? "系统通知");
    const content = String(attrs.content ?? "");
    const silent = attrs.silent === true;
    const priority = Number(attrs.priority ?? 0);

    this.log.prettyInfo("ws", `系统通知: ${event.eventType}`, { title, content, priority, silent });
    if (silent) return;

    const important = priority >= 2;
    // 优先系统级原生通知；不可用（插件未启用/无权限/环境不支持）时降级为应用内提示
    void sendNativeNotification(title, content).then(shown => {
      if (shown) return;
      ElNotification({
        title,
        message: content,
        type: important ? "warning" : "info",
        duration: important ? 0 : 4500,
        position: "top-right",
      });
    });
  }

  private ackIfNeeded(message: IMessage): void {
    const myId = String(this.stores.user.userId ?? "");
    if (!myId) return;
    const fromId = String((message as any)?.fromId ?? "");
    if (!fromId || fromId === myId) return;

    const messageId = String((message as any)?.messageId ?? "");
    if (!messageId) return;

    if (this.ackedMessageIds.has(messageId)) return;
    this.ackedMessageIds.add(messageId);
    if (this.ackedMessageIds.size > MainManager.ACKED_IDS_MAX_SIZE) {
      const first = this.ackedMessageIds.values().next().value as string | undefined;
      if (first) this.ackedMessageIds.delete(first);
    }

    queueMicrotask(() => {
      // 优先走长连接上行，并等待 connect 的 broker-confirm 回执；超时/失败再走 HTTP 兜底。
      // ACK 幂等，允许重复确认，以换取断线窗口内不丢离线消息清理信号。
      if (wsState.status === "open") {
        const requestId = `ack-${messageId}-${Date.now()}`;
        wsRequestRegistry
          .track(requestId, 5_000)
          .catch(() => api.AcknowledgeMessage({ messageId }).catch(() => undefined));
        send({ code: MessageType.ACK.code, requestId, data: { messageId } });
      } else {
        api.AcknowledgeMessage({ messageId }).catch(() => undefined);
      }
    });
  }

  // ==================== 工具方法 ====================

  /** 格式化消息预览文本（统一走 messagePreview 单一事实源）。 */
  private formatMessagePreview(messageObj: any, contentType: any): string {
    return getMessagePreviewText(contentType, messageObj);
  }

}

// ==================== 导出 ====================

export function useMainManager(): MainManager {
  return MainManager.getInstance();
}
