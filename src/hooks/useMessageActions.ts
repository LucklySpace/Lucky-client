import { storage } from "@/utils/Storage";
import { clientConfig } from "@/utils/clientConfig";

/**
 * 消息操作策略 —— 全项目单一口径。
 * <p>
 * 收敛此前散落在各气泡组件(text/audio/video/image/sticker/file)里各自定义、且已漂移的
 * `recallWindowMs` / `isOwner` / `canRecall` 逻辑,消除重复与不一致(部分气泡缺少 elapsed>=0 守卫)。
 * <p>
 * 撤回时间窗与撤回总开关改由服务端 im_config 下发(clientConfig,标 BOTH),与后端强校验同源；
 * 缺失/降级时回退默认(120s / 允许撤回,可由构建期 VITE_MESSAGE_RECALL_TIME 兜底)。
 */

/** 撤回时间窗(毫秒)：读服务端下发的 message.recall.timeout-sec；随 clientConfig 变化。 */
export function getRecallWindowMs(): number {
  return clientConfig.recallWindowMs();
}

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
  // 撤回总开关关闭时,全员不可撤回(平台亦拒绝,此处提前隐藏入口)
  if (!clientConfig.recallEnabled()) return false;
  if (!msg?.messageTime || !isOwnMessage(msg)) return false;
  const elapsed = Date.now() - msg.messageTime;
  return elapsed >= 0 && elapsed <= getRecallWindowMs();
}
