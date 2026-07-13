import { storage } from "@/utils/Storage";

const PREFIX = "chat:sessionId:";

/**
 * chatId → sessionId 缓存，与后端 ChatSessionVo.sessionId 及消息历史拉取对齐。
 */
export const SessionIdCache = {
  get(chatId: string | number | null | undefined): string | null {
    if (chatId == null || chatId === "") return null;
    const v = storage.getUser(`${PREFIX}${chatId}`);
    return v ? String(v) : null;
  },

  set(chatId: string | number, sessionId: string | number): void {
    if (chatId == null || chatId === "" || sessionId == null || sessionId === "") return;
    storage.setUser(`${PREFIX}${chatId}`, String(sessionId));
  },

  remove(chatId: string | number): void {
    if (chatId == null || chatId === "") return;
    storage.removeUser(`${PREFIX}${chatId}`);
  },
};
