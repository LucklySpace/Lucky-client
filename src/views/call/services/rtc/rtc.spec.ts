import { describe, expect, it, vi } from "vitest";

// 避免导入链触发真实 logger 副作用
vi.mock("@/hooks/useLogger", () => {
  const noop = vi.fn();
  return { logger: { info: noop, warn: noop, error: noop, debug: noop } };
});

import { buildP2PRoomId, createRtcProvider, srsMediaUrl, srsStreamName } from "./index";
import { LiveKitProvider } from "./LiveKitProvider";
import { SrsProvider } from "./SrsProvider";
import type { MediaSession } from "./types";

const srsSession = (): MediaSession => ({
  provider: "srs",
  roomId: "100",
  identity: "10001",
  srs: {
    whipUrl: "http://srs:1985/rtc/v1/whip/",
    whepUrl: "http://srs:1985/rtc/v1/whep/",
    app: "live",
    streamPrefix: "100",
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    expiresAt: 0,
  },
});

const livekitSession = (): MediaSession => ({
  provider: "livekit",
  roomId: "100",
  identity: "10001",
  livekit: { serverUrl: "ws://livekit:7880", room: "im-call-100", token: "t.t.t", expiresAt: 0 },
});

describe("createRtcProvider 按 provider 选实现", () => {
  it("provider=srs 返回 SrsProvider", () => {
    const p = createRtcProvider(srsSession());
    expect(p).toBeInstanceOf(SrsProvider);
    expect(p.provider).toBe("srs");
  });

  it("provider=livekit 返回 LiveKitProvider", () => {
    const p = createRtcProvider(livekitSession());
    expect(p).toBeInstanceOf(LiveKitProvider);
    expect(p.provider).toBe("livekit");
  });

  it("未知 provider 回退 LiveKit", () => {
    const p = createRtcProvider({ ...livekitSession(), provider: "x" as any });
    expect(p).toBeInstanceOf(LiveKitProvider);
  });
});

describe("SRS WHIP/WHEP 地址与流名拼装", () => {
  it("srsStreamName = {prefix}-{identity}", () => {
    expect(srsStreamName("100", "10001")).toBe("100-10001");
  });

  it("srsMediaUrl 追加 app/stream 查询", () => {
    expect(srsMediaUrl("http://srs:1985/rtc/v1/whip/", "live", "100-10001")).toBe(
      "http://srs:1985/rtc/v1/whip/?app=live&stream=100-10001"
    );
  });

  it("srsMediaUrl 在已有查询串上用 & 拼接", () => {
    expect(srsMediaUrl("http://srs/whip?x=1", "live", "s")).toBe("http://srs/whip?x=1&app=live&stream=s");
  });

  it("流名做 URL 编码", () => {
    expect(srsMediaUrl("http://srs/whep/", "live", "room a")).toContain("stream=room%20a");
  });
});

// 与后端 MessageServiceImpl.p2pRoomId 逐字一致：p2p-<两 id 字典序升序>
describe("buildP2PRoomId 确定性 + 后端对齐", () => {
  it("两个方向得到同一房间", () => {
    expect(buildP2PRoomId("10002", "10001")).toBe("p2p-10001-10002");
    expect(buildP2PRoomId("10001", "10002")).toBe("p2p-10001-10002");
  });

  it("数字与字符串入参一致", () => {
    expect(buildP2PRoomId(10001, 10002)).toBe(buildP2PRoomId("10001", "10002"));
  });
});
