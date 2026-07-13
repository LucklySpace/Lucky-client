/**
 * 媒体缓存引擎（单一底座）
 *
 * 设计要点（对标主流桌面 IM 的媒体缓存）：
 * - 分用户隔离：文件落在 appCacheDir/media/{userId}/{category}/{分片}/{hash}.{ext}，
 *   切号/登出互不可见；appCacheDir 是 OS 认定的「可回收」目录。
 * - 内容寻址 + 稳定 key：hash 基于「剥掉 query/签名后的 URL」，presigned 变签名仍命中同一份。
 * - 分片：按 hash 前 2 位 hex 建子目录，避免单目录文件爆量。
 * - 元数据索引：每用户独立 media-cache.db（plugin-sql），与消息库解耦，可随缓存一起丢。
 * - LRU + 配额：默认上限（可配置），写入后超限按 last_access_at 淘汰非 pinned 至低水位。
 *   sticker/avatar 标 pinned，不被 LRU 淘汰，只能显式清理。
 * - 原子写：下载交给 Rust media_download（*.tmp + rename），杜绝崩溃留半文件。
 * - 并发去重：同一 key 只下载一次。
 *
 * 旧的 useImageCache / media store / Image.ts 已降级为本引擎的适配器。
 */

import { logger } from "@/hooks/useLogger";
import { storage } from "@/utils/Storage";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { appCacheDir, join } from "@tauri-apps/api/path";
import { mkdir, remove } from "@tauri-apps/plugin-fs";
import Database from "@tauri-apps/plugin-sql";
import SparkMD5 from "spark-md5";

export type MediaCategory = "image" | "sticker" | "avatar" | "thumb" | "file" | "video" | "audio";

/** 不参与 LRU 淘汰的类目（表情/头像体积小、复用率高，常驻）。 */
const PINNED_CATEGORIES: ReadonlySet<MediaCategory> = new Set(["sticker", "avatar"]);

/** 配额默认值（MB）；用户可在设置里调整，持久化在本地。 */
const DEFAULT_QUOTA_MB = 1536; // 1.5 GB
const QUOTA_STORAGE_KEY = "mediaCacheQuotaMB";
/** 淘汰到低水位（配额的比例），避免每写一条都触发淘汰。 */
const LOW_WATERMARK = 0.8;
/** last_access_at 写回的节流窗口（ms），避免高频命中打爆 DB。 */
const TOUCH_THROTTLE_MS = 60_000;

interface MediaMeta {
  path: string;
  size: number;
  mime?: string | null;
}

interface EntryRow {
  key: string;
  category: string;
  path: string;
  size: number;
  mime: string | null;
  pinned: number;
  last_access_at: number;
}

export interface CacheStats {
  total: number;
  count: number;
  byCategory: Record<string, { size: number; count: number }>;
}

class MediaCacheEngine {
  private userId = "";
  private root = "";
  private db: Database | null = null;
  private initPromise: Promise<void> | null = null;

  private readonly inflight = new Map<string, Promise<string>>();
  private readonly lastTouch = new Map<string, number>();
  private evicting = false;
  private quotaTimer: ReturnType<typeof setTimeout> | null = null;

  // ==================== 生命周期 ====================

  /** 按用户初始化（登录/切号时调用）。幂等：同一 userId 重复调用直接返回。 */
  async init(userId?: string): Promise<void> {
    const uid = (userId || storage.get("userId") || "").toString();
    if (!uid) return; // 未登录：resolve 会走回退（返回原始 URL）
    if (this.userId === uid && this.db) return;
    if (this.initPromise && this.userId === uid) return this.initPromise;
    this.initPromise = this._init(uid);
    return this.initPromise;
  }

  private async _init(uid: string): Promise<void> {
    // 切换用户：先关掉旧库
    if (this.db && this.userId !== uid) await this.close();

    this.userId = uid;
    const base = await appCacheDir();
    this.root = await join(base, "media", uid);
    // Database.load 不会自动创建父目录，首次需先建根目录，否则打开库失败
    await mkdir(this.root, { recursive: true }).catch(() => void 0);

    const dbPath = await join(this.root, "media-cache.db");
    this.db = await Database.load(`sqlite:${dbPath}`);
    await this.db.execute(
      `CREATE TABLE IF NOT EXISTS entry (
         key TEXT PRIMARY KEY,
         category TEXT NOT NULL,
         path TEXT NOT NULL,
         size INTEGER NOT NULL DEFAULT 0,
         mime TEXT,
         pinned INTEGER NOT NULL DEFAULT 0,
         created_at INTEGER NOT NULL,
         last_access_at INTEGER NOT NULL
       )`
    );
    // 淘汰扫描按 (pinned, last_access_at) 走索引
    await this.db.execute(
      `CREATE INDEX IF NOT EXISTS idx_entry_lru ON entry (pinned, last_access_at)`
    );
  }

