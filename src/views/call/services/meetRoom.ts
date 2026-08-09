import type { MediaSession } from "@/views/call/services/rtc";
import { buildSignalingUrl } from "@/views/call/services/signaling";

/**
 * im-live `/live` 房间信令客户端。
 *
 * 1:1（single.vue）与多人（useMeeting.ts）此前各自维护一份**结构相同**的裸 WebSocket
 * 收发逻辑：拼 URL → 发 `join` → 按 `type` 分发 `join/update/leave/signal/mediaSession/heartbeat`
 * → （多人）心跳 + 指数退避重连 → 关连接。两份拷贝极易漂移，且没有任何单测覆盖。
 *
 * 本客户端把「/live 线协议 + 连接生命周期」收拢到一处；**所有业务判断仍留在调用方回调里**
 * （谁算接通、花名册怎么并、mediaSession 何时连媒体），故不改变任何线上行为，只消除重复、
 * 让协议可被隔离测试（注入 {@link MeetRoomOptions.socketFactory} 用假 socket 驱动）。
 */

/** 自报的房间成员资料（进 `join` 帧的 `user` 字段；形状由调用方决定，客户端原样透传）。 */
export type MeetRoomProfile = Record<string, unknown>;

export interface MeetRoomHandlers {
  /** 有人加入 / 首帧花名册。透传原始 msg（1:1 读 userIds/userId，多人读 users[]）。 */
  onJoin?: (msg: any) => void;
  /** 某成员资料更新。 */
  onUpdate?: (msg: any) => void;
  /** 某成员离房。 */
  onLeave?: (msg: any) => void;
  /** 房间内文本信令（会中聊天）。 */
  onSignal?: (msg: any) => void;
  /** 服务端下发媒体会话描述符：调用方据此选 provider 连媒体。 */
  onMediaSession?: (session: MediaSession, msg: any) => void;
  /** 服务端心跳 ack（收到即链路存活）。 */
  onHeartbeat?: (msg: any) => void;
  /** 未识别的消息类型（默认调用方打 debug，不当错误）。 */
  onUnknown?: (msg: any) => void;
  /** socket open 且 `join` 已发出后触发（调用方在此做入册/拉资料等额外初始化）。 */
  onOpen?: () => void;
  /** socket 关闭（若配置了重连，客户端会在此之后自行调度）。 */
  onClose?: (ev: CloseEvent) => void;
  /**
   * 传输层错误（socket.onerror）。**与解析失败区分**：单条坏消息不该被当成连接故障，
   * 1:1 侧会据此 settle(false) 中止媒体，绝不能被一条脏帧误触发。
   */
  onError?: (err: Event | unknown) => void;
  /** 单条消息 JSON 解析失败（非致命，调用方通常仅记日志）。 */
  onParseError?: (err: unknown) => void;
}

export interface MeetRoomReconnectOptions {
  /** 最大重连次数，超过即放弃并触发 {@link MeetRoomHandlers} 之外的 onReconnectExhausted。 */
  maxAttempts: number;
  /** 首次重连延迟（ms）；第 n 次为 `initialDelayMs * 2^(n-1)`。 */
  initialDelayMs: number;
}

export interface MeetRoomOptions {
  /** 取 access token（im-live 握手验签，随 query 带上）。 */
  getAccess: () => Promise<string | null>;
  roomId: string;
  /** 自报 userId（join 帧顶层 + 心跳帧）；连接时惰性求值，容忍身份晚解析。 */
  identity: () => string;
  /** 自报资料（join 帧 `user`）；连接时惰性求值。 */
  profile: () => MeetRoomProfile;
  /** 通话记录气泡图标口径：video / voice。默认 video。 */
  mediaType?: "video" | "voice";
  handlers: MeetRoomHandlers;
  /** 心跳间隔（ms）；缺省 / ≤0 表示不发心跳。1:1 与多人都要传：否则通话中信令静默会被服务端空闲超时断开。 */
  heartbeatMs?: number;
  /** 重连策略；缺省表示不自动重连。1:1 与多人都建议传，短暂断线自愈、耗尽再收尾。 */
  reconnect?: MeetRoomReconnectOptions;
  /** 重连调度中（用于 UI 置「重连中」）。 */
  onReconnecting?: (attempt: number, delayMs: number) => void;
  /** 重连次数耗尽（用于 UI 置「已断开」）。 */
  onReconnectExhausted?: () => void;
  /** 注入点：默认 `new WebSocket(url)`，测试用假 socket 替换。 */
  socketFactory?: (url: string) => WebSocket;
}

