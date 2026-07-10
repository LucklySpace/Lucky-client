/**
 * 会话 API 类型，与 lucky-cloud im-business Chat*Dto / ChatSessionVo 对齐。
 */

export interface ChatSessionPayload {
  ownerId: string | number;
  toId?: string | number;
  chatType?: number;
  sessionId?: string | number;
  sequence?: string | number;
  isMute?: number;
  isTop?: number;
}

export interface ChatReadPayload {
  ownerId: string | number;
  toId: string | number;
  chatType: number;
  sequence?: string | number;
}

export interface ChatOneQuery {
  ownerId: string | number;
  sessionId: string | number;
}

export interface ChatListPayload {
  ownerId: string | number;
  sequence?: string | number;
}

export interface ChatCreatePayload {
  ownerId: string | number;
  toId: string | number;
  chatType: number;
}

/** 服务端 ChatSessionVo 子集（列表/创建/更新响应） */
export interface ChatSessionResponse {
  chatId?: string | number;
  sessionId?: string | number;
  chatType?: number;
  ownerId?: string | number;
  toId?: string | number;
  isMute?: number;
  isTop?: number;
  sequence?: number;
  unread?: number;
  name?: string;
  avatar?: string;
  message?: unknown;
  messageTime?: number;
  [key: string]: unknown;
}
