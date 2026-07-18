import { describe, expect, it } from "vitest";
import { resolveCallIdentity } from "./callIdentity";

function jwt(payload: Record<string, unknown>) {
  const encoded = btoa(JSON.stringify(payload)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `header.${encoded}.signature`;
}

describe("resolveCallIdentity", () => {
  it("独立来电窗口 userStore 为空时保留同账号通话快照", () => {
    expect(resolveCallIdentity({
      live: { userId: "", name: "" },
      existing: { userId: "10001", name: "Alice", avatar: "alice.png" }
    })).toEqual({ userId: "10001", name: "Alice", avatar: "alice.png" });
  });

  it("优先使用令牌身份并丢弃不同账号的旧快照资料", () => {
    expect(resolveCallIdentity({
      live: { userId: "", name: "" },
      existing: { userId: "old-user", name: "Old", avatar: "old.png" },
      persistedUserId: "persisted-user",
      accessToken: jwt({ username: "10001" })
    })).toEqual({ userId: "10001", name: "", avatar: undefined });
  });

  it("令牌不可用时使用登录持久化身份", () => {
    expect(resolveCallIdentity({ persistedUserId: "10001" }).userId).toBe("10001");
  });

  it("当前窗口身份最优先并保留实时资料", () => {
    expect(resolveCallIdentity({
      live: { userId: "10002", name: "Bob", avatar: "bob.png" },
      existing: { userId: "10001", name: "Alice" },
      persistedUserId: "10001",
      accessToken: jwt({ username: "10001" })
    })).toEqual({ userId: "10002", name: "Bob", avatar: "bob.png" });
  });
});