/**
 * 已知的服务端 → 客户端消息类型分发表。集中在此，避免两端各写一份 switch 漂移。
 * mediaSession 需先取出 `msg.mediaSession` 再回调，其余原样透传。
 */
const MESSAGE_ROUTES: Record<string, keyof MeetRoomHandlers> = {
  join: "onJoin",
  update: "onUpdate",
  leave: "onLeave",
  signal: "onSignal",
  heartbeat: "onHeartbeat"
};

export class MeetRoomClient {
  private socket: WebSocket | null = null;
  private heartbeatTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  /** 主动 close 后不再重连，也不再回调（区分「我们要关」和「网络断了」）。 */
  private closed = false;

  constructor(private readonly opts: MeetRoomOptions) {}

  /**
   * 连接 /live 并在 open 后自动发 `join`。
   * @returns 成功发起（构造了 socket）返回 true；缺 token / 构造失败返回 false。
   *   配置了重连时，失败会自行调度下一次，返回值仅表示本次是否即时发起。
   */
  async connect(): Promise<boolean> {
    this.closed = false;
    const url = await buildSignalingUrl(this.opts.getAccess).catch(err => {
      this.opts.handlers.onError?.(err);
      return null;
    });
    if (!url) {
      this.scheduleReconnect();
      return false;
    }

    let socket: WebSocket;
    try {
      socket = (this.opts.socketFactory ?? ((u: string) => new WebSocket(u)))(url);
    } catch (err) {
      this.opts.handlers.onError?.(err);
      this.scheduleReconnect();
      return false;
    }
    this.socket = socket;

    socket.onopen = () => {
      this.reconnectAttempts = 0;
      this.send({
        type: "join",
        roomId: this.opts.roomId,
        userId: this.opts.identity(),
        mediaType: this.opts.mediaType ?? "video",
        user: this.opts.profile()
      });
      this.startHeartbeat();
      this.opts.handlers.onOpen?.();
    };

    socket.onmessage = ev => this.dispatch(ev);

    socket.onerror = err => this.opts.handlers.onError?.(err);

    socket.onclose = ev => {
      this.stopHeartbeat();
      if (this.closed) return;
      this.opts.handlers.onClose?.(ev);
      this.scheduleReconnect();
    };

    return true;
  }

  /** 序列化并发送（socket 未就绪则丢弃并返回 false）。 */
  send(payload: Record<string, unknown>): boolean {
    if (!this.isOpen()) return false;
    try {
      this.socket!.send(JSON.stringify(payload));
      return true;
    } catch (err) {
      this.opts.handlers.onError?.(err);
      return false;
    }
  }

  isOpen(): boolean {
    return !!this.socket && this.socket.readyState === WebSocket.OPEN;
  }

  /** 主动关闭：停心跳/重连，不再回调 onClose，不再重连。幂等。 */
  close(): void {
    this.closed = true;
    this.stopHeartbeat();
    this.clearReconnect();
    try {
      this.socket?.close();
    } catch {
      /* 已在关闭/异常态，忽略 */
    }
    this.socket = null;
  }

  private dispatch(ev: MessageEvent): void {
    let msg: any;
    try {
      msg = JSON.parse(ev.data);
    } catch (err) {
      this.opts.handlers.onParseError?.(err);
      return;
    }
    if (msg?.type === "mediaSession") {
      if (msg.mediaSession) this.opts.handlers.onMediaSession?.(msg.mediaSession as MediaSession, msg);
      return;
    }
    const route = MESSAGE_ROUTES[msg?.type];
    const handler = route ? this.opts.handlers[route] : undefined;
    if (handler) {
      (handler as (m: any) => void)(msg);
    } else {
      this.opts.handlers.onUnknown?.(msg);
    }
  }

  private startHeartbeat(): void {
    const interval = this.opts.heartbeatMs ?? 0;
    if (interval <= 0) return;
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      this.send({ type: "heartbeat", roomId: this.opts.roomId, userId: this.opts.identity() });
    }, interval);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    const policy = this.opts.reconnect;
    if (!policy || this.closed) return;
    this.reconnectAttempts += 1;
    if (this.reconnectAttempts > policy.maxAttempts) {
      this.opts.onReconnectExhausted?.();
      return;
    }
    const delay = policy.initialDelayMs * Math.pow(2, this.reconnectAttempts - 1);
    this.opts.onReconnecting?.(this.reconnectAttempts, delay);
    this.clearReconnect();
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }
}
