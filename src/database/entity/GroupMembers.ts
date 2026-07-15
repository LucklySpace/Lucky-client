/**
 * 群成员本地缓存。表 group_members。
 *
 * 纯类型：本地库读写已全归 Rust 数据核，前端仅以此描述行形状。
 */
export default interface GroupMembers {
  id: string;
  groupId: string;
  userId: string;
  name: string;
  avatar?: string;
  role?: number;
  alias?: string;
  remark?: string;
  mute?: number;
  muteEndTime?: number;
  muteDuration?: number;
  joinTime?: number;
  updatedAt: number;
}
