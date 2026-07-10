import { Column, Entity, Index, PrimaryKey } from "../orm/annotation/Decorators";
import BaseEntity from "../orm/BaseEntity";

/**
 * 群成员本地缓存。
 *
 * @table group_members
 */
@Index(["groupId"], { name: "idx_group_members_group" })
@Index(["userId"], { name: "idx_group_members_user" })
@Entity("group_members")
export default class GroupMembers extends BaseEntity {
  @PrimaryKey(false)
  @Column("id", "TEXT")
  id!: string;

  @Column("groupId", "TEXT")
  groupId!: string;

  @Column("userId", "TEXT")
  userId!: string;

  @Column("name", "TEXT")
  name!: string;

  @Column("avatar", "TEXT", true)
  avatar?: string;

  @Column("role", "INTEGER", true)
  role?: number;

  @Column("alias", "TEXT", true)
  alias?: string;

  @Column("remark", "TEXT", true)
  remark?: string;

  @Column("mute", "INTEGER", true)
  mute?: number;

  @Column("muteEndTime", "INTEGER", true)
  muteEndTime?: number;

  @Column("muteDuration", "INTEGER", true)
  muteDuration?: number;

  @Column("joinTime", "INTEGER", true)
  joinTime?: number;

  @Column("updatedAt", "INTEGER")
  updatedAt!: number;
}
