import { describe, expect, it } from "vitest";
import { FALLBACK_ACCESS_TTL, normalizeTokenExpiry, parseJwtExpMs, parseJwtSub } from "./jwt";

/** 构造一个仅含指定 payload 的 JWT（签名部分无意义，解析只看 payload） */
function makeJwt(payload: Record<string, unknown>): string {
  const b64 = (o: Record<string, unknown>) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.sig`;
}

describe("parseJwtExpMs", () => {
  it("返回 exp 的毫秒时间戳", () => {
    const expSec = Math.floor(Date.now() / 1000) + 1800;
    expect(parseJwtExpMs(makeJwt({ exp: expSec }))).toBe(expSec * 1000);
  });

  it("无 exp 声明时返回 null", () => {
    expect(parseJwtExpMs(makeJwt({ sub: "10001" }))).toBeNull();
  });

  it("非法/空 token 返回 null", () => {
    expect(parseJwtExpMs(undefined)).toBeNull();
    expect(parseJwtExpMs("")).toBeNull();
    expect(parseJwtExpMs("not-a-jwt")).toBeNull();
    expect(parseJwtExpMs("a.b.c")).toBeNull();
  });
});

describe("parseJwtSub", () => {
  it("解析 sub 为字符串 userId", () => {
    expect(parseJwtSub(makeJwt({ sub: "10001" }))).toBe("10001");
    expect(parseJwtSub(makeJwt({ sub: 10001 }))).toBe("10001");
  });

  it("兼容 userId / uid claim", () => {
    expect(parseJwtSub(makeJwt({ userId: "20002" }))).toBe("20002");
    expect(parseJwtSub(makeJwt({ uid: "30003" }))).toBe("30003");
  });

  it("兼容 username claim（lucky-cloud 的 JwtUtil 只签 username，不签 sub）", () => {
    expect(parseJwtSub(makeJwt({ ver: 0, jti: "x", username: "10001" }))).toBe("10001");
    // sub 仍然优先
    expect(parseJwtSub(makeJwt({ sub: "10001", username: "99999" }))).toBe("10001");
  });

  it("无主体声明或非法 token 返回 null", () => {
    expect(parseJwtSub(makeJwt({ exp: 123 }))).toBeNull();
    expect(parseJwtSub(undefined)).toBeNull();
    expect(parseJwtSub("not-a-jwt")).toBeNull();
    expect(parseJwtSub(makeJwt({ sub: "  " }))).toBeNull();
  });
});

describe("normalizeTokenExpiry", () => {
  it("以 JWT 的 exp 为准，忽略被伪造的 accessExpiresAt", () => {
    const expSec = Math.floor(Date.now() / 1000) + 1500; // 25min
    const fabricated = Date.now() + 7200_000; // 客户端伪造的 2h
    const out = normalizeTokenExpiry({
      accessToken: makeJwt({ exp: expSec }),
      refreshToken: makeJwt({ exp: expSec + 3600 }),
      accessExpiresAt: fabricated,
    });
    expect(out.accessExpiresAt).toBe(expSec * 1000);
    expect(out.accessExpiresAt).not.toBe(fabricated);
    expect(out.refreshExpiresAt).toBe((expSec + 3600) * 1000);
  });

  it("JWT 无 exp 时采用后端提供的未来过期时间", () => {
    const backend = Date.now() + 3600_000;
    const out = normalizeTokenExpiry({
      accessToken: makeJwt({ sub: "x" }),
      refreshToken: makeJwt({ sub: "x" }),
      accessExpiresAt: backend,
    });
    expect(out.accessExpiresAt).toBe(backend);
  });

  it("JWT 与后端都缺失时兜底到保守 TTL", () => {
    const before = Date.now();
    const out = normalizeTokenExpiry({
      accessToken: makeJwt({ sub: "x" }),
      refreshToken: makeJwt({ sub: "x" }),
    });
    expect(out.accessExpiresAt).toBeGreaterThanOrEqual(before + FALLBACK_ACCESS_TTL - 50);
    expect(out.accessExpiresAt).toBeLessThanOrEqual(Date.now() + FALLBACK_ACCESS_TTL + 50);
    expect(out.refreshExpiresAt).toBeUndefined();
  });
});
