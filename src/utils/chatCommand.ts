import api from "@/api/index";
import type { ChatSessionPayload, ChatSessionResponse } from "@/types/chat";
import { parseApiId } from "@/utils/apiIds";
import { SessionIdCache } from "@/utils/sessionIdCache";

const NUMERIC_KEYS = ["ownerId", "toId", "sessionId", "sequence"] as const;

/** 会话命令的 ID 规范化，与出站 ID 收口统一（含科学计数法/超安全整数防御，见 {@link parseApiId}）。 */
export function parseChatNumericId(
  value: string | number | null | undefined
): string | undefined {
  return parseApiId(value);
}

/** 与后端 Long 字段及移动端 _normalizeChatCommand 一致 */
export function normalizeChatCommand<T extends object>(data: T): T {
  const payload: Record<string, unknown> = { ...(data as Record<string, unknown>) };
  for (const key of NUMERIC_KEYS) {
    const value = payload[key];
    if (value != null) {
      payload[key] = parseChatNumericId(value as string | number);
    }
  }
  return payload as T;
}

export function ingestChatSession(raw: ChatSessionResponse | null | undefined): void {
  if (!raw) return;
  const chatId = raw.chatId?.toString();
  const sessionId = raw.sessionId?.toString();
  if (chatId && sessionId) {
    SessionIdCache.set(chatId, sessionId);
  }
}

export function ingestChatSessionList(list: ChatSessionResponse[] | null | undefined): void {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    ingestChatSession(item);
  }
}

/** 从本地 chats 行恢复 chatId → sessionId 缓存 */
export function hydrateSessionIdCache(
  chats: Array<{ chatId?: string; sessionId?: string }> | null | undefined
): void {
  if (!Array.isArray(chats)) return;
  for (const row of chats) {
    if (row.chatId && row.sessionId) {
      SessionIdCache.set(row.chatId, row.sessionId);
    }
  }
}

type ChatRef = {
  chatId?: string | number;
  toId: string | number;
  chatType: number;
};

/** 构建 clear / update 等会话命令体（优先附带 sessionId） */
export function buildChatSessionPayload(
  chat: ChatRef,
  ownerId: string | number,
  extra?: Record<string, unknown>
): ChatSessionPayload {
  const payload: ChatSessionPayload = {
    ownerId,
    toId: chat.toId,
    chatType: chat.chatType,
    ...extra,
  };
  if (chat.chatId != null) {
    const sessionId = SessionIdCache.get(chat.chatId);
    if (sessionId) payload.sessionId = sessionId;
  }
  return normalizeChatCommand(payload);
}

/**
 * 解析 chatId → sessionId（缓存 → 会话列表 → 创建会话），与移动端 SessionIdResolver 一致。
 */
export async function resolveSessionId(
  chat: ChatRef,
  ownerId: string | number
): Promise<string | null> {
  if (chat.chatId != null) {
    const cached = SessionIdCache.get(chat.chatId);
    if (cached) return cached;
  }

  const uid = String(ownerId);
  if (!uid) return null;

  const list = (await api.GetChatList(
    normalizeChatCommand({ ownerId: ownerId, sequence: 0 })
  )) as ChatSessionResponse[] | null;

  if (Array.isArray(list)) {
    ingestChatSessionList(list);
    if (chat.chatId != null) {
      const resolved = SessionIdCache.get(chat.chatId);
      if (resolved) return resolved;
    }
  }

  if (!chat.toId || String(chat.toId) === uid) {
    return null;
  }

  const created = (await api.CreateChat(
    normalizeChatCommand({
      ownerId: ownerId,
      toId: chat.toId,
      chatType: chat.chatType,
    })
  )) as ChatSessionResponse | null;

  ingestChatSession(created);
  return chat.chatId != null ? SessionIdCache.get(chat.chatId) : created?.sessionId?.toString() ?? null;
}
