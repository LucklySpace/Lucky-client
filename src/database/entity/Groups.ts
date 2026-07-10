import { Column, Entity, FTS5, PrimaryKey } from "../orm/annotation/Decorators";
import BaseEntity from "../orm/BaseEntity";

/**
 * 群摘要本地缓存（对齐 im-business GroupSummaryVo）
 *
 * @table groups
 */
@FTS5({
  virtual_name: "groups_virtual",
  fields: ["groupId", "groupName", "introduction"],
  match_field: "groupName",
})
@Entity("groups")
export default class Groups extends BaseEntity {
  @PrimaryKey(false)
  @Column("groupId", "TEXT")
  groupId!: string;

  @Column("groupName", "TEXT")
  groupName!: string;

  @Column("ownerId", "TEXT", true)
  ownerId?: string;

  @Column("avatar", "TEXT", true)
  avatar?: string;

  @Column("introduction", "TEXT", true)
  introduction?: string;

  @Column("notification", "TEXT", true)
  notification?: string;

  @Column("groupType", "INTEGER", true)
  groupType?: number;

  @Column("status", "INTEGER", true)
  status?: number;

  /** GroupSummaryVo.mute：1 正常，0 全员禁言 */
  @Column("muteAll", "INTEGER", true)
  muteAll?: number;

  @Column("applyJoinType", "INTEGER", true)
  applyJoinType?: number;

  @Column("memberCount", "INTEGER", true)
  memberCount?: number;
}
