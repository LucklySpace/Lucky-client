// ==================== 导入 ====================

// 常量和类型
import { Events, MessageContentType, MessageType } from "@/constants";
import type { BusinessNotificationEvent } from "@/types/message";
import { sendNativeNotification } from "@/utils/nativeNotify";
import { ElNotification } from "element-plus";
import type { IMGroupMessage, IMSingleMessage } from "./models";
import { IMessage, IMessageAction } from "./models";

// 数据库
import { initDatabase } from "@/database";
import { DatabaseManager } from "@/database/orm/core/DatabaseManager";

// 同步协调器
import { DataSyncCoordinator, type SessionToken } from "@/core/dataSync";

// Hooks
import { globalEventBus } from "@/hooks/useEventBus";
import { initAllCache } from "@/hooks/useImageCache";
import { mediaCache } from "@/utils/mediaCache";
import { clearStickerRegistry } from "@/utils/stickerRegistry";
import { listen } from "@tauri-apps/api/event";
import { useTauriEvent } from "@/hooks/useTauriEvent";
import { useTray } from "@/hooks/useTray";
import { useWsClient } from "@/netcore/useWsClient";
import { wsRequestRegistry } from "@/hooks/useWsRequest";
import type { IMessageEnvelope } from "@/types/ws";
import { useGlobalShortcut } from "./hooks/useGlobalShortcut";

// Store
import { CALL_LOCAL_ACCEPT_EVENT, useCallStore, type CallLocalAcceptEvent } from "@/store/modules/call";
import { useChatStore } from "@/store/modules/chat";
import { useFriendsStore } from "@/store/modules/friends";
import { useGroupStore } from "@/store/modules/group";
import { useMessageStore } from "@/store/modules/message";
import { useSettingStore } from "@/store/modules/setting";
import { useUserStore } from "@/store/modules/user";

// 工具
import { MessageQueue, Priority } from "@/utils/MessageQueue";
import { RealtimeBuffer } from "@/utils/RealtimeBuffer";
import ObjectUtils from "@/utils/ObjectUtils";

// 路由和窗口
import router from "@/router";
import { appIsMinimizedOrHidden, ShowMainWindow } from "@/windows/main";
import { calculateHideNotifyWindow, hideNotifyWindow, showOrCreateNotifyWindow } from "@/windows/notify";
import { CreateScreenWindow } from "@/windows/screen";

// API 和 Tauri
import api from "@/api/index";
import { boot, withBootTiming } from "@/utils/logMessage";
import { resolveBusinessNotificationRoute } from "@/utils/businessNotification";
import { resolveDeviceType } from "@/utils/deviceType";
import { loadWsEndpoints } from "@/utils/connectRouting";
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

const { connect, disconnect, destroy: wsDestroy, onMessage, onReconnect, send, state: wsState } = useWsClient();

// ==================== 初始化状态机 ====================

/**
 * 客户端初始化生命周期状态。取代原来只有 initializedUserId/initPromise 的「是否初始化」二态，
 * 显式表达存储就绪、快照加载、连接、注册、关键同步、就绪、降级、拆除等阶段，供 UI 呈现与内部门控。
 */
export enum BootstrapState {
  /** 未认证：未登录或令牌不可用 */
  UNAUTHENTICATED = "unauthenticated",
  /** 准备本地存储：initDatabase */
  PREPARING_STORAGE = "preparing_storage",
  /** 加载本地快照：会话/消息本地库 */
  LOADING_LOCAL_SNAPSHOT = "loading_local_snapshot",
  /** 建立长连接 */
  CONNECTING_SOCKET = "connecting_socket",
  /** 等待 WS 注册确认（REGISTER_SUCCESS） */
  WAITING_SOCKET_REGISTER = "waiting_socket_register",
  /** 关键增量同步中（会话列表 / 好友群组列表） */
  SYNCING_CRITICAL_DATA = "syncing_critical_data",
  /** 完全就绪：存储 + 注册 + 关键同步均完成 */
  READY = "ready",
  /** 降级运行：本地可用，但注册或关键同步未完成（离线/网络异常），后台仍在追赶 */
  DEGRADED = "degraded",
  /** 初始化失败 */
  FAILED = "failed",
  /** 拆除中（登出 / 切号） */
  TEARING_DOWN = "tearing_down",
}

