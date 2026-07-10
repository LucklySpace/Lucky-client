import { MessageContentType, MessageType } from "@/constants";
import { RecallMessageBody } from "@/models";

type RecallSourceMessage = {
  messageId?: string | number;
  messageTempId?: string;
  fromId?: string | number;
  toId?: string | number;
  groupId?: string | number;
  messageType?: number;
};

type RecallChatContext = {
  toId?: string | number;
  chatType?: number;
};

type RecallOptions = {
  reason?: string;
  recallTime?: number;
  now?: number;
};

const toIdString = (value: unknown): string => value == null ? "" : String(value).trim();

const isGroupRecall = (message: RecallSourceMessage, chat?: RecallChatContext | null): boolean => {
  if (Number(message.messageType) === MessageType.GROUP_MESSAGE.code) return true;
  if (toIdString(message.groupId)) return true;
  return Number(chat?.chatType) === MessageType.GROUP_MESSAGE.code;
};

const resolveRecallTarget = (
  message: RecallSourceMessage,
  operatorId: string,
  chat?: RecallChatContext | null
): { chatType: number; toId?: string; groupId?: string; chatId: string } => {
  if (isGroupRecall(message, chat)) {
    const groupId = toIdString(message.groupId) || toIdString(chat?.toId);
    if (!groupId) {
      throw new Error("撤回群消息缺少 groupId");
    }
    return { chatType: MessageType.GROUP_MESSAGE.code, groupId, chatId: groupId };
  }

  const messageToId = toIdString(message.toId);
  const messageFromId = toIdString(message.fromId);
  const chatToId = Number(chat?.chatType) === MessageType.SINGLE_MESSAGE.code ? toIdString(chat?.toId) : "";
  const toId = [messageToId, messageFromId, chatToId]
    .find(id => id && id !== operatorId) || messageToId;
  if (!toId) {
    throw new Error("撤回单聊消息缺少 toId");
  }
  return { chatType: MessageType.SINGLE_MESSAGE.code, toId, chatId: toId };
};

export const buildRecallActionPayload = (
  message: RecallSourceMessage,
  ownerId: string | number | null | undefined,
  chat?: RecallChatContext | null,
  opts: RecallOptions = {}
) => {
  const operatorId = toIdString(ownerId);
  const targetMessageId = toIdString(message?.messageId);
  if (!operatorId) {
    throw new Error("撤回消息缺少 operatorId");
  }
  if (!targetMessageId) {
    throw new Error("撤回消息缺少 messageId");
  }

  const now = opts.now ?? Date.now();
  const target = resolveRecallTarget(message, operatorId, chat);
  return {
    fromId: operatorId,
    toId: target.toId,
    groupId: target.groupId,
    messageTempId: `recall-${targetMessageId}-${now}`,
    messageTime: now,
    messageType: MessageType.MESSAGE_OPERATION.code,
    messageContentType: MessageContentType.RECALL_MESSAGE.code,
    messageBody: new RecallMessageBody({
      messageId: targetMessageId,
      operatorId,
      reason: opts.reason,
      recallTime: opts.recallTime ?? now,
      chatId: target.chatId,
      chatType: target.chatType,
    }),
  };
};
