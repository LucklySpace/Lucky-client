import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useLogger", () => {
  const noop = vi.fn();
  return { logger: { info: noop, warn: noop, error: noop, debug: noop } };
});

import { SrsProvider } from "./SrsProvider";

/** 最小 RTCPeerConnection 替身：只覆盖订阅路径用到的方法。 */
class FakePC {
  connectionState = "new";
  ontrack: ((ev: any) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  addTransceiver = vi.fn();
  getSenders = () => [] as any[];
  close = vi.fn();
  createOffer = vi.fn(async () => ({ sdp: "offer-sdp" }));
  setLocalDescription = vi.fn(async () => undefined);
  setRemoteDescription = vi.fn(async () => undefined);
}

const srsConfig = {
  whipUrl: "http://srs/whip/",
  whepUrl: "http://srs/whep/",
  app: "live",
  streamPrefix: "100",
  iceServers: [],
  expiresAt: 0,
};

/** 直接注入内部 srs/selfId，绕过 connect（避免 mock getUserMedia/publish）。 */
function primedProvider(): SrsProvider {
  const p = new SrsProvider();
  (p as any).srs = srsConfig;
  (p as any).selfId = "self";
  return p;
}

describe("SrsProvider WHEP 订阅重试补偿", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as any).RTCPeerConnection = FakePC as any;
    (globalThis as any).MediaStream = class {
      addTrack() {}
    } as any;
    fetchMock = vi.fn();
    (globalThis as any).fetch = fetchMock;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("对端未推流(WHEP 失败)时带退避重试，达上限后放弃", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 } as any);
    const p = primedProvider();

    p.syncRoster(["self", "peer"]); // 触发首次订阅
    await vi.advanceTimersByTimeAsync(0); // 冲刷首次订阅的微任务
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 推进足够长时间，让 8 次退避重试全部触发（base 800ms，上限 8000ms，指数退避）
    await vi.advanceTimersByTimeAsync(60_000);

    // 初次 1 次 + 上限 8 次重试 = 9 次 WHEP 请求，之后停止
    expect(fetchMock).toHaveBeenCalledTimes(9);
    const callsAfterGiveUp = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterGiveUp); // 不再重试
  });

  it("重试期间对端上线(WHEP 成功)则停止重试", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 404 } as any) // 首次失败
      .mockResolvedValue({ ok: true, text: async () => "answer-sdp" } as any); // 之后成功
    const p = primedProvider();

    p.syncRoster(["self", "peer"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000); // 第一次重试 → 成功
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(p.getRemoteStream("peer")).not.toBeNull();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2); // 成功后不再重试
  });

  it("对端离开则取消挂起的重试", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 } as any);
    const p = primedProvider();

    p.syncRoster(["self", "peer"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 对端离开：花名册不再含 peer
    p.syncRoster(["self"]);
    await vi.advanceTimersByTimeAsync(60_000);

    // 离开后不应再有任何重试请求
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
