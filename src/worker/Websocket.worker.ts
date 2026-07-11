/**
 * WebSocket Worker
 * Handles connection, heartbeat, reconnection, and protocol (Proto/JSON) codec.
 */
import { ListValue, Struct, Value } from "@/proto/google/protobuf/struct";
import type { ProtocolMode } from "@/types/env";
import type { Any } from "../proto/google/protobuf/any";
import { IMConnectMessage } from "../proto/im_connect";

// --- Types ---
type WorkerCommand =
  | { type: "connect"; url: string; payload?: any; heartbeat?: any; interval?: number; protocol?: ProtocolMode }
  | { type: "send"; payload: any; options?: { protocol?: ProtocolMode; sendAsRawBytes?: boolean } }
  | { type: "updateToken"; token: string }
  | { type: "disconnect" };

type WorkerEvent =
  | { event: "open" }
  | { event: "message"; data: any }
  | { event: "error"; error: any }
  | { event: "close"; code?: number; reason?: string }
  | { event: "log"; level: LogLevel; msg: any[] };

type LogLevel = "info" | "warn" | "error" | "debug";

// --- Constants ---
const CONSTANTS = {
  DEFAULT_PROTOCOL: "proto" as ProtocolMode,
  RECONNECT: {
    MAX_ATTEMPTS: 10,
    BASE_DELAY: 1000,
    MAX_DELAY: 30000,
  },
  HEARTBEAT_DEFAULT: "ping",
  INTERVAL_DEFAULT: 30000,
  /**
   * 连接稳定阈值：open 后需持续至少这么久，才清零重连退避计数。
   * 否则「open→秒断（如服务端回 1002 Protocol error）」会让每次 open 都把退避压回 0，
   * 退避机制被击穿 → 变成 ~900ms 的紧凑重连风暴（日志表现为永远 Attempt 1）。
   */
  STABLE_AFTER_MS: 3000,
  /** 连续多少个心跳周期未收到任何入站帧即判定半开连接，主动重连 */
  HEARTBEAT_MISS_TOLERANCE: 2,
  /**
   * 握手超时：创建 WebSocket 后多久内未 open 即判定连接卡死并中止重连。
   * 服务端接受 TCP 但不完成 WS 升级、或 SYN 无应答时，onopen 永不触发、onclose 又要等
   * 系统 TCP 超时（30~120s），会把重连整条链路卡死。这里主动兜底，快速失败快速重连。
   */
  CONNECT_TIMEOUT_MS: 10000,
};

// --- Worker Class ---
class WebSocketWorker {
  private ws: WebSocket | null = null;
  private timers = {
    heartbeat: null as number | null,
    reconnect: null as number | null,
    connect: null as number | null,
    stable: null as number | null,
  };

  private state = {
    reconnectAttempts: 0,
    isExplicitlyDisconnected: false,
    activeProtocol: CONSTANTS.DEFAULT_PROTOCOL,
    /** 最近一次收到入站帧的时间戳（含业务消息与心跳响应），用于半开检测 */
    lastInboundAt: 0,
  };

  private config: {
    url: string;
    payload?: any;
    heartbeat?: any;
    interval: number;
    protocol: ProtocolMode;
  } | null = null;

  constructor(private readonly ctx: Worker) {
    this.ctx.onmessage = (e) => this.handleCommand(e.data);
    this.registerNetworkListener();
    this.log("info", "Worker Ready");
  }

  /** 网络恢复时立即重连（缩短恢复时延，不必等退避计时器） */
  private registerNetworkListener() {
    if (typeof self.addEventListener !== "function") return;
    self.addEventListener("online", () => {
      if (this.state.isExplicitlyDisconnected || !this.config) return;
      if (this.ws?.readyState === WebSocket.OPEN) return;
      this.log("info", "网络恢复，立即重连");
      this.stopReconnect();
      this.state.reconnectAttempts = 0;
      this.connect();
    });
  }