  /** 关闭当前用户的库句柄（登出/切号）。不删除文件——主流做法是保留缓存以便快速重登。 */
  async close(): Promise<void> {
    const db = this.db;
    this.db = null;
    this.userId = "";
    this.root = "";
    this.initPromise = null;
    this.inflight.clear();
    this.lastTouch.clear();
    if (this.quotaTimer) {
      clearTimeout(this.quotaTimer);
      this.quotaTimer = null;
    }
    try {
      await db?.close();
    } catch (e) {
      logger.warn("media-cache", "关闭缓存库失败", e);
    }
  }

  private get ready(): boolean {
    return !!(this.db && this.root);
  }

  // ==================== 解析 ====================

  /**
   * 解析为可在 <img>/<video> 直接使用的地址：命中返回本地 asset 地址，未命中/失败回退原始 URL。
   */
  async resolveSrc(url: string, category: MediaCategory): Promise<string> {
    const path = await this.resolvePath(url, category);
    return path ? convertFileSrc(path) : url;
  }

  /**
   * 解析为本地文件系统路径（供 readFile/复制到剪贴板等使用）：命中/成功缓存返回本地路径，
   * 未就绪或失败返回空串（调用方据此回退）。
   */
  async resolvePath(url: string, category: MediaCategory): Promise<string> {
    if (!url || !this.ready) return "";
    // 已经是本地 asset 地址：直接放行
    if (url.startsWith("asset:") || url.includes("asset.localhost")) return "";

    const key = this.hash(this.stableKey(url));

    const running = this.inflight.get(key);
    if (running) return running;

    const task = this._resolve(url, category, key);
    this.inflight.set(key, task);
    try {
      return await task;
    } finally {
      this.inflight.delete(key);
    }
  }

