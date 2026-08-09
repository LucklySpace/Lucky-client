import { storage } from "@/utils/Storage";

export interface ConnectRouting {
  region: string;
  wsEndpoint: string;
  wsFallbackEndpoints: string[];
}

const STORAGE_KEY = "connectRouting";

function normalizeEndpoint(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "ws:" && url.protocol !== "wss:") return null;
    if (!url.hostname || url.username || url.password || url.search || url.hash) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function parseConnectRouting(response: unknown): ConnectRouting {
  const raw = response as Record<string, unknown> | null;
  const primary = normalizeEndpoint(raw?.wsEndpoint);
  if (!primary) throw new Error("登录响应缺少有效的 wsEndpoint");

  const fallbacks = Array.isArray(raw?.wsFallbackEndpoints)
    ? raw.wsFallbackEndpoints.map(normalizeEndpoint).filter((item): item is string => item !== null)
    : [];
  const unique = [...new Set(fallbacks)].filter((endpoint) => endpoint !== primary);
  return {
    region: typeof raw?.region === "string" && raw.region.trim() ? raw.region.trim() : "unknown",
    wsEndpoint: primary,
    wsFallbackEndpoints: unique,
  };
}

export function saveConnectRouting(response: unknown): ConnectRouting {
  const routing = parseConnectRouting(response);
  storage.setUser(STORAGE_KEY, routing);
  return routing;
}

export function loadWsEndpoints(buildFallback?: string): string[] {
  const saved = storage.getUser<ConnectRouting | null>(STORAGE_KEY, null);
  const candidates = saved
    ? [saved.wsEndpoint, ...(saved.wsFallbackEndpoints ?? [])]
        .map(normalizeEndpoint)
        .filter((item): item is string => item !== null)
    : [];
  const fallback = normalizeEndpoint(buildFallback);
  if (fallback) candidates.push(fallback);
  return [...new Set(candidates)];
}

export function clearConnectRouting(): void {
  storage.removeUser(STORAGE_KEY);
}
