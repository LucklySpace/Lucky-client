/**
 * WS 客户端：Rust 原生连接内核（netcore）是唯一实现。
 *
 * 连接/心跳/重连/消息落库/后台通知全在 Rust；前端只通过此句柄发送/订阅。
 * 旧 JS Web Worker 链路已下线删除。
 */
import type { IMessageEnvelope } from "@/types/ws";
import { useNativeWsClient } from "./useNativeWsClient";

/** core.ts / user.ts / message.ts 等消费的 WS 客户端接口。 */
export interface WsClient {
  state: { status: string; connected: boolean; error?: unknown };
  connect: (
    urls: string[],
    options?: {
      payload?: IMessageEnvelope;
      heartbeat?: IMessageEnvelope | string;
      interval?: number;
      protocol?: string;
    },
  ) => void;
  /** 消息已交给 Rust 出站队列后 resolve；调用方可在销毁子窗口前等待，避免控制信令丢失。 */
  send: (payload: IMessageEnvelope) => Promise<void>;
  disconnect: () => void;
  updateToken: (token: string) => void;
  onMessage: (handler: (data: IMessageEnvelope) => void) => () => void;
  onReconnect: (handler: () => void) => () => void;
  destroy: () => void;
}

export function useWsClient(): WsClient {
  return useNativeWsClient() as unknown as WsClient;
}
