import { describe, expect, it, vi } from "vitest";

// 避免导入链触发真实 logger 副作用
vi.mock("@/hooks/useLogger", () => {
  const noop = vi.fn();
  return { logger: { info: noop, warn: noop, error: noop, debug: noop } };
});

import { buildP2PRoomId, createRtcProvider } from "./index";
import { LiveKitProvider } from "./LiveKitProvider";
import type { MediaSession } from "./types";

const livekitSession = (): MediaSession => ({
  provider: "livekit",
  roomId: "100",
  identity: "10001",
  livekit: { serverUrl: "ws://livekit:7880", room: "im-call-100", token: "t.t.t", expiresAt: 0 },
});

describe("createRtcProvider（仅 LiveKit，SRS 链路已移除）", () => {
  it("provider=livekit 返回 LiveKitProvider", () => {
    const p = createRtcProvider(livekitSession());
    expect(p).toBeInstanceOf(LiveKitProvider);
    expect(p.provider).toBe("livekit");
  });

  it("未知 provider 也回落 LiveKit（协议接缝，不抛错）", () => {
    const p = createRtcProvider({ ...livekitSession(), provider: "x" as any });
    expect(p).toBeInstanceOf(LiveKitProvider);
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
