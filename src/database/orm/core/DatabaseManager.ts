import { logger } from "@/hooks/useLogger";
import type { QueryResult } from "@tauri-apps/plugin-sql";
import Database from "@tauri-apps/plugin-sql";
import { mkdir, exists } from "@tauri-apps/plugin-fs";
import { appDataDir, join } from "@tauri-apps/api/path";

export interface DatabaseManagerOptions {
  /** 选择不同的数据库实例：'default' | 'index' */
  database?: "default" | "index";
  /** 自定义数据库文件名，若不传则从 env 中读取 */
  customPath?: string;
}

/**
 * 数据源工具：支持多实例管理
 */
export class DatabaseManager {
  /** 实例池：根据 key 管理多个实例 */
  private static instances: Map<string, DatabaseManager> = new Map();
  /** 全局用户ID，用于隔离数据库 */
  private static userId: string = "";
  /** 是否已设置用户ID（就绪） */
  public static isReady(): boolean {
    return typeof this.userId === "string" && this.userId.trim().length > 0;
  }
  /** 断言已设置用户ID（默认数据库不允许匿名使用） */
  public static assertReady(): void {
    if (!this.isReady()) {
      throw new Error("Database not initialized: userId required");
    }
  }

  /**
   * 设置全局用户ID并重置连接
   * @param userId 用户ID（支持 string | number，自动转换）
   */
  public static async setUserId(userId: string | number) {
    const normalized = String(userId).trim();
    if (this.userId === normalized) return;
    this.userId = normalized;
    // 切换用户：关闭并清空旧用户的所有连接，下次 getInstance 会按新 userId 重建
    await this.closeAll();
  }

  /**
   * 复位为「未就绪」状态（登出 / 切号 / 强制下线时调用）。
   *
   * 多账号客户端的数据隔离基石：清除全局 userId 并关闭所有连接后，任何后续 DB 访问
   * 在下一次 {@link setUserId}（即 initDatabase）之前都会被 {@link assertReady} / getConnection
   * 安全拒绝，而不会「静默连到上一个用户的库」造成串号读写或数据泄露。
   * 这是把「登出后误连旧库」这一隐性数据事故，收敛成显式、可控的拒绝态的关键一步。
   */
  public static async reset(): Promise<void> {
    if (!this.userId && this.instances.size === 0) return;
    this.userId = "";
    await this.closeAll();
  }

  /**
   * 关闭并清空所有连接实例。
   * 先快照再清空池，避免 close()→clearInstance 在遍历中改动底层 Map；单个关闭失败不阻断其余清理。
   */
  private static async closeAll(): Promise<void> {
    const instances = [...this.instances.values()];
    this.instances.clear();
    for (const instance of instances) {
      try {
        await instance.close();
      } catch (e) {
        logger.warn("db", "关闭数据库连接失败（已忽略）", e);
      }
    }
  }

  /** 底层连接对象 */
  private conn: Database | null = null;
  /** 当前数据库标识，用于 close */
  private connPath!: string;

  /** 私有构造，强制通过 getInstance 获取 */
  private constructor(private opts: DatabaseManagerOptions) {
  }

  /**
   * 获取或创建实例
   * @param opts 初次调用可传入配置，后续调用相同 key 时返回已有实例
   */
  public static getInstance(opts: DatabaseManagerOptions = {}): DatabaseManager {
    // 生成唯一 key：优先 customPath，其次 database
    const key = opts.customPath ?? (opts.database === "index" ? "index" : "default");
    if (!this.instances.has(key)) {
      this.instances.set(key, new DatabaseManager(opts));
    }
    return this.instances.get(key)!;
  }

  /**
   * 清除指定实例（或全部）
   * @param opts 可选，指定要清除的实例 key
   */
  public static clearInstance(opts?: DatabaseManagerOptions) {
    if (!opts) {
      // 清空所有实例
      this.instances.clear();
      return;
    }
    const key = opts.customPath ?? (opts.database === "index" ? "index" : "default");
    this.instances.delete(key);
  }

  /**
   * 执行非查询 SQL（INSERT/UPDATE/DELETE），返回底层执行结果
   * @param sql    SQL 语句
   * @param params 占位符参数
   */
  public async execute(sql: string, params: unknown[] = []): Promise<QueryResult> {
    const conn = await this.getConnection();
    return conn.execute(sql, params);
  }

