/**
 * 历史消息前向分页的游标推进纯逻辑（无 I/O，便于单测）。
 *
 * 服务端语义：`sequence > minSequence ORDER BY sequence ASC LIMIT pageLimit`（升序、前向）。
 * 起点由调用方决定：本地无消息 → 从 0 全量恢复；本地有消息 → 从本地最大 sequence 增量追平。
 * 每页落库后调用本函数决定是否继续。两条终止条件：
 *   ① 序号未推进（pageMax <= cursor）→ 防死循环；
 *   ② 不足一页（pageSize < pageLimit）→ 到达历史末尾。
 */

export interface HistoryPageInfo {
  /** 本轮拉取使用的 minSequence 游标 */
  cursor: number;
  /** 本页返回的最大 sequence */
  pageMax: number;
  /** 本页返回条数 */
  pageSize: number;
  /** 每页上限 */
  pageLimit: number;
}

export interface HistoryCursorDecision {
  /** 是否停止分页 */
  done: boolean;
  /** 下一轮 minSequence（done 时无意义） */
  nextCursor: number;
}

/**
 * 依据一页结果决定是否继续、以及下一个游标。空页（pageSize=0）由调用方直接停止，不进入本函数。
 */
export function nextHistoryCursor(page: HistoryPageInfo): HistoryCursorDecision {
  const { cursor, pageMax, pageSize, pageLimit } = page;
  if (pageMax <= cursor) return { done: true, nextCursor: cursor };     // ① 序号未推进
  if (pageSize < pageLimit) return { done: true, nextCursor: pageMax };  // ② 历史末尾
  return { done: false, nextCursor: pageMax };
}
