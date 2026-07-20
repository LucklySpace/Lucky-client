import { describe, expect, it } from "vitest";
import { resolveP2PEndAction } from "./callTermination";

describe("resolveP2PEndAction", () => {
  it("主叫在对方接听前结束属于 cancel", () => {
    expect(resolveP2PEndAction({
      established: false,
      connected: false,
      initiatorId: "10001",
      selfId: "10001"
    })).toBe("cancel");
  });

  it("被叫在 ESTABLISHING 阶段结束必须使用 hangup", () => {
    expect(resolveP2PEndAction({
      established: false,
      connected: false,
      initiatorId: "10001",
      selfId: "10002"
    })).toBe("hangup");
  });

  it("接通后任意一方结束均为 hangup", () => {
    expect(resolveP2PEndAction({
      established: true,
      connected: true,
      initiatorId: "10001",
      selfId: "10001"
    })).toBe("hangup");
    expect(resolveP2PEndAction({
      established: true,
      connected: true,
      initiatorId: "10001",
      selfId: "10002"
    })).toBe("hangup");
  });

  it("身份不完整时采用可由任意参与者执行的 hangup 安全收敛", () => {
    expect(resolveP2PEndAction({
      established: false,
      connected: false,
      initiatorId: "",
      selfId: ""
    })).toBe("hangup");
  });
});
