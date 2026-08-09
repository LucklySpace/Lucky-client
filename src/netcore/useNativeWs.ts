/**
 * netcore 前端底层原语：调用 Rust `netcore_*` 命令、订阅 `netcore://*` 事件。
 *
 * 生产接入见 {@link useNativeWsClient}（经 {@link useWsClient} 供 core.ts 等消费）。
 * 本文件另提供开发期 devtools 手动启停辅助（startNativeWs / buildNativeWsConfigFromEnv）。
 */
import { resolveDeviceType } from "@/utils/deviceType";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface NativeWsConfig {
  /** 按优先级排序的完整 ws/wss URL（含 ?uid=&token=） */
  urls: string[];
  /** "proto" | "json" */
  protocol: "proto" | "json";
  /** 心跳间隔（毫秒） */
  intervalMs: number;
  /** open 后立即发送的注册报文 */
  register: Record<string, unknown>;
  /** 周期心跳报文 */
  heartbeat: Record<string, unknown>;
  /** 需落库 + 后台通知的聊天消息码（如 [1000,1001]）。 */
  messageCodes?: number[];
}

type MessageHandler = (data: unknown) => void;

const subscribers = new Set<MessageHandler>();
let unlisteners: UnlistenFn[] = [];
let started = false;

/** 订阅解码后的下行帧。返回取消订阅函数。 */
export function onNativeWsMessage(handler: MessageHandler): () => void {
  subscribers.add(handler);
  return () => subscribers.delete(handler);
}

/** 启动原生连接。重复调用会先停后起。 */
export async function startNativeWs(config: NativeWsConfig): Promise<void> {
  await stopNativeWs();

  unlisteners.push(
    await listen<unknown>("netcore://message", (e) => {
      subscribers.forEach((h) => {
        try {
          h(e.payload);
        } catch (err) {
          console.error("[netcore] 订阅回调异常", err);
        }
      });
    }),
    await listen("netcore://open", () => console.info("[netcore] open")),
    await listen<{ reason?: string }>("netcore://close", (e) =>
      console.warn("[netcore] close", e.payload),
    ),
    await listen<{ level: string; msg: string }>("netcore://log", (e) => {
      const { level, msg } = e.payload;
      const fn =
        level === "warn" ? console.warn : level === "error" ? console.error : console.info;
      fn(`[netcore] ${msg}`);
    }),
  );

  await invoke("netcore_start", { config });
  started = true;
}

/** 停止原生连接并解绑事件。 */
export async function stopNativeWs(): Promise<void> {
  if (started) {
    try {
      await invoke("netcore_stop");
    } catch (err) {
      console.warn("[netcore] stop 失败", err);
    }
    started = false;
  }
  unlisteners.forEach((u) => {
    try {
      u();
    } catch {
      /* 解绑异常忽略 */
    }
  });
  unlisteners = [];
}

/** 发送一条业务消息（逻辑 `{code, token, data, deviceType}`）。 */
export function sendNativeWs(payload: Record<string, unknown>): Promise<void> {
  return invoke("netcore_send", { payload });
}

/**
 * 推送全局桌面通知开关到 Rust（对应 setting.notification.popup）。
 * 每会话免打扰由 Rust 直接读 chats.isMute，无需推送。
 */
export function setNativeNotifyEnabled(enabled: boolean): Promise<void> {
  return invoke("netcore_set_notify_enabled", { enabled });
}

/**
 * 依据 .env 与登录态构造与 `core.ts` 一致的连接配置（REGISTER=200 / HEART_BEAT_PING=206）。
 * 用于开发期验证：拿到 uid + accessToken 后一行启动。
 */
export function buildNativeWsConfigFromEnv(userId: string, accessToken: string): NativeWsConfig {
  const url = new URL(import.meta.env.VITE_API_SERVER_WS);
  url.searchParams.set("uid", userId);
  url.searchParams.set("token", accessToken);

  const protocol = (import.meta.env.VITE_API_PROTOCOL_TYPE ?? "proto") as "proto" | "json";
  const intervalMs = Number(import.meta.env.VITE_API_SERVER_HEARTBEAT ?? 15000);
  // 运行时探测：VITE_DEVICE_TYPE 是构建期常量，同一份产物在 Mac/Win 上会上报同一个值，
  // 导致「已登录设备」里显示错误的设备类型。见 utils/deviceType.ts
  const deviceType = resolveDeviceType();

  return {
    urls: [url.toString()],
    protocol,
    intervalMs,
    register: { code: 200, token: accessToken, data: "registrar", deviceType },
    heartbeat: { code: 206, token: accessToken, data: "heartbeat" },
    messageCodes: [1000, 1001, 1005], // SINGLE / GROUP / GROUP_OPERATION
  };
}