  private handleCommand(cmd: WorkerCommand) {
    const commandHandlers: Record<WorkerCommand["type"], () => void> = {
      connect: () => this.initConnection(cmd as Extract<WorkerCommand, { type: "connect" }>),
      send: () => this.send((cmd as Extract<WorkerCommand, { type: "send" }>).payload, (cmd as Extract<WorkerCommand, { type: "send" }>).options),
      updateToken: () => this.updateToken((cmd as Extract<WorkerCommand, { type: "updateToken" }>).token),
      disconnect: () => this.disconnect(true)
    };

    try {
      const handler = commandHandlers[cmd.type];
      if (!handler) {
        this.log("warn", "Unknown command", cmd);
        return;
      }
      handler();
    } catch (err) {
      this.emit("error", { error: String(err) });
    }
  }

  private initConnection(cmd: Extract<WorkerCommand, { type: "connect" }>) {
    this.config = {
      url: cmd.url,
      payload: cmd.payload,
      heartbeat: cmd.heartbeat ?? CONSTANTS.HEARTBEAT_DEFAULT,
      interval: cmd.interval ?? CONSTANTS.INTERVAL_DEFAULT,
      protocol: cmd.protocol ?? CONSTANTS.DEFAULT_PROTOCOL,
    };
    this.state.isExplicitlyDisconnected = false;
    this.state.reconnectAttempts = 0;
    this.connect();
  }

  private connect() {
    if (!this.config) return;
    this.cleanup();

    try {
      this.log("info", `Connecting to ${this.config.url} [${this.config.protocol}]`);
      this.ws = new WebSocket(this.config.url, [this.config.protocol]);
      this.ws.binaryType = "arraybuffer";

      this.ws.onopen = this.handleOpen.bind(this);
      this.ws.onmessage = this.handleMessage.bind(this);
      this.ws.onerror = this.handleError.bind(this);
      this.ws.onclose = this.handleClose.bind(this);

      this.startConnectTimeout();
    } catch (err) {
      this.emit("error", { error: String(err) });
      this.scheduleReconnect();
    }
  }

  /** 握手超时：CONNECT_TIMEOUT_MS 内未 open 即中止本次连接并按退避重连 */
  private startConnectTimeout() {
    this.clearConnectTimeout();
    this.timers.connect = self.setTimeout(() => {
      this.timers.connect = null;
      if (this.ws && this.ws.readyState !== WebSocket.OPEN) {
        this.log("warn", `握手超时（${CONSTANTS.CONNECT_TIMEOUT_MS}ms 未 open），中止并重连`);
        // cleanup 会关闭卡住的连接并置空句柄（onclose 不会再触发），故随后手动排程重连
        this.cleanup();
        this.scheduleReconnect();
      }
    }, CONSTANTS.CONNECT_TIMEOUT_MS) as unknown as number;
  }

  private clearConnectTimeout() {
    if (this.timers.connect) {
      clearTimeout(this.timers.connect);
      this.timers.connect = null;
    }
  }

  private handleOpen() {
    if (!this.ws || !this.config) return;

    this.clearConnectTimeout();
    // 不在此立即清零退避：交给稳定计时器，避免「open→秒断」把退避压回 0 形成重连风暴
    this.state.activeProtocol = this.normalizeProtocol(this.ws.protocol, this.config.protocol);
    this.state.lastInboundAt = Date.now();

    this.log("info", `Connected. Protocol: ${this.state.activeProtocol}`);

    if (this.config.payload != null) {
      this.sendData(this.config.payload);
    }

    this.startHeartbeat();
    this.startStableTimer();
    this.emit("open", {});
  }

