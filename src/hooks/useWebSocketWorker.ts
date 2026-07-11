import type { ProtocolMode } from "@/types/env";
import type { IMessageEnvelope } from "@/types/ws";
import { shallowReactive } from "vue";
import { logger } from "./useLogger";

// --- Types ---
type WorkerCmd =
  | { type: "connect"; url: string; payload?: IMessageEnvelope; heartbeat?: IMessageEnvelope | string; interval?: number; protocol?: ProtocolMode }
  | { type: "send"; payload: IMessageEnvelope }
  | { type: "updateToken"; token: string }
  | { type: "disconnect" };

type WorkerEvent =
  | { event: "open" }
  | { event: "message"; data: IMessageEnvelope }
  | { event: "error"; error: unknown }
  | { event: "close"; code?: number; reason?: string }
  | { event: "log"; level: string; msg: unknown[] };

type ClientState = {
  connected: boolean;
  status: "idle" | "connecting" | "open" | "closed" | "error";
  lastMessage: IMessageEnvelope | null;
  messages: IMessageEnvelope[];
  error: unknown;
};

// --- Singleton Client ---
class WebSocketClient {
  private worker: Worker | null = null;
  private subscribers = new Set<(data: IMessageEnvelope) => void>();
  /** 重连回调（连接从"曾经打开过"再次打开时触发，用于离线补发等） */
  private reconnectHandlers = new Set<() => void>();
  /** 是否已成功打开过连接（用于区分首次连接与重连） */
  private hasOpenedBefore = false;
  private sendBuffer: IMessageEnvelope[] = [];
  private autoReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly AUTO_RELEASE_TIMEOUT = 30_000;
  /** 连续 worker 崩溃次数，用于崩溃重启退避（成功 open 后清零） */
  private workerCrashCount = 0;
  /** worker 崩溃后的重启定时器（destroy/terminate 时清理，避免销毁后又复活） */
  private crashRestartTimer: ReturnType<typeof setTimeout> | null = null;

  private lastConnectArgs: {
    url: string;
    options?: { payload?: IMessageEnvelope; heartbeat?: IMessageEnvelope | string; interval?: number; protocol?: ProtocolMode };
    workerPath: URL;
  } | null = null;

  public readonly state = shallowReactive<ClientState>({
    connected: false,
    status: "idle",
    lastMessage: null,
    messages: [],
    error: null,
  });

  public connect(
    url: string,
    options?: { payload?: IMessageEnvelope; heartbeat?: IMessageEnvelope | string; interval?: number; protocol?: ProtocolMode },
    workerPath = new URL("@/worker/Websocket.worker.ts", import.meta.url)
  ) {
    this.lastConnectArgs = { url, options, workerPath };
    this.cancelAutoRelease();
    this.ensureWorker(workerPath);

    this.updateStatus("connecting");
    this.postToWorker({
      type: "connect",
      url,
      ...options
    });
  }

  public send(payload: IMessageEnvelope) {
    if (this.state.status === "open" && this.worker) {
      this.postToWorker({ type: "send", payload });
    } else {
      this.bufferMessage(payload);
    }
  }

  public updateToken(token: string) {
    if (this.lastConnectArgs) {
      const nextOptions = this.lastConnectArgs.options
        ? {
            ...this.lastConnectArgs.options,
            payload: this.mergeToken(this.lastConnectArgs.options.payload, token),
            heartbeat: this.mergeToken(this.lastConnectArgs.options.heartbeat, token)
          }
        : undefined;

      this.lastConnectArgs = {
        ...this.lastConnectArgs,
        url: this.updateUrlToken(this.lastConnectArgs.url, token),
        options: nextOptions
      };
    }

    if (this.worker) {
      this.postToWorker({ type: "updateToken", token });
    }
  }

  public disconnect() {
    this.postToWorker({ type: "disconnect" });
    this.updateStatus("closed");
    this.state.connected = false;
  }

  public destroy() {
    this.subscribers.clear();
    this.terminateWorker();
    this.lastConnectArgs = null;
    this.state.messages = [];
  }

  /** 订阅下行消息（返回取消订阅函数）。回调收到的是已解码的 {@link IMessageEnvelope}。 */
  public subscribe(handler: (data: IMessageEnvelope) => void) {
    this.subscribers.add(handler);
    this.cancelAutoRelease();

    return () => {
      this.subscribers.delete(handler);
      this.scheduleAutoRelease();
    };
  }

  /** 订阅重连事件（返回取消订阅函数）。用于替代对连接状态的轮询探测。 */
  public onReconnect(handler: () => void): () => void {
    this.reconnectHandlers.add(handler);
    return () => this.reconnectHandlers.delete(handler);
  }

  private ensureWorker(workerPath: URL) {
    if (this.worker) return;
    this.worker = new Worker(workerPath, { type: "module" });
    this.worker.onmessage = (evt) => this.handleWorkerEvent(evt.data);
    this.worker.onerror = (err) => this.handleWorkerError(err);
  }

  private terminateWorker() {
    if (this.crashRestartTimer) {
      clearTimeout(this.crashRestartTimer);
      this.crashRestartTimer = null;
    }
    this.worker?.terminate();
    this.worker = null;
    this.state.connected = false;
    this.state.status = "closed";
    this.sendBuffer = [];
    // 新 worker 的首次 open 应视为初次连接而非重连
    this.hasOpenedBefore = false;
  }

