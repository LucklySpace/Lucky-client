import { afterEach, describe, expect, it, vi } from "vitest";
import { useWsRequest } from "./useWsRequest";

const { track, resolve, reject } = useWsRequest();

afterEach(() => {
  vi.useRealTimers();
});

describe("useWsRequest", () => {
  it("track 后 resolve 兑现携带 requestId 与 data", async () => {
    const p = track("req-1", 1000);
    resolve("req-1", { messageId: "m1" }, "ok");
    await expect(p).resolves.toEqual({ requestId: "req-1", data: { messageId: "m1" }, message: "ok" });
  });

  it("track 后 reject 以原因拒绝", async () => {
    const p = track("req-2", 1000);
    reject("req-2", "禁言中");
    await expect(p).rejects.toThrow("禁言中");
  });

  it("超时未回执则自动 reject", async () => {
    vi.useFakeTimers();
    const p = track("req-3", 5000);
    const assertion = expect(p).rejects.toThrow(/超时/);
    vi.advanceTimersByTime(5001);
    await assertion;
  });

  it("空 requestId 直接 reject", async () => {
    await expect(track("", 1000)).rejects.toThrow();
  });

  it("resolve/reject 未知 requestId 不抛错、无副作用", () => {
    expect(() => resolve("nope", {})).not.toThrow();
    expect(() => reject("nope", "x")).not.toThrow();
  });

  it("同一 requestId 重复 track 会使旧 promise 失效", async () => {
    const first = track("dup", 1000);
    const firstAssertion = expect(first).rejects.toThrow(/覆盖/);
    const second = track("dup", 1000);
    resolve("dup", { ok: true });
    await firstAssertion;
    await expect(second).resolves.toMatchObject({ requestId: "dup" });
  });
});
