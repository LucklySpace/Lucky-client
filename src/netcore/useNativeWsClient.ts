/**
 * netcore 生产适配器：把 Rust 原生连接内核（netcore）包装成 {@link useWsClient} 消费的接口。
 *
 * connect / send / disconnect / updateToken / onMessage / onReconnect / destroy / state。
 * 连接/心跳/重连/消息落库/后台通知全在 Rust；本适配器只负责命令调用与事件订阅。
 *
 * 语义：
 * - updateToken 无「就地改配置」能力，改为以新 token 重启连接；重启触发正常重连流程，
 *   bootstrap 的 onReconnect + REGISTER_SUCCESS 会重注册并补发离线消息，与自然重连一致。
 * - 发送缓冲由 Rust 侧 mpsc 通道承担：断连期间 send 入队，下次连上（注册后）自动排空。
 * - 休眠期到达的消息已由 Rust 直落 canonical；唤醒/重连后由服务端离线补发 + 上层 onReconnect 刷新视图。
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { shallowReactive } from "vue";
import { logger } from "@/hooks/useLogger";
import { MessageType } from "@/constants/MessageType";
import type { IMessageEnvelope } from "@/types/ws";
import type { NativeWsConfig } from "./useNativeWs";

/** 需 Rust 落库（+ 聊天消息还后台通知）的消息码。GROUP_OPERATION(1005) 群操作系统消息落群表。 */
const MESSAGE_CODES = [
  MessageType.SINGLE_MESSAGE.code,
  MessageType.GROUP_MESSAGE.code,
  MessageType.GROUP_OPERATION.code,
];

type ConnectOptions = {
  payload?: IMessageEnvelope;
  heartbeat?: IMessageEnvelope | string;
  interval?: number;
  protocol?: string;
};

type MessageHandler = (data: IMessageEnvelope) => void;

type ClientStatus = "idle" | "connecting" | "open" | "closed" | "error";

class NativeWsClient {
  private subscribers = new Set<MessageHandler>();
  private reconnectHandlers = new Set<() => void>();
  /** 是否已成功打开过（区分首次连接与重连）。 */
  private hasOpenedBefore = false;
  private unlisteners: UnlistenFn[] = [];
  private listenersReady: Promise<void> | null = null;
  private lastConfig: NativeWsConfig | null = null;

  public readonly state = shallowReactive<{
    connected: boolean;
    status: ClientStatus;
    error: unknown;
  }>({ connected: false, status: "idle", error: null });

  /** 事件监听只注册一次；connect 前确保就绪，避免错过紧随 netcore_start 的 open 事件。 */
  private ensureListeners(): Promise<void> {
    if (this.listenersReady) return this.listenersReady;
    this.listenersReady = (async () => {
      this.unlisteners.push(
        await listen<IMessageEnvelope>("netcore://message", (e) => {
          this.subscribers.forEach((h) => {
            try {
              h(e.payload);
            } catch (err) {
              logger.error("netcore", "订阅回调异常", err);
            }
          });
        }),
        await listen("netcore://open", () => {
          this.state.status = "open";
          this.state.connected = true;
          this.state.error = null;
          if (this.hasOpenedBefore) {
            this.reconnectHandlers.forEach((h) => {
              try {
                h();
              } catch (err) {
                logger.error("netcore", "重连回调异常", err);
              }
            });
          }
          this.hasOpenedBefore = true;
        }),
        await listen<{ reason?: string }>("netcore://close", (e) => {
          this.state.connected = false;
          // close 后把 open 状态置回 closed，使随后的 send 走缓冲而非误判在线
          if (this.state.status === "open") this.state.status = "closed";
          logger.warn("netcore", "连接关闭", e.payload);
        }),
        await listen<{ level: string; msg: string }>("netcore://log", (e) => {
          const { level, msg } = e.payload;
          const fn =
            level === "warn" ? logger.warn : level === "error" ? logger.error : logger.info;
          (fn ?? logger.info)("netcore-rust", msg);
        }),
      );
    })();
    return this.listenersReady;
  }

  public connect(urls: string[], options?: ConnectOptions): void {
    const heartbeat =
      options?.heartbeat && typeof options.heartbeat === "object"
        ? (options.heartbeat as IMessageEnvelope)
        : ({ data: options?.heartbeat ?? "heartbeat" } as unknown as IMessageEnvelope);

    this.lastConfig = {
      urls,
      protocol: options?.protocol === "json" ? "json" : "proto",
      intervalMs: Number(options?.interval ?? 15000),
      register: (options?.payload ?? {}) as Record<string, unknown>,
      heartbeat: heartbeat as unknown as Record<string, unknown>,
      messageCodes: MESSAGE_CODES,
    };
    this.state.status = "connecting";
    void this.start(this.lastConfig);
  }

  private async start(config: NativeWsConfig): Promise<void> {
    await this.ensureListeners();
    try {
      await invoke("netcore_start", { config });
    } catch (e) {
      this.state.status = "error";
      this.state.error = e;
      logger.error("netcore", "netcore_start 失败", e);
    }
  }

  public async send(payload: IMessageEnvelope): Promise<void> {
    try {
      await invoke("netcore_send", { payload });
    } catch (e) {
      logger.warn("netcore", "send 失败", e);
      throw e;
    }
  }

  public updateToken(token: string): void {
    if (!this.lastConfig) return;
    const cfg = this.lastConfig;
    const nextUrls = cfg.urls.map((value) => {
      try {
        const u = new URL(value);
        u.searchParams.set("token", token);
        return u.toString();
      } catch {
        return value;
      }
    });
    this.lastConfig = {
      ...cfg,
      urls: nextUrls,
      register: { ...cfg.register, token },
      heartbeat: { ...cfg.heartbeat, token },
    };
    // 原生连接以新 token 重启（走正常重连流程，bootstrap 重注册 + 补发）
    void this.start(this.lastConfig);
  }

  public disconnect(): void {
    this.state.connected = false;
    this.state.status = "closed";
    invoke("netcore_stop").catch(() => {});
  }

  public destroy(): void {
    this.subscribers.clear();
    this.reconnectHandlers.clear();
    this.hasOpenedBefore = false;
    this.lastConfig = null;
    invoke("netcore_stop").catch(() => {});
    this.unlisteners.forEach((u) => {
      try {
        u();
      } catch {
        /* 解绑异常忽略 */
      }
    });
    this.unlisteners = [];
    this.listenersReady = null;
    this.state.connected = false;
    this.state.status = "closed";
  }

  public subscribe(handler: MessageHandler): () => void {
    this.subscribers.add(handler);
    return () => this.subscribers.delete(handler);
  }

  public onReconnect(handler: () => void): () => void {
    this.reconnectHandlers.add(handler);
    return () => this.reconnectHandlers.delete(handler);
  }
}

const nativeClient = new NativeWsClient();

/** 原生 WS 客户端句柄（单例）。 */
export function useNativeWsClient() {
  return {
    state: nativeClient.state,
    connect: nativeClient.connect.bind(nativeClient),
    send: nativeClient.send.bind(nativeClient),
    disconnect: nativeClient.disconnect.bind(nativeClient),
    updateToken: nativeClient.updateToken.bind(nativeClient),
    onMessage: nativeClient.subscribe.bind(nativeClient),
    onReconnect: nativeClient.onReconnect.bind(nativeClient),
    destroy: nativeClient.destroy.bind(nativeClient),
  };
}
