/**
 * 消息列表维护的纯逻辑（无框架依赖，便于单测）。
 * 就地修改传入数组（配合 Vue 响应式的 push/splice/unshift 触发更新）。
 */

/** 可参与排序/去重的最小消息形状 */
export interface OrderedMessage {
  messageId?: string | number;
  sequence?: number;
}

/**
 * 幂等有序插入一条消息，并做内存窗口裁剪：
 * 1. 按 messageId 去重：命中则原地替换为最新（重发/回显幂等）
 * 2. 顺序到达直接追加；乱序则按 sequence 定位插入
 * 3. 超出 maxLen 时裁剪最旧（返回被裁剪的数量）
 *
 * @returns 实际发生的变更信息，便于调用方/测试断言
 */
export function upsertOrderedWindowed<T extends OrderedMessage>(
  list: T[],
  msg: T,
  maxLen: number
): { deduped: boolean; trimmed: number } {
  const id = msg?.messageId != null ? String(msg.messageId) : "";
  if (id) {
    const dupIdx = list.findIndex(m => m?.messageId != null && String(m.messageId) === id);
    if (dupIdx !== -1) {
      list.splice(dupIdx, 1, msg);
      return { deduped: true, trimmed: 0 };
    }
  }

  const seq = Number(msg?.sequence) || 0;
  const lastSeq = list.length ? Number(list[list.length - 1]?.sequence) || 0 : Number.NEGATIVE_INFINITY;
  if (seq === 0 || seq >= lastSeq) {
    list.push(msg);
  } else {
    let i = list.length - 1;
    while (i >= 0 && (Number(list[i]?.sequence) || 0) > seq) i--;
    list.splice(i + 1, 0, msg);
  }

  let trimmed = 0;
  if (maxLen > 0 && list.length > maxLen) {
    trimmed = list.length - maxLen;
    list.splice(0, trimmed);
  }
  return { deduped: false, trimmed };
}
