/**
 * 与 im-business API 请求 DTO 对齐（relationship / user / group）。
 * HTTP 响应 VO 见 types/apiVo.ts。
 */

export interface RelationshipUserQuery {
  userId: string | number;
  sequence?: string | number;
}

export interface FriendDetailQuery {
  fromId: string | number;
  toId: string | number;
}

export interface FriendSearchPayload {
  keyword: string;
}

export interface FriendRequestPayload {
  fromId: string | number;
  toId: string | number;
  message?: string;
}

export interface FriendApprovePayload {
  id: string | number;
  approveStatus: number;
}

export interface FriendDeletePayload {
  fromId: string | number;
  toId: string | number;
}

export interface FriendRemarkPayload {
  fromId: string | number;
  toId: string | number;
  remark: string;
}

/** UserUpdateDto */
export interface UserUpdatePayload {
  userId: string | number;
  name?: string;
  avatar?: string;
  gender?: number;
  birthday?: string;
  location?: string;
  selfSignature?: string;
}

/** GroupCommandDto：查询 / 退出 / 解散 / 禁言全员 / 入群方式 / 公告等 */
export interface GroupQueryPayload {
  groupId: string | number;
  userId: string | number;
}

export interface GroupCommandUpdatePayload extends GroupQueryPayload {
  groupName?: string;
  avatar?: string;
  introduction?: string;
  notification?: string;
  applyJoinType?: number;
  muteAll?: number;
  groupType?: number;
  status?: number;
}

/** GroupCreateCommandDto */
export interface GroupCreatePayload {
  userId: string | number;
  memberIds: Array<string | number>;
  groupName?: string;
  groupType?: number;
}

/** GroupInviteMembersCommandDto */
export interface GroupInviteMembersPayload {
  groupId: string | number;
  userId: string | number;
  memberIds: Array<string | number>;
  message?: string;
}

/** GroupInviteCommandDto（审批） */
export interface GroupInviteApprovePayload {
  requestId: string | number;
  userId: string | number;
  approveStatus: number;
  groupId?: string | number;
  inviterId?: string | number;
  verifierId?: string | number;
  verifierStatus?: number;
}

/** GroupInviteListCommandDto */
export interface GroupInviteListPayload {
  groupId: string | number;
  userId: string | number;
  status?: number;
}

/** GroupMemberCommandDto */
export interface GroupMemberMutationPayload extends GroupQueryPayload {
  targetUserId: string | number;
  role?: number;
  mute?: number;
  muteDuration?: number;
  /** 群内昵称（公开，全群可见）：不传=不改，空串=清空 */
  groupNickname?: string;
  /** 群备注（私有，仅本人可见）：不传=不改，空串=清空 */
  remark?: string;
}
