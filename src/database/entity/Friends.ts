/**
 * 好友关系本地缓存（字段与 im-business FriendProfileVo 一致）。表 friends。
 *
 * 纯类型：本地库读写已全归 Rust 数据核，前端仅以此描述行形状。
 */
export default interface Friends {
  userId: string;
  friendId: string;
  name: string;
  /** 我给该好友设的备注（私有）。显示口径：remark > name */
  remark?: string;
  avatar?: string;
  gender?: number;
  location?: string;
  black: number;
  flag?: number;
  birthday?: string;
  selfSignature?: string;
  sequence: number;
}