  /** 连接持续 STABLE_AFTER_MS 后判定稳定，方清零退避计数；期间断开则退避继续增长。 */
  private startStableTimer() {
    this.clearStableTimer();
    this.timers.stable = self.setTimeout(() => {
      this.timers.stable = null;
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.state.reconnectAttempts = 0;
        this.log("info", "连接稳定，重连退避已复位");
      }
    }, CONSTANTS.STABLE_AFTER_MS) as unknown as number;
  }

  private clearStableTimer() {
    if (this.timers.stable) {
      clearTimeout(this.timers.stable);
      this.timers.stable = null;
    }
  }

  private handleMessage(evt: MessageEvent) {
    // 任意入站帧（业务消息或心跳响应）都刷新存活时间，用于半开检测
    this.state.lastInboundAt = Date.now();
    let data = evt.data;
    try {
      data = Codec.decode(evt.data);
    } catch {
      // Decode failed, keep raw data
    }
    this.emit("message", { data });
  }

  private handleError(evt: Event) {
    // 只记可克隆的摘要，切勿把原始 DOM Event 交给 postMessage（不可结构化克隆 → DataCloneError → worker 崩溃）
    this.log("error", "WebSocket Error", { type: evt?.type });
    this.emit("error", { error: "WebSocket connection error" });
  }

  private handleClose(evt: CloseEvent) {
    this.log("warn", `WebSocket Closed: ${evt.code} - ${evt.reason}`);
    this.emit("close", { code: evt.code, reason: evt.reason });
    this.cleanup();
    this.scheduleReconnect();
  }

  private disconnect(explicit = false) {
    if (explicit) {
      this.state.isExplicitlyDisconnected = true;
      this.config = null;
      this.log("info", "Disconnected by user");
    }
    this.cleanup();
  }

  private updateToken(token: string) {
    if (!this.config) return;
    this.config = {
      ...this.config,
      url: this.updateUrlToken(this.config.url, token),
      payload: this.mergeToken(this.config.payload, token),
      heartbeat: this.mergeToken(this.config.heartbeat, token)
    };
  }

  private mergeToken(target: any, token: string) {
    if (target && typeof target === "object" && !ArrayBuffer.isView(target) && !(target instanceof ArrayBuffer)) {
      return { ...target, token };
    }
    return target;
  }

  private updateUrlToken(raw: string, token: string) {
    try {
      const url = new URL(raw);
      url.searchParams.set("token", token);
      return url.toString();
    } catch {
      return raw;
    }
  }

  private cleanup() {
    this.clearConnectTimeout();
    this.clearStableTimer();
    this.stopHeartbeat();
    this.stopReconnect();

    if (this.ws) {
      this.ws.onopen = this.ws.onmessage = this.ws.onerror = this.ws.onclose = null;
      try { this.ws.close(); } catch { /* 关闭已失效的连接可能抛错，忽略 */ }
      this.ws = null;
    }
  }

  private send(payload: any, options?: { protocol?: ProtocolMode; sendAsRawBytes?: boolean }) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return this.log("warn", "Cannot send: WebSocket not open");
    }

    if (options?.sendAsRawBytes) {
      return this.sendRaw(payload);
    }

    this.sendData(payload, options?.protocol);
  }

  private sendRaw(payload: any) {
    try {
      const data = (typeof payload === 'object' && !ArrayBuffer.isView(payload) && !(payload instanceof ArrayBuffer))
        ? JSON.stringify(payload)
        : payload;
      this.ws?.send(data instanceof Uint8Array ? data.buffer : data);
    } catch (e) {
      this.log("error", "Raw send failed", e);
    }
  }

  private sendData(payload: any, protocolOverride?: ProtocolMode) {
    const proto = protocolOverride ?? this.state.activeProtocol;
    try {
      if (proto === "json") {
        this.ws?.send(JSON.stringify(payload));
      } else {
        this.ws?.send(Codec.encodeIMMessage(payload).buffer);
      }
    } catch (e) {
      this.log("error", "Send failed", e);
    }
  }

  private scheduleReconnect() {
    if (this.state.isExplicitlyDisconnected || !this.config) return;
    // 不再永久放弃：超过 MAX_ATTEMPTS 后固定用 MAX_DELAY 慢重试（IM 客户端应持续尝试，
    // 待服务端恢复/token 刷新后自愈；被踢下线由服务端 FORCE_LOGOUT 单独处理）。
    // 退避指数用 MAX_ATTEMPTS 封顶，避免无意义的超大指数计算。
    const backoffExp = Math.min(this.state.reconnectAttempts, CONSTANTS.RECONNECT.MAX_ATTEMPTS);
    const capped = Math.min(
      CONSTANTS.RECONNECT.BASE_DELAY * Math.pow(2, backoffExp),
      CONSTANTS.RECONNECT.MAX_DELAY
    );
    // 半抖动（half jitter）：capped/2 + [0, capped/2)，避免大量客户端在断网恢复时同时重连（惊群）
    const delay = Math.round(capped / 2 + Math.random() * (capped / 2));

    this.log("info", `Reconnecting in ${delay}ms (Attempt ${this.state.reconnectAttempts + 1})`);

    this.timers.reconnect = self.setTimeout(() => {
      this.state.reconnectAttempts++;
      this.connect();
    }, delay) as unknown as number;
  }

  private stopReconnect() {
    if (this.timers.reconnect) {
      clearTimeout(this.timers.reconnect);
      this.timers.reconnect = null;
    }
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    if (!this.config?.interval) return;

    const interval = this.config.interval;
    this.timers.heartbeat = self.setInterval(() => {
      if (this.ws?.readyState !== WebSocket.OPEN) return;

      // 半开检测：连续 MISS_TOLERANCE 个周期未收到任何入站帧 → 主动断开触发重连
      const idle = Date.now() - this.state.lastInboundAt;
      if (idle > interval * CONSTANTS.HEARTBEAT_MISS_TOLERANCE) {
        this.log("warn", `疑似半开连接（空闲 ${idle}ms 无入站），主动重连`);
        try { this.ws.close(); } catch { /* 关闭异常忽略，onclose 会触发重连 */ }
        return;
      }

      this.sendData(this.config?.heartbeat ?? CONSTANTS.HEARTBEAT_DEFAULT);
    }, interval) as unknown as number;
  }

  private stopHeartbeat() {
    if (this.timers.heartbeat) {
      clearInterval(this.timers.heartbeat);
      this.timers.heartbeat = null;
    }
  }

  private normalizeProtocol(raw: string | null, preferred?: ProtocolMode): ProtocolMode {
    const r = (raw || "").toLowerCase();
    if (r.includes("proto")) return "proto";
    if (r.includes("json")) return "json";
    return preferred ?? CONSTANTS.DEFAULT_PROTOCOL;
  }

  private emit(event: WorkerEvent["event"], payload: Omit<WorkerEvent, "event">) {
    try {
      this.ctx.postMessage({ event, ...payload });
    } catch {
      // 结构化克隆失败（DataCloneError）：payload 里含不可克隆对象（DOM Event / protobuf 实例等）。
      // 绝不能让它冒泡——未捕获会杀死 worker 并断开 WebSocket，表现为「发/收消息即掉线」。
      // 降级为 JSON 安全副本；再失败则只报告一个占位错误，保证 worker 存活。
      try {
        this.ctx.postMessage(JSON.parse(JSON.stringify({ event, ...payload })));
      } catch {
        this.ctx.postMessage({ event: "error", error: "worker payload 无法序列化" });
      }
    }
  }

  private log(level: LogLevel, ...args: any[]) {
    this.emit("log", { level, msg: args });
  }
}

