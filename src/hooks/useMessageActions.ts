import { storage } from "@/utils/Storage";

/**
 * 消息操作策略 —— 全项目单一口径。
 * <p>
 * 收敛此前散落在各气泡组件(text/audio/video/image/sticker/file)里各自定义、且已漂移的
 * `recallWindowMs` / `isOwner` / `canRecall` 逻辑,消除重复与不一致(部分气泡缺少 elapsed>=0 守卫)。
 */

/** 撤回时间窗(毫秒)。默认 2 分钟,可由 VITE_MESSAGE_RECALL_TIME 覆盖。 */
export const RECALL_WINDOW_MS = Number(import.meta.env.VITE_MESSAGE_RECALL_TIME) || 120000;

/** 撤回/权限判定所需的最小消息形状(各气泡的 MessageItem / Message 均满足)。 */
export interface RecallableMessage {
  isOwner?: boolean;
  fromId?: string | number;
  messageTime?: number;
}

/** 消息发送方是否为当前用户。优先用消息自带的 isOwner,否则回退比对 userId。 */
export function isOwnMessage(msg: RecallableMessage | null | undefined): boolean {
  if (!msg) return false;
  if (typeof msg.isOwner === "boolean") return msg.isOwner;
  const uid = storage.get("userId");
  return uid != null && String(msg.fromId) === String(uid);
}

/**
 * 是否可撤回:本人消息且在撤回时间窗内。
 * <p>含 `elapsed >= 0` 守卫:避免时钟偏移 / 未来时间戳 / 历史消息被误判为可撤回。
 */
export function canRecallMessage(msg: RecallableMessage | null | undefined): boolean {
  if (!msg?.messageTime || !isOwnMessage(msg)) return false;
  const elapsed = Date.now() - msg.messageTime;
  return elapsed >= 0 && elapsed <= RECALL_WINDOW_MS;
}
