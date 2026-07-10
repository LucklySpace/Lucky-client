import { MessageType } from "@/constants";
import type { MessageAckPayload, MessageHistoryQueryPayload } from "@/types/message";
import { parseApiId } from "@/utils/apiIds";

/** 消息历史 API chatType：1 单聊，2 群聊（MessageHistoryQueryDto） */
export function toHistoryChatType(messageTypeCode: number): number {
  return messageTypeCode === MessageType.GROUP_MESSAGE.code ? 2 : 1;
}

export function normalizeMessageHistoryQuery(
  data: MessageHistoryQueryPayload
): Record<string, unknown> {
  return {
    chatType:
      data.chatType ??
      toHistoryChatType(data.messageTypeCode ?? MessageType.SINGLE_MESSAGE.code),
    userId: parseApiId(data.userId),
    sessionId: parseApiId(data.sessionId),
    minSequence: data.minSequence != null ? parseApiId(data.minSequence) : undefined,
    limit: data.limit,
  };
}

/** MessageAckApiDto（userId、messageId 均为字符串） */
export function normalizeMessageAck(data: {
  messageId: string;
  userId: string | number;
}): MessageAckPayload {
  return {
    messageId: String(data.messageId),
    userId: String(data.userId),
  };
}