// --- Codec Helper ---
const Codec = {
  encodeIMMessage(msg: any): Uint8Array {
    if (msg instanceof Uint8Array) return msg;
    if (msg instanceof ArrayBuffer) return new Uint8Array(msg);

    const imMsg = {
      code: msg.code ?? 0,
      token: msg.token ?? "",
      metadata: msg.metadata ?? {},
      message: msg.message ?? "",
      requestId: msg.requestId ?? msg.request_id ?? "",
      timestamp: msg.timestamp ?? Date.now(),
      clientIp: msg.clientIp ?? msg.client_ip ?? "",
      userAgent: msg.userAgent ?? msg.user_agent ?? "",
      deviceName: msg.deviceName ?? msg.device_name ?? "",
      deviceType: msg.deviceType ?? msg.device_type ?? "",
      data: undefined as any
    };

    const source = msg.data ?? msg.payload;
    if (source !== undefined) {
      imMsg.data = Codec.isAnyLike(source) ? source : Codec.jsonToAny(source);
    }

    return (IMConnectMessage as any).encode(imMsg).finish();
  },

  decode(data: any): any {
    if (typeof data === "string") {
      try { return JSON.parse(data); } catch { return data; }
    }

    if (data instanceof ArrayBuffer) data = new Uint8Array(data);
    if (data instanceof Uint8Array) {
      try {
        const decoded = (IMConnectMessage as any).decode(data);
        const anyObj = decoded.payload ?? decoded.data;
        // 不回传 _rawPayload / 原始 payload 字段：它们是 protobuf 实例（含 Any 等），
        // 跨 worker→主线程 postMessage 时可能无法结构化克隆而抛 DataCloneError，
        // 使 worker 崩溃并断开连接。主线程只消费 data 与标量字段，这里产出纯 JS 对象。
        const { data: _d, payload: _p, ...scalars } = decoded;
        return {
          ...scalars,
          data: Codec.anyToJs(anyObj),
        };
      } catch {
        const text = new TextDecoder().decode(data);
        try { return JSON.parse(text); } catch { return text; }
      }
    }
    return data;
  },

  anyToJs(a?: Any | null): any {
    if (!a) return undefined;
    const typeUrl = (a as any).typeUrl ?? (a as any).type_url ?? "";
    const raw = (a as any).value ?? new Uint8Array(0);

    try {
      if (typeUrl.includes("Struct")) return Codec.unwrap(Struct.decode(raw), Codec.structToJs);
      if (typeUrl.includes("Value")) return Codec.unwrap(Value.decode(raw), Codec.valueToJs);
      if (typeUrl.includes("ListValue")) return Codec.unwrap(ListValue.decode(raw), Codec.listValueToJs);
    } catch { /* 非 well-known 类型或解码失败，回退到文本 JSON 解析 */ }

    try {
      const txt = new TextDecoder().decode(raw);
      if (Codec.looksLikeJson(txt)) return JSON.parse(txt);
    } catch { /* 非 JSON 文本，回退返回原始字节 */ }

    return raw;
  },

  unwrap(obj: any, fallback: (v: any) => any) {
    return (obj.constructor as any).unwrap?.(obj) ?? fallback(obj);
  },

  jsonToAny(obj: any): Any {
    const bytes = new TextEncoder().encode(JSON.stringify(obj ?? null));
    return { typeUrl: "type.googleapis.com/json", value: bytes } as Any;
  },

  isAnyLike(x: any): boolean {
    return x && typeof x === "object" &&
      typeof (x.typeUrl ?? x.type_url) === "string" &&
      (x.value instanceof Uint8Array || x.value instanceof ArrayBuffer);
  },

  looksLikeJson(s: string): boolean {
    const t = s.trim();
    return t.length > 0 && (t.startsWith("{") || t.startsWith("[") || t.startsWith('"'));
  },

  structToJs(s: any): any {
    const out: any = {};
    for (const k in s?.fields ?? {}) {
      out[k] = Codec.valueToJs(s.fields[k]);
    }
    return out;
  },

  listValueToJs(lv: any): any[] {
    return (lv?.values ?? []).map((v: any) => Codec.valueToJs(v));
  },

  valueToJs(v: any): any {
    if (v == null) return null;
    if (v.stringValue !== undefined) return v.stringValue;
    if (v.numberValue !== undefined) return v.numberValue;
    if (v.boolValue !== undefined) return v.boolValue;
    if (v.structValue !== undefined) return Codec.structToJs(v.structValue);
    if (v.listValue !== undefined) return Codec.listValueToJs(v.listValue);
    if (v.nullValue !== undefined) return null;
    if (v.kind) return Codec.valueToJs(v.kind);
    return v;
  }
};

new WebSocketWorker(self as any);
export { };
