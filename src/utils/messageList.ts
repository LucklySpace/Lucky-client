/**
 * 消息列表维护的纯逻辑（无框架依赖，便于单测）。
 * 就地修改传入数组（配合 Vue 响应式的 push/splice/unshift 触发更新）。
 */

/** 可参与排序/去重的最小消息形状 */
export interface OrderedMessage {
  messageId?: string | number;
  sequence?: number;
  messageTempId?: string;
}

/**
 * 幂等有序插入一条消息，并做内存窗口裁剪：
 * 1. 按 messageId 去重：命中则原地替换为最新（重发/回显幂等）
 * 2. 按 messageTempId 认领本端乐观插入的占位条目：移除占位后重新有序插入
 * 3. 顺序到达直接追加；乱序则按 sequence 定位插入
 * 4. 超出 maxLen 时裁剪最旧（返回被裁剪的数量）
 *
 * @returns 实际发生的变更信息（deduped 表示未净增条目），便于调用方/测试断言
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

  // 认领乐观占位：服务端把客户端传的 messageTempId 原样回推（MessageServiceImpl.prepareMessage），
  // 下行回包据此找到本地占位条目。客户端未传 tempId 时服务端回填 tempId=messageId，
  // 这类消息不是乐观发送，跳过以免与上面的 messageId 去重语义重叠。
  // 占位必须先删再按 sequence 重新插入：占位 sequence=0 恒在末尾，原地替换会让真实 sequence 失序。
  let deduped = false;
  const tempId = msg?.messageTempId ? String(msg.messageTempId) : "";
  if (tempId && tempId !== id) {
    const placeholderIdx = list.findIndex(
      m => m?.messageTempId != null && String(m.messageTempId) === tempId
    );
    if (placeholderIdx !== -1) {
      list.splice(placeholderIdx, 1);
      deduped = true;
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
  return { deduped, trimmed };
}