  private postToWorker(cmd: WorkerCmd) {
    try {
      this.worker?.postMessage(cmd);
    } catch (e) {
      logger.error("ws", "Worker 发送消息失败", e);
    }
  }

  private handleWorkerEvent(ev: WorkerEvent) {
    switch (ev.event) {
      case "open":
        this.updateStatus("open");
        this.state.connected = true;
        this.state.error = null;
        this.workerCrashCount = 0; // 连接成功，崩溃退避计数归零
        this.flushBuffer();
        // 首次打开是初次连接，之后再次打开即为重连 → 通知订阅者（事件驱动，替代轮询）
        if (this.hasOpenedBefore) {
          this.reconnectHandlers.forEach(h => {
            try { h(); } catch (e) { logger.error("ws", "重连回调执行失败", e); }
          });
        }
        this.hasOpenedBefore = true;
        break;
      case "message":
        this.handleIncomingMessage(ev.data);
        break;
      case "error":
        this.state.error = ev.error;
        this.updateStatus("error");
        break;
      case "close":
        this.state.connected = false;
        // 关键：close 后必须把 status 置回非 open，否则重连窗口内 send()
        // 会误判连接仍在、直接投给 worker 而被静默丢弃。置为 closed 后
        // send() 走 bufferMessage 缓冲，待 worker 重连 open 时由 flushBuffer 补发。
        if (this.state.status === "open") {
          this.updateStatus("closed");
        }
        break;
      case "log": {
        // 转发 worker 内部日志（连接/心跳/重连/关闭码），否则这些诊断信息被静默丢弃
        const level = (["info", "warn", "error", "debug"] as const).includes(ev.level as never)
          ? (ev.level as "info" | "warn" | "error" | "debug")
          : "info";
        (logger[level] ?? logger.info)("ws-worker", ...ev.msg);
        break;
      }
    }
  }

  private handleIncomingMessage(data: IMessageEnvelope) {
    this.state.lastMessage = data;
    this.state.messages.push(data);
    if (this.state.messages.length > 200) this.state.messages.shift();

    this.subscribers.forEach(handler => {
      try { handler(data); } catch (e) { logger.error("ws", "订阅回调执行失败", e); }
    });
  }

  private handleWorkerError(err: Event) {
    logger.error("ws", "Worker 进程异常", err);
    this.state.status = "error";
    this.state.error = err;

    // 崩溃重启：指数退避 + 封顶，避免 worker 反复崩溃时以固定 5s 无限高频重启。
    // terminateWorker 会清掉上一颗重启定时器；成功 open 后 workerCrashCount 归零。
    this.terminateWorker();
    if (this.lastConnectArgs) {
      this.workerCrashCount++;
      const delay = Math.min(2000 * 2 ** (this.workerCrashCount - 1), 30_000);
      logger.warn("ws", `Worker 崩溃，${delay}ms 后重启（第 ${this.workerCrashCount} 次）`);
      this.crashRestartTimer = setTimeout(() => {
        this.crashRestartTimer = null;
        if (this.lastConnectArgs) {
          const { url, options, workerPath } = this.lastConnectArgs;
          this.connect(url, options, workerPath);
        }
      }, delay);
    }
  }

  private updateStatus(status: ClientState["status"]) {
    this.state.status = status;
  }

  private bufferMessage(payload: IMessageEnvelope) {
    if (this.sendBuffer.length < 2000) {
      this.sendBuffer.push(payload);
    } else {
      logger.warn("ws", "发送缓冲区已满，丢弃消息");
    }
  }

  private flushBuffer() {
    if (!this.sendBuffer.length) return;
    const pending = [...this.sendBuffer];
    this.sendBuffer = [];
    pending.forEach(p => this.postToWorker({ type: "send", payload: p }));
  }

  private scheduleAutoRelease() {
    if (this.subscribers.size === 0 && !this.autoReleaseTimer) {
      this.autoReleaseTimer = setTimeout(() => {
        if (this.subscribers.size === 0) {
          this.terminateWorker();
          logger.info("ws", "Worker 已自动释放");
        }
        this.autoReleaseTimer = null;
      }, this.AUTO_RELEASE_TIMEOUT);
    }
  }

  private cancelAutoRelease() {
    if (this.autoReleaseTimer) {
      clearTimeout(this.autoReleaseTimer);
      this.autoReleaseTimer = null;
    }
  }

  private mergeToken<T extends IMessageEnvelope | string | undefined>(target: T, token: string): T {
    if (target && typeof target === "object" && !ArrayBuffer.isView(target) && !(target instanceof ArrayBuffer)) {
      return { ...target, token } as T;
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

  public get _debug() {
    return { worker: this.worker, subscribers: this.subscribers.size };
  }
}

const client = new WebSocketClient();

export function useWebSocketWorker() {
  // 该单例可在组件外（如 core.ts 模块作用域）调用，故不在此注册组件生命周期钩子，
  // 否则会触发 "onBeforeUnmount is called when there is no active component instance" 告警。
  return {
    state: client.state,
    connect: client.connect.bind(client),
    send: client.send.bind(client),
    disconnect: client.disconnect.bind(client),
    updateToken: client.updateToken.bind(client),
    onMessage: client.subscribe.bind(client),
    onReconnect: client.onReconnect.bind(client),
    destroy: client.destroy.bind(client),
    _internal: client._debug
  };
}
