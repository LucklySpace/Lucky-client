/**
 * call.state 去重游标。
 *
 * 服务端会对同一个 seq 做有限重试，而且不同 callId 的帧可能交错到达。游标必须按
 * callId 保存；只记“最后一通电话”会在 A → B → A 的交错顺序中重新放行 A 的重复帧。
 */
export class CallStateCursor {
  private readonly entries = new Map<string, number>();

  constructor(private readonly maxEntries = 512) {}

  lastSeq(callId: string): number | undefined {
    return this.entries.get(callId);
  }

  accept(callId: string, seq: number): boolean {
    if (!callId || !Number.isFinite(seq) || seq <= 0) return false;

    const previous = this.entries.get(callId);
    if (previous !== undefined && seq <= previous) return false;

    // delete + set 维持 LRU 顺序，避免长时间运行后集合无限增长。
    this.entries.delete(callId);
    this.entries.set(callId, seq);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (!oldest) break;
      this.entries.delete(oldest);
    }
    return true;
  }
}
