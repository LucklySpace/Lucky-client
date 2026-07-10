// token-manager.ts
import { appDataDir, join } from "@tauri-apps/api/path";
import type { Store } from "@tauri-apps/plugin-store";
import { load as loadStore } from "@tauri-apps/plugin-store";
import type { Client, Store as StrongholdStore } from "@tauri-apps/plugin-stronghold";
import { Stronghold } from "@tauri-apps/plugin-stronghold";
import CryptoJS from "crypto-js";
import { logger } from "@/hooks/useLogger";
import { storage } from "./Storage";
import { normalizeTokenExpiry } from "./jwt";

const APP_KEY_SALT = "lucky-im-client-vault-v1";

async function deriveVaultPassword(): Promise<string> {
    const userId = resolveStoredUserId();
    const seed = userId ? `${APP_KEY_SALT}:${userId}` : APP_KEY_SALT;
    return CryptoJS.SHA256(seed).toString();
}

/** Token 数据定义 */
export interface TokenPayload {
    accessToken: string;
    refreshToken: string;
    accessExpiresAt: number;
    refreshExpiresAt?: number;
}

/** 存储后端类型 */
export type StorageBackend = "store" | "stronghold";

// 常量配置
const CONF = {
    STORE_FILE: "auth.json",
    VAULT: "auth.hold",
    CLIENT: "auth_client",
    KEY: "auth_token",
    THRESHOLD: 5 * 60 * 1000,
};

/** 存储适配器接口 */
interface StorageAdapter {
    get(): Promise<TokenPayload | null>;
    set(payload: TokenPayload): Promise<void>;
    clear(): Promise<void>;
}

const resolveStoredUserId = (): string | null => {
    const raw = storage.get("userId");
    if (raw === null || raw === undefined) return null;
    const userId = typeof raw === "string" ? raw : String(raw);
    const normalized = userId.trim();
    return normalized ? normalized : null;
};

/** Tauri Store 适配器 (快速，推荐) */
class TauriStoreAdapter implements StorageAdapter {
    private store: Store | null = null;

    private async getStore(): Promise<Store> {
        if (this.store) return this.store;
        const userId = resolveStoredUserId();
        if (!userId) {
            throw new Error("Missing userId for token storage");
        }
        const path = await join(await appDataDir(), "users", userId, CONF.STORE_FILE);
        this.store = await loadStore(path, { autoSave: true });
        return this.store;
    }

    async get(): Promise<TokenPayload | null> {
        const store = await this.getStore();
        return await store.get<TokenPayload>(CONF.KEY) ?? null;
    }

    async set(payload: TokenPayload): Promise<void> {
        const store = await this.getStore();
        await store.set(CONF.KEY, payload);
    }

    async clear(): Promise<void> {
        const store = await this.getStore();
        await store.delete(CONF.KEY);
    }
}

/** Stronghold 适配器 (安全加密，初始化较慢) */
class StrongholdAdapter implements StorageAdapter {
    private ctx: { sh: Stronghold; client: Client } | null = null;

    private async getContext() {
        if (this.ctx) return this.ctx;
        const userId = resolveStoredUserId();
        if (!userId) {
            throw new Error("Missing userId for token storage");
        }
        const path = await join(await appDataDir(), "users", userId, CONF.VAULT);
        const sh = await Stronghold.load(path, await deriveVaultPassword());

        let client: Client;
        try {
            client = await sh.loadClient(CONF.CLIENT);
        } catch {
            client = await sh.createClient(CONF.CLIENT);
        }

        this.ctx = { sh, client };
        return this.ctx;
    }

    private async withStore(fn: (store: StrongholdStore) => Promise<void>) {
        const { sh, client } = await this.getContext();
        await fn(client.getStore());
        await sh.save();
    }

    async get(): Promise<TokenPayload | null> {
        const { client } = await this.getContext();
        const data = await client.getStore().get(CONF.KEY);
        if (!data || data.length === 0) return null;

        try {
            const json = new TextDecoder().decode(new Uint8Array(data));
            return JSON.parse(json);
        } catch {
            return null;
        }
    }

    async set(payload: TokenPayload): Promise<void> {
        const data = Array.from(new TextEncoder().encode(JSON.stringify(payload)));
        await this.withStore(store => store.insert(CONF.KEY, data));
    }

    async clear(): Promise<void> {
        try {
            const { client, sh } = await this.getContext();
            await client.getStore().remove(CONF.KEY);
            await sh.save();
        } catch { /* 忽略 key 不存在的错误 */ }
    }
}