  private async _resolve(url: string, category: MediaCategory, key: string): Promise<string> {
    try {
      const hit = await this.db!.select<Pick<EntryRow, "path">[]>(
        "SELECT path FROM entry WHERE key = ? LIMIT 1",
        [key]
      );
      if (hit.length) {
        this.touch(key);
        return hit[0].path;
      }

      const dest = await join(this.root, category, key.slice(0, 2), key + this.ext(url));
      const meta = await invoke<MediaMeta>("media_download", { url, dest });

      const now = Date.now();
      await this.db!.execute(
        `INSERT OR REPLACE INTO entry (key, category, path, size, mime, pinned, created_at, last_access_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [key, category, meta.path, meta.size ?? 0, meta.mime ?? null, PINNED_CATEGORIES.has(category) ? 1 : 0, now, now]
      );

      this.scheduleQuotaCheck();
      return meta.path;
    } catch (e) {
      logger.warn("media-cache", `缓存失败，回退原始地址：${url}`, e);
      return "";
    }
  }

  /** 命中后刷新 last_access_at（节流 + fire-and-forget，不阻塞渲染）。 */
  private touch(key: string): void {
    const now = Date.now();
    const prev = this.lastTouch.get(key) ?? 0;
    if (now - prev < TOUCH_THROTTLE_MS) return;
    this.lastTouch.set(key, now);
    this.db
      ?.execute("UPDATE entry SET last_access_at = ? WHERE key = ?", [now, key])
      .catch(() => void 0);
  }

  // ==================== 淘汰 / 清理 ====================

  private quotaBytes(): number {
    const mb = Number(storage.get(QUOTA_STORAGE_KEY, DEFAULT_QUOTA_MB)) || DEFAULT_QUOTA_MB;
    return Math.max(64, mb) * 1024 * 1024; // 下限 64MB，防误配为 0
  }

  /** 配额（MB）读写，供设置页使用。 */
  getQuotaMB(): number {
    return Number(storage.get(QUOTA_STORAGE_KEY, DEFAULT_QUOTA_MB)) || DEFAULT_QUOTA_MB;
  }

  setQuotaMB(mb: number): void {
    storage.set(QUOTA_STORAGE_KEY, Math.max(64, Math.floor(mb)));
    void this.enforceQuota();
  }

  /** 合并短时间内的多次写入，最多 3s 触发一次配额校验，避免每次下载都跑一遍 SUM。 */
  private scheduleQuotaCheck(): void {
    if (this.quotaTimer) return;
    this.quotaTimer = setTimeout(() => {
      this.quotaTimer = null;
      void this.enforceQuota();
    }, 3000);
  }

  /** LRU 淘汰：总量超配额时，按 last_access_at 升序删除非 pinned，直到低于低水位。 */
  async enforceQuota(): Promise<void> {
    if (!this.ready || this.evicting) return;
    this.evicting = true;
    try {
      const quota = this.quotaBytes();
      const [{ total }] = await this.db!.select<{ total: number }[]>(
        "SELECT COALESCE(SUM(size), 0) AS total FROM entry"
      );
      if (total <= quota) return;

      const target = quota * LOW_WATERMARK;
      const victims = await this.db!.select<Pick<EntryRow, "key" | "path" | "size">[]>(
        "SELECT key, path, size FROM entry WHERE pinned = 0 ORDER BY last_access_at ASC"
      );

      let freed = 0;
      const need = total - target;
      for (const v of victims) {
        if (freed >= need) break;
        await this.removeFile(v.path);
        await this.db!.execute("DELETE FROM entry WHERE key = ?", [v.key]);
        freed += v.size;
      }
      logger.info("media-cache", `LRU 淘汰完成：释放 ${(freed / 1024 / 1024).toFixed(1)}MB`);
    } catch (e) {
      logger.warn("media-cache", "LRU 淘汰失败", e);
    } finally {
      this.evicting = false;
    }
  }

  /** 清理当前用户缓存：传 category 只清某类（含 pinned），不传清全部。 */
  async clear(category?: MediaCategory): Promise<void> {
    if (!this.ready) return;
    const rows = category
      ? await this.db!.select<Pick<EntryRow, "key" | "path">[]>(
          "SELECT key, path FROM entry WHERE category = ?",
          [category]
        )
      : await this.db!.select<Pick<EntryRow, "key" | "path">[]>("SELECT key, path FROM entry");

    for (const r of rows) await this.removeFile(r.path);
    if (category) {
      await this.db!.execute("DELETE FROM entry WHERE category = ?", [category]);
    } else {
      await this.db!.execute("DELETE FROM entry");
    }
    this.lastTouch.clear();
  }

  /** 统计（供设置页展示）：总量 + 按类目。 */
  async stats(): Promise<CacheStats> {
    const empty: CacheStats = { total: 0, count: 0, byCategory: {} };
    if (!this.ready) return empty;
    const rows = await this.db!.select<{ category: string; size: number; count: number }[]>(
      "SELECT category, COALESCE(SUM(size),0) AS size, COUNT(*) AS count FROM entry GROUP BY category"
    );
    return rows.reduce((acc, r) => {
      acc.byCategory[r.category] = { size: r.size, count: r.count };
      acc.total += r.size;
      acc.count += r.count;
      return acc;
    }, empty);
  }

  private async removeFile(path: string): Promise<void> {
    try {
      await remove(path);
    } catch {
      // 文件可能已被外部清掉；忽略，保证整体尽力清理
    }
  }

  // ==================== 工具 ====================

  /** 稳定 key：剥掉 query/hash，presigned 换签名仍命中同一份。 */
  private stableKey(url: string): string {
    try {
      const u = new URL(url);
      return u.origin + u.pathname;
    } catch {
      return url.split(/[?#]/)[0] || url;
    }
  }

  private hash(input: string): string {
    return SparkMD5.hash(input);
  }

  /** 取扩展名（仅用于文件可读性，命中与否只认 hash）。无则空。 */
  private ext(url: string): string {
    try {
      const p = new URL(url).pathname;
      const dot = p.lastIndexOf(".");
      const ext = dot === -1 ? "" : p.slice(dot);
      return /^\.[a-z0-9]{1,5}$/i.test(ext) ? ext.toLowerCase() : "";
    } catch {
      return "";
    }
  }
}

export const mediaCache = new MediaCacheEngine();
