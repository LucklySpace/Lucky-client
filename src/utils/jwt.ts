/**
 * 纯函数：JWT 解析与令牌过期归一化（无 Tauri / 环境依赖，便于单测）。
 */

/** JWT 无 exp 时的兜底有效期（保守，促使尽快刷新） */
export const FALLBACK_ACCESS_TTL = 10 * 60 * 1000;

/** 归一化过期时间所需的最小令牌形状 */
export interface TokenExpiryInput {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt?: number;
  refreshExpiresAt?: number;
}

/**
 * 解析 JWT payload（第二段）为对象；非 JWT / 解析失败返回 null。
 * 抽出为共享函数，供 exp / sub 等 claim 提取复用，避免各处重复 base64url 解码逻辑。
 */
export function parseJwtPayload(token?: string): Record<string, unknown> | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    let b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    b64 += "=".repeat((4 - (b64.length % 4)) % 4);
    const json = decodeURIComponent(
      atob(b64)
        .split("")
        .map((c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0"))
        .join("")
    );
    const payload = JSON.parse(json);
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

/**
 * 解析 JWT 的 exp（秒）为毫秒时间戳；解析失败返回 null。
 * exp 是服务端校验令牌有效性的真实依据，据此设定过期时间可避免"客户端以为有效、服务端已拒绝"。
 */
export function parseJwtExpMs(token?: string): number | null {
  const payload = parseJwtPayload(token);
  return payload && typeof payload.exp === "number" ? (payload.exp as number) * 1000 : null;
}

/**
 * 解析 JWT 的 subject（用户标识）。优先 `sub`，兼容后端可能使用的 `userId`/`uid`/`username` claim。
 * 用作 userId 的最后兜底来源，防止 storage.userId 与令牌主体漂移（切号/刷新时尤为关键）。
 *
 * 注意 `username`：lucky-cloud 的 JwtUtil.createToken 把用户标识写在 `username` 里且**不签发 sub**
 * （服务端一律用 JwtUtil.getUsername 取身份），漏掉它这个兜底就是形同虚设。
 */
export function parseJwtSub(token?: string): string | null {
  const payload = parseJwtPayload(token);
  if (!payload) return null;
  const raw = payload.sub ?? payload.userId ?? payload.uid ?? payload.username;
  if (raw === null || raw === undefined) return null;
  const sub = String(raw).trim();
  return sub ? sub : null;
}

/**
 * 归一化令牌过期时间：优先采用 JWT 内的 exp（服务端真实依据），
 * 其次采用后端显式返回的过期时间，最后兜底一个保守值。
 */
export function normalizeTokenExpiry<T extends TokenExpiryInput>(
  p: T
): T & { accessExpiresAt: number; refreshExpiresAt?: number } {
  const now = Date.now();
  const accessExpiresAt =
    parseJwtExpMs(p.accessToken) ??
    (p.accessExpiresAt && p.accessExpiresAt > now ? p.accessExpiresAt : now + FALLBACK_ACCESS_TTL);
  const refreshExpiresAt =
    parseJwtExpMs(p.refreshToken) ??
    (p.refreshExpiresAt && p.refreshExpiresAt > now ? p.refreshExpiresAt : undefined);
  return { ...p, accessExpiresAt, refreshExpiresAt };
}
