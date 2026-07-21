import { describe, expect, it } from "vitest";

import { newP2PRoomId } from "./index";

// 房间号=call-p2p-<media>-<uuid>（自描述+不编码 userId）；前缀须与后端 Constants.P2P_ROOM_PREFIX 一致
describe("newP2PRoomId 自描述房间号", () => {
  it("带 call-p2p-<media>- 前缀、每次唯一、媒体类型可读", () => {
    const a = newP2PRoomId("video");
    const b = newP2PRoomId("video");
    expect(a.startsWith("call-p2p-video-")).toBe(true);
    expect(newP2PRoomId("voice").startsWith("call-p2p-voice-")).toBe(true);
    expect(a).not.toBe(b);
  });

  it("不含参与者 userId（不可被第三方从房间号反推）", () => {
    const room = newP2PRoomId("video");
    expect(room).not.toContain("10001");
    expect(room.length).toBeGreaterThan("call-p2p-video-".length);
  });
});