// ==================== 主管理器 ====================

/**
 * IM 客户端主初始化管理器
 * - 关键路径：用户 → 数据库 → 聊天存储 → WebSocket → 关键同步 → READY
 * - 全程异步操作绑定 sessionEpoch，旧会话迟到回调一律丢弃（防切号串号）
 * - READY 前实时消息进 RealtimeBuffer，就绪后按序放行（防新消息覆盖旧快照）
 * - 后台任务：文件目录、历史/群成员同步、托盘、快捷键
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

  /** 初始化生命周期状态（响应式，供 UI 呈现 loading/degraded/ready） */
  public readonly bootstrapState = ref<BootstrapState>(BootstrapState.UNAUTHENTICATED);

  /** 初始化期实时消息缓冲：READY 前把「写数据的实时消息」暂存，就绪后按序放行 */
  private readonly realtimeBuffer = new RealtimeBuffer<IMessageEnvelope>(5000);
  /** 本轮连接是否已收到 REGISTER_SUCCESS */
  private registered = false;
  /** 等待 REGISTER_SUCCESS 的一次性 waiter（超时或注册成功时兑现） */
  private registerWaiter: { resolve: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

  /** 需在 READY 前缓冲的「写数据」消息码（其余控制/通知类消息不缓冲，立即处理） */
  private static readonly BUFFERED_CODES: ReadonlySet<number> = new Set<number>([
    MessageType.SINGLE_MESSAGE.code,
    MessageType.GROUP_MESSAGE.code,
    MessageType.GROUP_OPERATION.code,
    MessageType.MESSAGE_OPERATION.code,
  ]);
  /** 等待 WS 注册确认的最长时间：超时则进入 DEGRADED，不无限阻塞就绪 */
  private static readonly REGISTER_WAIT_MS = 8_000;

  // ====== 命名常量（取代魔法数字） ======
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
  /** 空闲任务调度延迟 — 首波 */
  private static readonly IDLE_TASK_DELAY_FIRST = 50;
  /** 空闲任务调度延迟 — 第二波 */
  private static readonly IDLE_TASK_DELAY_SECOND = 200;
  /** 空闲任务调度延迟 — 第三波 */
  private static readonly IDLE_TASK_DELAY_THIRD = 500;

  // ====== 消息处理器分发表 ======
  private static readonly MESSAGE_HANDLERS: Record<number, (data: any, code: number, ctx: MainManager, msg: IMessageEnvelope) => Promise<void> | void> = {
    [MessageType.REGISTER_SUCCESS.code]: (_, __, ctx) => { ctx.markRegistered(); ctx.dataSync.triggerOfflineReplay(); },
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
    // 上行业务失败：按 requestId 直接把气泡置为失败并提示原因。
    // 关键：connect 在消息进 MQ 时即回 ACK_RESP(301)，而 im-message 的业务校验（敏感词拦截/禁言/拉黑）
    // 失败晚于 ACK——此时发送 Promise 已 resolve、reject 为空操作。若只 reject，被拦消息会静默停在「已发送」，
    // 用户毫不知情。故必须直接落失败态（markSendFailed 内部守卫已送达消息），并按首次失败去重提示。
    [MessageType.SEND_FAILED.code]: (data, __, ctx, msg) => {
      const requestId = data?.requestId ?? msg?.requestId ?? msg?.request_id;
      const reason = data?.reason ?? msg?.message;
      if (!requestId) return;
      const firstFailure = ctx.stores.message.markSendFailed(String(requestId), reason ? String(reason) : undefined);
      wsRequestRegistry.reject(String(requestId), reason); // ACK 尚未到达时：兑现 send() 的失败分支
      if (firstFailure && reason) {
        ElNotification({ type: "warning", title: "发送失败", message: String(reason) });
      }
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
      // 457=正在输入（瞬时，不落库）；其余=远程撤回
      if (Number(data?.messageContentType) === MessageContentType.TYPING.code) {
        ctx.stores.chat.handleApplyTyping(data);
        return;
      }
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

  /** 数据同步协调器（会话 / 好友群组 / 历史 / 离线补发），同步细节内聚于此，core 只负责编排 */
  private readonly dataSync = new DataSyncCoordinator({
    stores: this.stores,
    isFresh: (token) => this.isSessionFresh(token),
  });

  private constructor() {
    this.subscribeTeardown();
    this.subscribeNotificationClick();
    this.subscribeCallLocalAccept();
  }

  /** 接听动作发生在 callaccept WebView；显式同步到主窗口，避免把本机接听误判成其他设备。 */
  private callLocalAcceptSubscribed = false;
  private subscribeCallLocalAccept(): void {
    if (this.callLocalAcceptSubscribed) return;
    this.callLocalAcceptSubscribed = true;
    void listen<CallLocalAcceptEvent>(CALL_LOCAL_ACCEPT_EVENT, (event) => {
      this.stores.call.handleLocalAcceptIntent(event.payload);
    }).catch(err => this.log.prettyWarn("call", "订阅本机接听状态失败", err));
  }

  /** 订阅桌面通知点击（macOS 原生回调 → 显示主窗口并跳转到对应会话）。应用生命周期内一次。 */
  private notificationClickSubscribed = false;
  private subscribeNotificationClick(): void {
    if (this.notificationClickSubscribed) return;
    this.notificationClickSubscribed = true;
    void listen<string>("notify-open-chat", (e) => {
      const toId = String(e.payload ?? "");
      if (!toId) return;
      void ShowMainWindow();
      globalEventBus.emit(Events.OPEN_CHAT, toId);
    }).catch(err => this.log.prettyWarn("notify", "订阅通知点击失败", err));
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

  // ==================== 会话世代守卫 ====================

  /**
   * 会话是否仍是当初抓取的那一个（世代号未变且 userId 未变）。
   * teardown（登出/切号/强制下线）必增 sessionEpoch，故一次校验即可覆盖全部拆除路径。
   */
  private isSessionFresh(token: SessionToken): boolean {
    return token.epoch === this.sessionEpoch && token.userId === (this.stores.user.userId || "");
  }

  /** 状态迁移（带日志）。TEARING_DOWN/UNAUTHENTICATED 为终止态，可从任意态进入。 */
  private transition(next: BootstrapState): void {
    if (this.bootstrapState.value === next) return;
    this.log.prettyDebug("core", `bootstrap: ${this.bootstrapState.value} → ${next}`);
    this.bootstrapState.value = next;
  }

  // ==================== 公共 API ====================

  /** 当前初始化状态（供组件读取，避免直接触碰内部 ref） */
  getBootstrapState(): BootstrapState {
    return this.bootstrapState.value;
  }

  /** 是否已就绪（READY 或 DEGRADED 都视为可用） */
  isUsable(): boolean {
    return this.bootstrapState.value === BootstrapState.READY
      || this.bootstrapState.value === BootstrapState.DEGRADED;
  }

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

        // 3. 准备本地存储
        this.transition(BootstrapState.PREPARING_STORAGE);
        await this.initDatabase();

        // 4. 加载本地快照（会话列表本地库）；恢复中占位降级为失败态供重发
        this.transition(BootstrapState.LOADING_LOCAL_SNAPSHOT);
        await this.initChatStore();
        this.stores.message.handleRecoverPendingSends();

        // 本轮初始化期间若发生过 teardown（epoch 变化）：不认领、回收，避免旧会话复活
        if (this.sessionEpoch !== initEpoch) {
          this.log.prettyWarn("core", "初始化期间检测到会话拆除，丢弃本轮初始化结果");
          void this.teardown();
          return;
        }

        // 认领会话（供 teardown / 重登判定）。注意：此刻只是「本地就绪」，
        // 真正的 READY（含 WS 注册 + 关键增量同步）由 runBootstrapSync 异步推进。
        this.initializedUserId = this.stores.user.userId || currentUserId;

        // 5. 建立长连接（弹性重试，绑定本轮 epoch，切号后旧定时器不再为错误会话建连）
        this.transition(BootstrapState.CONNECTING_SOCKET);
        void this.initWebSocketResilient(0, initEpoch);

        // 6. 业务事件监听 + 轻量后台任务（下载目录/托盘/快捷键/图片缓存）
        this.initEventListeners();
        this.initBackgroundTasks();

        // 7. 关键增量同步 + READY 边界（异步，不阻塞窗口切换；全程绑定 epoch）
        void this.runBootstrapSync(initEpoch);

        this.log.prettySuccess("core", boot.done("客户端本地初始化", Math.round(performance.now() - t0)));

      } catch (err) {
        this.initializedUserId = null;
        if (this.sessionEpoch === initEpoch) this.transition(BootstrapState.FAILED);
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
    this.transition(BootstrapState.TEARING_DOWN);
    // 递增世代号：此刻之后回来的旧会话异步回调应被丢弃
    this.sessionEpoch++;
    try {
      // 初始化状态复位：实时缓冲清空、注册信号复位、等待者兑现（避免 runBootstrapSync 挂死）
      this.realtimeBuffer.reset();
      this.registered = false;
      if (this.registerWaiter) {
        clearTimeout(this.registerWaiter.timer);
        this.registerWaiter.resolve();
        this.registerWaiter = null;
      }
      // WebSocket 清理（disconnect + 彻底销毁 worker，重登时由 initWebSocket 重新建连）
      disconnect();
      wsDestroy();
      this.wsUnsubscribe?.();
      this.wsUnsubscribe = null;

      // WS 重连监听清理
      this.wsReconnectUnsubscribe?.();
      this.wsReconnectUnsubscribe = null;

      // 数据同步协调器清理（待执行的离线补发 + 补发闸门/节流复位）
      this.dataSync.dispose();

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

      // 媒体缓存库句柄关闭（文件不删，保留以便快速重登；下次登录按新用户 init）
      await mediaCache.close();
      clearStickerRegistry(); // 清表情/收藏 id→url 映射，避免切号残留

      // 会话内状态标志复位
      this.ackedMessageIds.clear();

      this.initializedUserId = null;
      this.transition(BootstrapState.UNAUTHENTICATED);
      this.log.prettySuccess("core", boot.done("会话拆除"));
    } catch (err) {
      // 即便清理途中出错，也必须归零 initializedUserId，否则会卡住无法重新初始化
      this.initializedUserId = null;
      this.transition(BootstrapState.UNAUTHENTICATED);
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
      // 通话瞬态：$reset 复位 friendInfo/calldata/roomId 等，pinia-persist 随即清空 CALL_local
      ["call", () => this.stores.call.$reset()],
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
      () => initDatabase(this.stores.user.userId),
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

        const urls = loadWsEndpoints(import.meta.env.VITE_API_SERVER_WS).map((endpoint) => {
          const url = new URL(endpoint);
          url.searchParams.set("uid", currentUserId);
          url.searchParams.set("token", accessToken);
          return url.toString();
        });
        if (urls.length === 0) throw new Error("没有可用的 WebSocket 路由");

        // 保存取消订阅函数，避免事件泄漏
        this.wsUnsubscribe?.();
        this.wsUnsubscribe = onMessage((e: IMessageEnvelope) => {
          this.log.prettyDebug("ws", "收到消息", e);
          this.handleMessage(e);
        });

        connect(urls, {
          payload: {
            code: MessageType.REGISTER.code,
            token: accessToken,
            data: "registrar",
            // 运行时探测，勿退回构建期常量（同一产物跨平台会上报同一个值）
            deviceType: resolveDeviceType(),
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
          // 此处仅重置补发闸门，使这轮连接的 REGISTER_SUCCESS 能触发一次离线补发。
          this.log.prettyInfo("ws", "WebSocket 连接已重新打开，等待注册确认");
          this.dataSync.resetReplayGate();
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
  private async initWebSocketResilient(attempt = 0, epoch = this.sessionEpoch): Promise<void> {
    const MAX_ATTEMPTS = 8;
    // 会话已变（登出/切号）：本轮重试属于旧会话，立即停手，绝不为错误会话建连
    if (epoch !== this.sessionEpoch) {
      this.log.prettyDebug("ws", "会话已变更，放弃过期的 WebSocket 初始化重试");
      return;
    }
    try {
      await this.initWebSocket();
      this.log.prettySuccess("ws", "WebSocket 初始化成功");
    } catch (err) {
      if (epoch !== this.sessionEpoch) return; // 建连过程中发生切号，丢弃
      if (attempt >= MAX_ATTEMPTS) {
        this.log.prettyWarn("ws", `WebSocket 初始化连续 ${MAX_ATTEMPTS} 次失败，降级为离线模式`, err);
        return;
      }
      // token 缺失/过期：触发一次刷新（单飞，成功后会 wsUpdateToken，下一次重试即可拿到有效 token）
      try { this.stores.user.refreshToken(); } catch { /* 刷新自身失败不阻断重试 */ }
      const delay = Math.min(1000 * 2 ** attempt, 15000);
      this.log.prettyWarn("ws", `WebSocket 初始化失败，${delay}ms 后重试（第 ${attempt + 1} 次）`, err);
      this.wsInitRetryTimer = setTimeout(() => {
        void this.initWebSocketResilient(attempt + 1, epoch);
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
    // 关键增量同步（会话/好友/群组/历史）不再放这里，改由 runBootstrapSync 驱动，
    // 以获得明确的 READY 边界与 epoch 绑定。
  }

  // ==================== 关键同步 + READY 边界 ====================

  /**
   * 关键增量同步 + READY 边界（priority #2/#3）。
   * 等 WS 注册（超时进 DEGRADED）→ 同步会话列表 + 好友群组列表 → READY / DEGRADED，
   * 随后放行实时缓冲、调度重历史/群成员等后台同步。全程绑定 epoch，切号后迟到结果一律丢弃。
   */
  private async runBootstrapSync(epoch: number): Promise<void> {
    const token: SessionToken = { epoch, userId: this.stores.user.userId || "" };
    try {
      this.transition(BootstrapState.WAITING_SOCKET_REGISTER);
      const registered = await this.awaitRegister(MainManager.REGISTER_WAIT_MS);
      if (!this.isSessionFresh(token)) return;

      this.transition(BootstrapState.SYNCING_CRITICAL_DATA);
      // 引导必须**全量**拉会话列表：多端追平要拿到「本人其他端新建 / 有活动」的会话。
      // 增量游标是本地会话的 MAX(sequence)，而 sequence 是**会话内**序号（跨会话不可比）——
      // 序号更低的会话会被 `sequence > 游标` 漏掉，那个会话在本地根本不出现，
      // 后面的 syncHistory 只遍历本地会话，也就永远拉不到它的历史（多端不同步的根因）。
      await this.dataSync.refreshChatSessions(token);
      await this.dataSync.syncFriendLists(token);
      if (!this.isSessionFresh(token)) return;

      // 先拉历史消息，再放行实时缓冲（openRealtimeGate 在 finally）。顺序关键：
      // 离线补发/实时消息此刻仍在缓冲、尚未落库，历史同步看到的是「拉取前」的本地库
      //（清库→空→从 0 全量恢复）。若反过来先放行实时消息落库，getMaxSequence 会被高序号后缀顶高、
      // 历史只拉更新而跳过更老的消息 → 丢消息。
      await this.dataSync.syncHistory(token);
      if (!this.isSessionFresh(token)) return;

      // 注册成功且关键同步完成才算 READY；未注册（离线/超时）则 DEGRADED（本地可用、后台追赶）
      this.transition(registered ? BootstrapState.READY : BootstrapState.DEGRADED);
      this.log.prettySuccess("core", boot.done(registered ? "客户端就绪(READY)" : "客户端降级运行(DEGRADED)"));
    } catch (err) {
      this.log.prettyWarn("core", "关键同步失败，降级运行", err);
      if (this.isSessionFresh(token)) this.transition(BootstrapState.DEGRADED);
    } finally {
      // 无论 READY / DEGRADED 都放行实时缓冲，保证消息可达；再调度后台重同步
      if (this.isSessionFresh(token)) {
        this.openRealtimeGate();
        this.scheduleBackgroundSync(token);
      }
    }
  }

  /**
   * 等待 REGISTER_SUCCESS，超时返回 false（不无限阻塞就绪）。
   * 若本轮连接已注册则立即 true。
   */
  private awaitRegister(timeoutMs: number): Promise<boolean> {
    if (this.registered) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.registerWaiter = null;
        resolve(false);
      }, timeoutMs);
      this.registerWaiter = {
        timer,
        resolve: () => {
          clearTimeout(timer);
          this.registerWaiter = null;
          resolve(true);
        },
      };
    });
  }

  /** REGISTER_SUCCESS 到达：标记已注册并兑现等待者。 */
  private markRegistered(): void {
    this.registered = true;
    this.registerWaiter?.resolve();
  }

  /** 放行实时缓冲：按序把 READY 前暂存的实时消息重新投入消息队列。 */
  private openRealtimeGate(): void {
    if (this.realtimeBuffer.isOpen) return;
    const pending = this.realtimeBuffer.drain();
    if (!pending.length) return;
    this.log.prettyInfo("ws", `就绪，放行实时缓冲: ${pending.length} 条`);
    for (const msg of pending) {
      this.messageQueue.push(msg, this.getMessagePriority(msg.code as number))
        .catch(e => this.log.prettyError("ws", "缓冲消息入队失败", e));
    }
  }

  /** 后台同步：群成员缓存（历史消息已在关键路径的 syncHistory 拉过，这里只剩群成员，就绪后调度）。 */
  private scheduleBackgroundSync(token: SessionToken): void {
    scheduleIdleTask(() => { void this.dataSync.syncGroupMembers(token); }, MainManager.IDLE_TASK_DELAY_THIRD);
  }

  private async initDownloadPath(): Promise<void> {
    if (ObjectUtils.isEmpty(this.stores.setting.file.path)) {
      this.stores.setting.file.path = await downloadDir();
      this.log.prettyDebug("file", "下载目录已设置", this.stores.setting.file.path);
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
    // READY 前：把「写数据」的实时消息暂存，避免其对 store 的写入被随后到达的关键同步快照覆盖。
    // 控制/通知类（注册、踢下线、ACK、已读游标、业务通知等）不缓冲，立即处理。
    //
    // 本缓冲**不保护落库**：netcore 收帧即落库（deliver_inbound 先 persist_incoming 再 emit），
    // 这里只延迟 TS 侧处理。历史同步与实时消息的「序号竞态」由 message_sync_cursor 游标根治，
    // 不依赖、也不该依赖本缓冲（见 dataSync.syncChatHistoryWorker）。
    if (res.code != null
      && MainManager.BUFFERED_CODES.has(res.code)
      && this.realtimeBuffer.offer(res)) {
      this.log.prettyDebug("ws", "初始化中，实时消息入缓冲", { code: res.code, size: this.realtimeBuffer.size() });
      return;
    }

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
    const message = IMessage.fromPlainByType(data);
    if (!message) return;

    const targetId = this.resolveChatTargetId(message, code);
    if (targetId == null) return;

    const fromSelf = String(message.fromId ?? "") === String(this.stores.user.userId ?? "");
    // 后台桌面通知（系统弹窗）由 Rust netcore 独家发出（覆盖 WebView 休眠）；此处仅做前端托盘闪烁。
    if (!fromSelf && setting.notification.message && (await appIsMinimizedOrHidden())) {
      this.tray.flash(true);
    }

    // 会话更新与消息入库各自 try/catch，避免任一 async 拒绝被静默吞掉
    try {
      await chat.handleCreateOrUpdateChat(message, chat.getChatByToId(targetId) ?? null);
    } catch (e) {
      this.log.prettyError("ws", "会话创建/更新失败", e);
    }
    try {
      messageStore.handleCreateMessage(targetId, message, code);
    } catch (e) {
      this.log.prettyError("ws", "消息写入失败", e);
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
   * 全量重拉会话列表（服务端 → 本地库 → store）。
   *
   * 会话标题/头像的权威源是服务端会话列表（已按「我的备注 > 公共名」解析），故必须回服务端。
   * 且只能全量：改群名/改备注不会 bump 会话 sequence，增量同步按 sequence 过滤，拿不到它们。
   */
  private refreshChatsFromServer(): Promise<void> {
    return this.dataSync.refreshChatSessions({
      epoch: this.sessionEpoch,
      userId: this.stores.user.userId || "",
    });
  }

  /**
   * 业务实时通知（code=903）：服务端在好友/群等业务状态变更时推送，
   * 客户端据此刷新对应本地列表，实现免手动刷新的实时同步。
   * eventType 采用点分命名空间：friend.request.* / friend.relation.* / group.* / device.*。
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
      // 多端同步：本人其它端改了会话（置顶/免打扰/新建/清空）。
      // 不能用 handleInitChat——它 `if (chatList.length) return` 直接短路，且只读本地库。
      conversations: () => this.refreshChatsFromServer(),
      // 设备列表只活在设置面板里（没有全局 store，面板多数时候压根没开），
      // 故只广播事件、由面板自己重拉——没开就没人听，零成本。
      devices: async () => {
        globalEventBus.emit(Events.DEVICE_LIST_CHANGED, undefined);
      },
      // 本人多端同步：另一端改了昵称/头像，静默重拉自己的资料（头像/昵称随 userInfo 全局响应式刷新）。
      self: () => this.stores.user.handleGetUserInfo(true),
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
      // 会话标题/头像来自服务端会话列表（服务端已按「我的备注 > 公共名」解析），与群/联系人列表
      // 是两份数据：只刷那边的话，聊天标题会一直挂着旧名字。
      // 必须走 refreshChatSessions（全量回服务端）——handleInitChat 在这里是双重无效：
      // 它 `if (chatList.length) return` 直接短路，且只读本地库，拿不到服务端解析后的新名字。
      if (route.refreshChats) {
        await this.refreshChatsFromServer();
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
        void send({ code: MessageType.ACK.code, requestId, data: { messageId } }).catch(() => {
          // 入原生队列失败时不等 5s tracker 超时，立即走幂等 HTTP 兜底。
          wsRequestRegistry.reject(requestId, "ACK 未进入 WebSocket 出站队列");
        });
      } else {
        api.AcknowledgeMessage({ messageId }).catch(() => undefined);
      }
    });
  }

}

// ==================== 导出 ====================

export function useMainManager(): MainManager {
  return MainManager.getInstance();
}
