import { describe, expect, it } from "vitest";

import { buildP2PRoomId } from "./index";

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
