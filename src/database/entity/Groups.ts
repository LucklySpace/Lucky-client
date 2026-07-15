/**
 * 群摘要本地缓存（对齐 im-business GroupSummaryVo）。表 groups。
 *
 * 纯类型：本地库读写已全归 Rust 数据核，前端仅以此描述行形状。
 */
export default interface Groups {
  groupId: string;
  groupName: string;
  ownerId?: string;
  avatar?: string;
  introduction?: string;
  notification?: string;
  groupType?: number;
  status?: number;
  /** GroupSummaryVo.mute：1 正常，0 全员禁言 */
  muteAll?: number;
  applyJoinType?: number;
  memberCount?: number;
}