class TokenManager {
    // 内存缓存，减少 IO
    private mem: TokenPayload | null = null;
    // 存储适配器
    private adapter: StorageAdapter;
    // 当前后端类型
    private backend: StorageBackend;
    // 是否已尝试过明文→加密迁移（避免每次 get 都探测旧存储）
    private legacyMigrationChecked = false;

    constructor(backend: StorageBackend = "store") {
        this.backend = backend;
        this.adapter = backend === "stronghold"
            ? new StrongholdAdapter()
            : new TauriStoreAdapter();
    }

    /** 切换存储后端 */
    switchBackend(backend: StorageBackend) {
        if (this.backend === backend) return;
        this.backend = backend;
        this.adapter = backend === "stronghold"
            ? new StrongholdAdapter()
            : new TauriStoreAdapter();
        // 清空内存缓存，下次读取时从新后端加载
        this.mem = null;
    }

    /** 获取当前后端类型 */
    getBackend(): StorageBackend {
        return this.backend;
    }

    /** 存储 Token（过期时间以 JWT exp 为准归一化，避免客户端与服务端判定不一致） */
    async set(payload: TokenPayload) {
        const normalized = normalizeTokenExpiry(payload);
        this.mem = normalized;
        await this.adapter.set(normalized);
    }

    /**
     * 一次性迁移：将历史明文 Store 中的令牌搬入加密 Stronghold，随后清除明文副本。
     * 迁移失败静默降级（用户重新登录即可），不阻断主流程。
     */
    private async migrateLegacyPlaintext(): Promise<TokenPayload | null> {
        try {
            const legacy = new TauriStoreAdapter();
            const old = await legacy.get();
            if (!old?.accessToken) {
                return null;
            }
            const normalized = normalizeTokenExpiry(old);
            await this.adapter.set(normalized);
            await legacy.clear();
            return normalized;
        } catch {
            return null;
        }
    }

    /** 获取 Token (优先读内存，无内存读磁盘) */
    async get(): Promise<TokenPayload | null> {
        if (this.mem) return this.mem;
        if (!resolveStoredUserId()) return null;
        // 存储读取绝不抛出：底层后端（如 Stronghold 加载）失败时降级为未认证，
        // 避免请求拦截器 await getAccess 抛错导致所有 HTTP 请求无法发出。
        try {
            this.mem = await this.adapter.get();
            if (!this.mem && this.backend === "stronghold" && !this.legacyMigrationChecked) {
                this.legacyMigrationChecked = true;
                this.mem = await this.migrateLegacyPlaintext();
            }
        } catch (e) {
            logger.error("token", "读取令牌失败，降级为未认证", e);
            return null;
        }
        return this.mem;
    }

    /** 获取有效 AccessToken (自动检查过期) */
    async getAccess(): Promise<string | null> {
        const t = await this.get();
        if (!t?.accessToken) return null;
        return Date.now() < (t.accessExpiresAt - CONF.THRESHOLD) ? t.accessToken : null;
    }

    /** 获取有效 Token (同步，仅从内存) */
    getAccessTokenSync(): string | null {
        if (this.mem) {
            const t = this.mem;
            if (!t?.accessToken) return null;
            return Date.now() < (t.accessExpiresAt - CONF.THRESHOLD) ? t.accessToken : null;
        }
        return null;
    }

    /** 获取有效 RefreshToken */
    async getRefresh(): Promise<string | null> {
        const t = await this.get();
        if (!t?.refreshToken) return null;
        return (!t.refreshExpiresAt || Date.now() < t.refreshExpiresAt) ? t.refreshToken : null;
    }

    /** 获取有效 RefreshToken (同步，仅从内存) */
    getRefreshTokenSync(): string | null {
        return this.mem?.refreshToken || null;
    }

    /** 清空 Token */
    async clear() {
        this.mem = null;
        if (!resolveStoredUserId()) return;
        await this.adapter.clear();
    }
}

// 默认使用 Tauri Store（快速、经运行时验证稳定）。
// 注：Stronghold 加密后端与明文→加密迁移逻辑已就绪，但需在目标 Tauri 构建中完成运行时联调
// （plugin/argon2 salt 路径等）后再切换，避免其加载失败阻断令牌读取进而使 HTTP 全部发不出。
export const tokenManager = new TokenManager("store");
export default tokenManager;
