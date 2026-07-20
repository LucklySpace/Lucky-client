// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MeetRoomClient, type MeetRoomOptions } from "./meetRoom";

/**
 * 用假 socket 驱动 /live 线协议，无需真实网络。覆盖：join 帧构造、按 type 分发、
 * mediaSession 取值、解析容错、心跳、指数退避重连、主动 close 不再回调/重连。
 */
class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  closeCalls = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((err: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;

  constructor(public url: string) {}

  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closeCalls += 1;
    this.readyState = FakeWebSocket.CLOSED;
  }

  // ---- test drivers ----
  emitOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  emitMessage(payload: unknown) {
    this.onmessage?.({ data: typeof payload === "string" ? payload : JSON.stringify(payload) });
  }
  emitError(err?: unknown) {
    this.onerror?.(err ?? new Event("error"));
  }
  emitClose(ev?: unknown) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.(ev ?? { code: 1006 });
  }

  /** 最后一次 send 的解析结果。 */
  lastSent(): any {
    return JSON.parse(this.sent[this.sent.length - 1]);
  }
  parsedSent(): any[] {
    return this.sent.map(s => JSON.parse(s));
  }
}

/** 收集每个 fake，便于重连断言。 */
let sockets: FakeWebSocket[] = [];

function baseOptions(overrides: Partial<MeetRoomOptions> = {}): MeetRoomOptions {
  return {
    getAccess: async () => "tok.tok.tok",
    roomId: "p2p-10001-10002",
    identity: () => "10001",
    profile: () => ({ userId: "10001", name: "Alice", muted: false, cameraOn: true, role: "participant" }),
    handlers: {},
    socketFactory: (url: string) => {
      const s = new FakeWebSocket(url);
      sockets.push(s);
      return s as unknown as WebSocket;
    },
    ...overrides
  };
}

