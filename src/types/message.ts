/** 与 im-message Message*Dto 对齐 */

import type { IMessageAction, IMGroupMessage, IMSingleMessage } from "@/models";

/** SingleMessageSendDto / GroupMessageSendDto */
export interface MessageSendPayload {
  message: IMSingleMessage | IMGroupMessage | Record<string, unknown>;
}

/** MessageActionDto */
export interface MessageActionPayload {
  action: IMessageAction | Record<string, unknown>;
}

/** MessageAckApiDto */
export interface MessageAckPayload {
  messageId: string;
  userId: string | number;
}

/** MessageReplayApiDto */
export interface MessageReplayPayload {
  userId: string | number;
}

/**
 * 实时通知负载（对应服务端 BusinessNotificationEvent）。
 * - 业务通知 code=903：eventType 点分命名空间 friend.request.* / friend.relation.* / group.*。
 * - 系统通知 code=900：eventType 形如 system.*，展示项 title/content/priority/silent/badge 置于 attributes。
 */
export interface BusinessNotificationEvent {
  eventId: string;
  version: number;
  eventType: string;
  requestId?: string;
  entityType?: string;
  entityId?: string;
  actorId?: string;
  recipientId?: string;
  targetId?: string;
  occurredAt?: number;
  attributes?: Record<string, unknown>;
}

/** MessageHistoryQueryDto */
export interface MessageHistoryQueryPayload {
  chatType?: number;
  messageTypeCode?: number;
  userId?: string | number;
  sessionId: string | number;
  minSequence?: string | number;
  limit?: number;
}

export type { MessageRecordVo } from "@/types/apiVo";
