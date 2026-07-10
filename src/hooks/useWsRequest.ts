/**
 * WebSocket 上行请求 / 响应关联器
 *
 * 聊天消息经 WS 上行后是"发后即忘"的，服务端会异步回送 ACK_RESP(301)（携带原 requestId）
 * 表示已受理，或在业务失败时回送失败信令。该单例把 requestId 关联到一个 Promise：
 * - resolve：收到 ACK_RESP
 * - reject：收到失败信令，或超时未收到任何回执
 *
 * 这样调用方可以像原 HTTP 那样 `await` 发送并在失败时得到反馈，同时避免重连窗口内的静默丢失。
 */

export interface WsRequestResult {
  requestId: string;
  data?: unknown;
  message?: string;
}

interface Pending {
  resolve: (value: WsRequestResult) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT = 15_000;

class WsRequestRegistry {
  private readonly pending = new Map<string, Pending>();

  /**
   * 登记一个待确认的上行请求。
   * @param requestId 上行信封的 requestId（必须由客户端生成并随消息发出）
   * @param timeoutMs 超时毫秒；超时后 reject 并清理
   */
  track(requestId: string, timeoutMs: number = DEFAULT_TIMEOUT): Promise<WsRequestResult> {
    if (!requestId) {
      return Promise.reject(new Error("track 需要非空 requestId"));
    }

    // 同一 requestId 若已在途，先以覆盖方式清理旧的，避免悬挂
    this.cleanup(requestId, new Error("requestId 被新的请求覆盖"));

    return new Promise<WsRequestResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`WS 请求超时未收到回执: requestId=${requestId}`));
      }, timeoutMs);

      this.pending.set(requestId, { resolve, reject, timer });
    });
  }

  /** 收到 ACK_RESP 时调用 */
  resolve(requestId: string, data?: unknown, message?: string): void {
    const p = this.pending.get(requestId);
    if (!p) return;
    this.pending.delete(requestId);
    clearTimeout(p.timer);
    p.resolve({ requestId, data, message });
  }

  /** 收到失败信令时调用 */
  reject(requestId: string, message?: string): void {
    const p = this.pending.get(requestId);
    if (!p) return;
    this.pending.delete(requestId);
    clearTimeout(p.timer);
    p.reject(new Error(message || `WS 请求失败: requestId=${requestId}`));
  }

  /** 静默清理（无 pending 时不做任何事） */
  private cleanup(requestId: string, reason: Error): void {
    const p = this.pending.get(requestId);
    if (!p) return;
    this.pending.delete(requestId);
    clearTimeout(p.timer);
    p.reject(reason);
  }

  get size(): number {
    return this.pending.size;
  }
}

const registry = new WsRequestRegistry();

export function useWsRequest() {
  return {
    track: registry.track.bind(registry),
    resolve: registry.resolve.bind(registry),
    reject: registry.reject.bind(registry),
    get pendingSize() {
      return registry.size;
    },
  };
}

/** 供非组件环境（如 core.ts 分发表）直接使用的单例引用 */
export const wsRequestRegistry = registry;