beforeEach(() => {
  sockets = [];
  vi.stubEnv("VITE_API_MEET_SERVER_WS", "ws://meet.test:19100/live");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("MeetRoomClient — 连接与 join", () => {
  it("connect 拼带 token 的 URL 并在 open 后发出 join 帧", async () => {
    const client = new MeetRoomClient(baseOptions());
    const ok = await client.connect();
    expect(ok).toBe(true);
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe("ws://meet.test:19100/live?token=tok.tok.tok");
    // open 前不应发任何帧
    expect(sockets[0].sent).toHaveLength(0);

    sockets[0].emitOpen();
    const join = sockets[0].lastSent();
    expect(join).toEqual({
      type: "join",
      roomId: "p2p-10001-10002",
      userId: "10001",
      mediaType: "video",
      user: { userId: "10001", name: "Alice", muted: false, cameraOn: true, role: "participant" }
    });
  });

  it("mediaType 可指定为 voice", async () => {
    const client = new MeetRoomClient(baseOptions({ mediaType: "voice" }));
    await client.connect();
    sockets[0].emitOpen();
    expect(sockets[0].lastSent().mediaType).toBe("voice");
  });

  it("identity/profile 惰性求值：连接后解析出的身份也能进 join", async () => {
    let id = "";
    const client = new MeetRoomClient(baseOptions({ identity: () => id, profile: () => ({ userId: id }) }));
    await client.connect();
    id = "10009"; // open 前身份才解析出来
    sockets[0].emitOpen();
    expect(sockets[0].lastSent().userId).toBe("10009");
  });

  it("缺 token 时 connect 返回 false 且不建 socket", async () => {
    const client = new MeetRoomClient(baseOptions({ getAccess: async () => null }));
    const ok = await client.connect();
    expect(ok).toBe(false);
    expect(sockets).toHaveLength(0);
  });

  it("onOpen 在 join 发出后触发", async () => {
    const onOpen = vi.fn(() => {
      // join 已经在回调前发出
      expect(sockets[0].parsedSent().some(m => m.type === "join")).toBe(true);
    });
    const client = new MeetRoomClient(baseOptions({ handlers: { onOpen } }));
    await client.connect();
    sockets[0].emitOpen();
    expect(onOpen).toHaveBeenCalledOnce();
  });
});

describe("MeetRoomClient — 消息分发", () => {
  async function connected(handlers: MeetRoomOptions["handlers"]) {
    const client = new MeetRoomClient(baseOptions({ handlers }));
    await client.connect();
    sockets[0].emitOpen();
    return { client, socket: sockets[0] };
  }

  it("按 type 路由 join/update/leave/signal/heartbeat", async () => {
    const h = {
      onJoin: vi.fn(),
      onUpdate: vi.fn(),
      onLeave: vi.fn(),
      onSignal: vi.fn(),
      onHeartbeat: vi.fn()
    };
    const { socket } = await connected(h);
    socket.emitMessage({ type: "join", users: [{ userId: "10002" }] });
    socket.emitMessage({ type: "update", user: { userId: "10002" } });
    socket.emitMessage({ type: "leave", userId: "10002" });
    socket.emitMessage({ type: "signal", userId: "10002", body: "hi" });
    socket.emitMessage({ type: "heartbeat" });

    expect(h.onJoin).toHaveBeenCalledWith({ type: "join", users: [{ userId: "10002" }] });
    expect(h.onUpdate).toHaveBeenCalledWith({ type: "update", user: { userId: "10002" } });
    expect(h.onLeave).toHaveBeenCalledWith({ type: "leave", userId: "10002" });
    expect(h.onSignal).toHaveBeenCalledWith({ type: "signal", userId: "10002", body: "hi" });
    expect(h.onHeartbeat).toHaveBeenCalledOnce();
  });

  it("mediaSession 取出内层 session 再回调", async () => {
    const onMediaSession = vi.fn();
    const session = { provider: "livekit", roomId: "r", identity: "10001" };
    const { socket } = await connected({ onMediaSession });
    socket.emitMessage({ type: "mediaSession", mediaSession: session });
    expect(onMediaSession).toHaveBeenCalledWith(session, { type: "mediaSession", mediaSession: session });
  });

  it("mediaSession 缺内层 session 时不回调", async () => {
    const onMediaSession = vi.fn();
    const { socket } = await connected({ onMediaSession });
    socket.emitMessage({ type: "mediaSession" });
    expect(onMediaSession).not.toHaveBeenCalled();
  });

  it("未知类型走 onUnknown", async () => {
    const onUnknown = vi.fn();
    const { socket } = await connected({ onUnknown });
    socket.emitMessage({ type: "wat" });
    expect(onUnknown).toHaveBeenCalledWith({ type: "wat" });
  });

  it("非法 JSON 触发 onParseError（非 onError）且不抛", async () => {
    const onParseError = vi.fn();
    const onError = vi.fn();
    const { socket } = await connected({ onParseError, onError });
    expect(() => socket.emitMessage("}{not json")).not.toThrow();
    expect(onParseError).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it("传输层 error 事件走 onError（与解析失败区分）", async () => {
    const onError = vi.fn();
    const onParseError = vi.fn();
    const { socket } = await connected({ onError, onParseError });
    socket.emitError(new Event("error"));
    expect(onError).toHaveBeenCalledOnce();
    expect(onParseError).not.toHaveBeenCalled();
  });
});

describe("MeetRoomClient — send / isOpen", () => {
  it("未 open 时 send 丢弃返回 false，open 后返回 true", async () => {
    const client = new MeetRoomClient(baseOptions());
    await client.connect();
    expect(client.isOpen()).toBe(false);
    expect(client.send({ type: "leave" })).toBe(false);
    expect(sockets[0].sent).toHaveLength(0);

    sockets[0].emitOpen(); // 发出 join
    expect(client.isOpen()).toBe(true);
    expect(client.send({ type: "leave", roomId: "r" })).toBe(true);
    expect(sockets[0].lastSent()).toEqual({ type: "leave", roomId: "r" });
  });
});

describe("MeetRoomClient — 心跳", () => {
  it("配置 heartbeatMs 后按间隔发心跳帧", async () => {
    vi.useFakeTimers();
    const client = new MeetRoomClient(baseOptions({ heartbeatMs: 5000 }));
    await client.connect();
    sockets[0].emitOpen();
    const before = sockets[0].sent.length;

    vi.advanceTimersByTime(5000);
    vi.advanceTimersByTime(5000);
    const beats = sockets[0].parsedSent().filter(m => m.type === "heartbeat");
    expect(beats).toHaveLength(2);
    expect(beats[0]).toEqual({ type: "heartbeat", roomId: "p2p-10001-10002", userId: "10001" });
    expect(sockets[0].sent.length).toBe(before + 2);
  });

  it("不配置 heartbeatMs 时不发心跳", async () => {
    vi.useFakeTimers();
    const client = new MeetRoomClient(baseOptions());
    await client.connect();
    sockets[0].emitOpen();
    vi.advanceTimersByTime(60000);
    expect(sockets[0].parsedSent().some(m => m.type === "heartbeat")).toBe(false);
  });
});

describe("MeetRoomClient — 重连", () => {
  it("非主动断开按指数退避重连，达上限后触发耗尽回调", async () => {
    vi.useFakeTimers();
    const onReconnecting = vi.fn();
    const onReconnectExhausted = vi.fn();
    const onClose = vi.fn();
    const client = new MeetRoomClient(
      baseOptions({
        reconnect: { maxAttempts: 2, initialDelayMs: 1000 },
        onReconnecting,
        onReconnectExhausted,
        handlers: { onClose }
      })
    );
    await client.connect();
    sockets[0].emitOpen();

    // 第一次断开 → 调度第 1 次重连（1000ms）
    sockets[0].emitClose();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onReconnecting).toHaveBeenNthCalledWith(1, 1, 1000);

    // 重连出的 socket 始终连不上（不 emitOpen），退避应逐次翻倍
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(2); // 重新构造了 socket
    sockets[1].emitClose(); // 又断（未 open，计数不归零）→ 第 2 次（2000ms）
    expect(onReconnecting).toHaveBeenNthCalledWith(2, 2, 2000);

    await vi.advanceTimersByTimeAsync(2000);
    expect(sockets).toHaveLength(3);
    sockets[2].emitClose(); // 第三次断开 → 超过 maxAttempts=2，耗尽
    expect(onReconnectExhausted).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(3);
  });

  it("重连成功后 attempts 归零（open 重置计数）", async () => {
    vi.useFakeTimers();
    const onReconnecting = vi.fn();
    const client = new MeetRoomClient(
      baseOptions({ reconnect: { maxAttempts: 5, initialDelayMs: 1000 }, onReconnecting })
    );
    await client.connect();
    sockets[0].emitOpen();

    sockets[0].emitClose();
    await vi.advanceTimersByTimeAsync(1000);
    sockets[1].emitOpen(); // 重连成功 → 计数归零

    sockets[1].emitClose();
    // 归零后再断，仍应是「第 1 次、1000ms」而非 2000ms
    expect(onReconnecting).toHaveBeenLastCalledWith(1, 1000);
  });

  it("未配置 reconnect 时断开不重连", async () => {
    vi.useFakeTimers();
    const client = new MeetRoomClient(baseOptions());
    await client.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose();
    await vi.advanceTimersByTimeAsync(10000);
    expect(sockets).toHaveLength(1);
  });
});

describe("MeetRoomClient — 主动 close", () => {
  it("close 后停心跳、不再回调 onClose、不再重连", async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const onReconnecting = vi.fn();
    const client = new MeetRoomClient(
      baseOptions({
        heartbeatMs: 5000,
        reconnect: { maxAttempts: 3, initialDelayMs: 1000 },
        onReconnecting,
        handlers: { onClose }
      })
    );
    await client.connect();
    sockets[0].emitOpen();

    client.close();
    expect(sockets[0].closeCalls).toBe(1);
    expect(client.isOpen()).toBe(false);

    // 底层 onclose 事件回来也不应触发 onClose / 重连
    sockets[0].emitClose();
    expect(onClose).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10000);
    expect(onReconnecting).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(1);

    // 心跳已停
    expect(sockets[0].parsedSent().some(m => m.type === "heartbeat")).toBe(false);
  });

  it("close 幂等，多次调用不抛", async () => {
    const client = new MeetRoomClient(baseOptions());
    await client.connect();
    sockets[0].emitOpen();
    expect(() => {
      client.close();
      client.close();
    }).not.toThrow();
  });
});
