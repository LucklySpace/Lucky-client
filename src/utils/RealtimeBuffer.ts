/**
 * 初始化期实时事件缓冲闸门（纯逻辑，无框架依赖，便于单测）。
 *
 * 关键路径就绪（数据库 + WS 注册 + 关键增量同步完成）之前，实时下行消息若直接写库/写 Store，
 * 会与后台正在跑的会话/历史/好友同步互相覆盖、乱序。此闸门在 READY 前把「写数据的实时消息」
 * 暂存，到达 READY 后按 FIFO 顺序一次性放行，消除「新消息先到、旧快照后覆盖」的竞态。
 *
 * 溢出保护：缓冲达上限时不再吞（返回 false 交由调用方立即处理），宁可略早处理也不丢消息。
 */
export class RealtimeBuffer<T> {
  private buffer: T[] = [];
  private open = false;

  constructor(private readonly maxSize = 5000) {}

  /** 闸门是否已放行（READY 后为 true） */
  get isOpen(): boolean {
    return this.open;
  }

  /** 当前缓冲数量 */
  size(): number {
    return this.buffer.length;
  }

  /**
   * 尝试缓冲一条消息。
   * @returns true 表示已入缓冲（调用方应就此返回，勿再处理）；false 表示闸门已开或已满，调用方应立即处理。
   */
  offer(item: T): boolean {
    if (this.open) return false;
    if (this.buffer.length >= this.maxSize) return false; // 溢出：不吞，交由调用方立即处理
    this.buffer.push(item);
    return true;
  }

  /**
   * 放行闸门并取出全部缓冲（FIFO）。此后 {@link offer} 恒返回 false。
   * 幂等：重复调用返回空数组。
   */
  drain(): T[] {
    this.open = true;
    const items = this.buffer;
    this.buffer = [];
    return items;
  }

  /** 复位为「未放行、空缓冲」（登出/切号 teardown 时调用）。 */
  reset(): void {
    this.open = false;
    this.buffer = [];
  }
}
