/**
 * 表情元数据注册表（id → {url,name}）
 *
 * 高并发优化：表情消息体只存 stickerId 时（老消息 / 未随体下发 url），渲染需把 id 解析成 url。
 * 直接每条消息发一次 GetEmojiInfo 会在群聊刷屏时打爆后端。这里做三件事：
 * - 会话内缓存：同一表情复用 → 命中即返回，0 请求。
 * - 并发去重：多个气泡同时请求同一 id → 只解析一次。
 * - 微批量：把一小段时间窗（一帧）内不同 id 的请求合并成一次 GetEmojiInfoBatch。
 *
 * 新消息已随体带 url（见发送端），不会走到这里；本表主要服务老消息与兜底。
 */

import api from "@/api/index";
import { logger } from "@/hooks/useLogger";
import { storage } from "@/utils/Storage";

export interface StickerMeta {
  url: string;
  name?: string;
}

const cache = new Map<string, StickerMeta>();
/** 等待解析的 id → 其回调列表（并发去重）。 */
let pending = new Map<string, Array<(m: StickerMeta | null) => void>>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/** 单次批量请求的 id 上限，超出则分片，避免超长 URL / 请求体。 */
const BATCH_LIMIT = 100;
/** 合并窗口（ms）：一帧内的请求合并为一次。 */
const BATCH_WINDOW = 16;

/** 预热：把已知的表情（如表情包/收藏列表项）灌入缓存，后续这些表情渲染 0 请求。 */
export function primeStickers(items: Array<{ stickerId?: string; url?: string; name?: string }>): void {
  for (const it of items) {
    if (it?.stickerId && it.url) cache.set(it.stickerId, { url: it.url, name: it.name });
  }
}

/** 同步取缓存（命中才有值）。 */
export function getCachedSticker(id: string): StickerMeta | undefined {
  return cache.get(id);
}

/** 已预热收藏的用户 id（按用户去重，切号自动重灌）。 */
let favoritesPreloadedUserId = "";

/**
 * 预热当前用户的收藏（id→url）到注册表：救回「只带 id」的老收藏消息。
 * 收藏 id 不在表情表，后端无法解析，只能靠本地收藏列表补全（仅本人自己的消息可救）。
 */
export async function preloadFavorites(): Promise<void> {
  const userId = storage.get<string>("userId", "");
  if (!userId || favoritesPreloadedUserId === userId) return;
  favoritesPreloadedUserId = userId;
  try {
    const list = await api.GetFavoriteStickers(userId);
    primeStickers(
      (Array.isArray(list) ? list : []).map((f: { id?: string; url?: string; name?: string }) => ({
        stickerId: f.id,
        url: f.url,
        name: f.name,
      }))
    );
  } catch (error) {
    favoritesPreloadedUserId = ""; // 允许下次重试
    logger.warn("sticker-registry", "预热收藏失败", error);
  }
}

/** 清空注册表（登出/切号）：避免上一账号的表情/收藏映射残留。 */
export function clearStickerRegistry(): void {
  cache.clear();
  pending.clear();
  favoritesPreloadedUserId = "";
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

/** 解析单个表情：命中缓存立即返回，否则进入微批量合并解析。 */
export function resolveSticker(id: string): Promise<StickerMeta | null> {
  if (!id) return Promise.resolve(null);
  const hit = cache.get(id);
  if (hit) return Promise.resolve(hit);

  return new Promise((resolve) => {
    const arr = pending.get(id);
    if (arr) arr.push(resolve);
    else pending.set(id, [resolve]);
    scheduleFlush();
  });
}

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(flush, BATCH_WINDOW);
}

async function flush(): Promise<void> {
  flushTimer = null;
  if (!pending.size) return;
  // 交换出本轮待解析集合，后续新请求进入下一轮
  const waiters = pending;
  pending = new Map();
  const ids = [...waiters.keys()];

  // 分片批量请求
  for (let i = 0; i < ids.length; i += BATCH_LIMIT) {
    const chunk = ids.slice(i, i + BATCH_LIMIT);
    let found: Map<string, StickerMeta>;
    try {
      const list = (await api.GetEmojiInfoBatch(chunk)) as Array<{ stickerId?: string; url?: string; name?: string }>;
      found = toMetaMap(list);
    } catch (error) {
      // 批量端点不可用（如后端未部署）→ 回退逐个解析，保证老后端也能工作
      logger.warn("sticker-registry", "批量解析失败，回退单条", error);
      found = await resolveIndividually(chunk);
    }
    for (const id of chunk) {
      const meta = found.get(id) ?? null;
      if (meta) cache.set(id, meta);
      waiters.get(id)?.forEach((cb) => cb(meta));
    }
  }
}

function toMetaMap(list: unknown): Map<string, StickerMeta> {
  const map = new Map<string, StickerMeta>();
  for (const s of Array.isArray(list) ? list : []) {
    const it = s as { stickerId?: string; url?: string; name?: string };
    if (it?.stickerId && it.url) map.set(it.stickerId, { url: it.url, name: it.name });
  }
  return map;
}

/** 逐个 GetEmojiInfo 兜底（批量端点缺失时）。并发解析，单条失败忽略。 */
async function resolveIndividually(ids: string[]): Promise<Map<string, StickerMeta>> {
  const map = new Map<string, StickerMeta>();
  await Promise.all(
    ids.map(async (id) => {
      try {
        const s = (await api.GetEmojiInfo(id)) as { stickerId?: string; url?: string; name?: string };
        if (s?.url) map.set(id, { url: s.url, name: s.name });
      } catch {
        // 单条失败（如收藏 id 不在表情表）忽略
      }
    })
  );
  return map;
}