  /**
   * 执行查询 SQL，返回结果数组
   * @param sql    查询语句
   * @param params 占位符参数
   */
  public async query<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    const conn = await this.getConnection();
    const result: any = await conn.select<T>(sql, params);
    return result || [];
  }

  /** 开始事务 */
  public async beginTransaction(): Promise<void> {
    const conn = await this.getConnection();
    await conn.execute("BEGIN");
  }

  /** 提交事务 */
  public async commit(): Promise<void> {
    const conn = await this.getConnection();
    await conn.execute("COMMIT");
  }

  /** 回滚事务 */
  public async rollback(): Promise<void> {
    const conn = await this.getConnection();
    await conn.execute("ROLLBACK");
  }

  /** 关闭连接并释放资源 */
  public async close(): Promise<void> {
    if (!this.conn) return;
    const conn = await this.getConnection();
    await conn.close(this.connPath);
    this.conn = null;
    // 同时清除实例池中对应实例
    DatabaseManager.clearInstance(this.opts);
  }

  /** 懒加载并返回 Database 连接 */
  private async getConnection(): Promise<Database> {
    if (this.conn) return this.conn;

    // 获取原始配置路径
    let dbPath =
      this.opts.customPath ??
      (this.opts.database === "index" ? import.meta.env.VITE_APP_DATABASE_INDEX : import.meta.env.VITE_APP_DATABASE);

    // 未设置 userId 且未指定 customPath，不允许使用默认数据库
    if (!DatabaseManager.isReady() && !this.opts.customPath) {
      throw new Error("Database connection denied: require login and userId");
    }

    // 如果设置了 userId，则需要隔离数据库
    if (DatabaseManager.userId && !this.opts.customPath) {
      // 假设 dbPath 格式为 "sqlite:filename.db" 或 "filename.db"
      const prefix = "sqlite:";
      let fileName = dbPath;
      if (dbPath.startsWith(prefix)) {
        fileName = dbPath.substring(prefix.length);
      }

      // 构造用户专属路径: users/{userId}/{fileName}
      const userDir = `users/${DatabaseManager.userId}`;

      // 确保目录存在
      try {
        const baseDir = await appDataDir();
        const fullUserDir = await join(baseDir, userDir);
        const dirExists = await exists(fullUserDir);
        if (!dirExists) {
          await mkdir(fullUserDir, { recursive: true });
        }
        // Use absolute path instead
        dbPath = `${prefix}${fullUserDir}/${fileName}`
      } catch (e) {
        logger.error("db", "创建用户数据库目录失败", e);
      }

      logger.debug("db", "数据库路径", dbPath);
    }

    this.connPath = `${dbPath}`;

    this.conn = await Database.load(this.connPath);
    await this.applyPragmas(this.conn);
    return this.conn;
  }

  /**
   * 连接建立后一次性应用性能相关 PRAGMA（对标主流 IM 本地库调优）。
   * - WAL：读写并发、写入更快，避免读写互斥
   * - synchronous=NORMAL：WAL 下兼顾安全与吞吐
   * - busy_timeout：并发写入时自动重试，避免 SQLITE_BUSY
   * - temp_store=MEMORY / cache_size / mmap_size：减少临时文件与磁盘 IO
   * 任一失败仅告警、不阻断（部分平台/驱动可能不支持某项）。
   */
  private async applyPragmas(conn: Database): Promise<void> {
    const pragmas = [
      "PRAGMA journal_mode = WAL;",
      "PRAGMA synchronous = NORMAL;",
      "PRAGMA busy_timeout = 5000;",
      "PRAGMA foreign_keys = ON;",
      "PRAGMA temp_store = MEMORY;",
      "PRAGMA cache_size = -8000;", // 约 8MB 页缓存（负值单位为 KB）
      "PRAGMA mmap_size = 134217728;", // 128MB 内存映射
    ];
    for (const p of pragmas) {
      try {
        await conn.execute(p);
      } catch (e) {
        logger.warn("db", `PRAGMA 应用失败（已忽略）: ${p}`, e);
      }
    }
  }
}
