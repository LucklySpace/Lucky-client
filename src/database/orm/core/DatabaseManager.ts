/**
 * 多账号会话闸门：仅持有「当前登录 userId」这一事实来源，供登录门控使用。
 *
 * 本地库的连接与读写已**全部归 Rust 数据核**（src-tauri/src/data，按 uid 分文件隔离）；
 * 前端不再开任何 JS SQLite 连接。此类因此从「多实例连接管理器」收敛为一个纯闸门：
 * 登出/切号 {@link reset} 后一律未就绪，杜绝多账号客户端「静默读到上一个用户」的串号事故。
 */
export class DatabaseManager {
  /** 全局用户 ID，用于数据隔离与登录门控 */
  private static userId = "";

  /** 是否已设置用户 ID（就绪） */
  static isReady(): boolean {
    return this.userId.trim().length > 0;
  }

  /** 断言已就绪（未登录时禁止访问受保护资源） */
  static assertReady(): void {
    if (!this.isReady()) {
      throw new Error("Database not initialized: userId required");
    }
  }

  /** 设置当前登录用户（切号即改指纹，Rust 侧按新 uid 分文件读写） */
  static setUserId(userId: string | number): void {
    this.userId = String(userId).trim();
  }

  /**
   * 复位为「未就绪」（登出 / 切号 / 强制下线）：清空 userId 后，任何门控点在下一次
   * {@link setUserId}（即 initDatabase）之前都被 {@link assertReady} 安全拒绝。
   */
  static reset(): void {
    this.userId = "";
  }
}
