/**
 * im-business / im-message HTTP 响应 VO（与后端 api/vo 字段一致，camelCase）。
 * 请求 DTO 见 types/business.ts、types/message.ts。
 */

/** FriendProfileVo / FriendVo */
export interface FriendProfileVo {
  userId?: string | number;
  friendId: string | number;
  name?: string;
  /** 我给该好友设的备注（私有）。显示口径：remark > name */
  remark?: string;
  avatar?: string;
  gender?: number;
  location?: string;
  black?: number;
  /** 1 好友，2 非好友 */
  flag?: number;
  birthday?: string;
  selfSignature?: string;
  sequence?: string | number;
}

/** GroupSummaryVo */
export interface GroupSummaryVo {
  groupId: string | number;
  ownerId?: string | number;
  groupType?: number;
  groupName?: string;
  groupStatus?: number;
  /** 1 正常，0 全员禁言 */
  mute?: number;
  applyJoinType?: number;
  avatar?: string;
  memberCount?: number;
  introduction?: string;
  notification?: string;
}

/** FriendshipRequestVo */
export interface FriendshipRequestVo {
  id: string | number;
  fromId: string | number;
  toId: string | number;
  name?: string;
  avatar?: string;
  message?: string;
  createTime?: number;
  approveStatus?: number;
}

/** im-message MessageRecordVo（与私聊/群聊分表消息字段对齐） */
export interface MessageRecordVo {
  messageId?: string | number;
  sessionId?: string | number;
  fromId?: string | number;
  messageContentType?: number;
  message?: unknown;
  messageTime?: string | number;
  sequence?: string | number;
  messageTempId?: string;
  replyToMessageId?: string | number;
  extra?: unknown;
  createTime?: string;
  updateTime?: string;
}
