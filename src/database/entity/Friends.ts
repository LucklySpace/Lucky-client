import { Column, Entity, FTS5, PrimaryKey } from "../orm/annotation/Decorators";
import BaseEntity from "../orm/BaseEntity";

/**
 * 好友关系本地缓存（字段与 im-business FriendProfileVo 一致）
 *
 * @table friends
 */
@FTS5({
  virtual_name: "friends_virtual",
  fields: ["friendId", "name", "alias", "location"],
  match_field: "name",
})
@Entity("friends")
export default class Friends extends BaseEntity {
  @Column("userId", "TEXT")
  userId!: string;

  @PrimaryKey(false)
  @Column("friendId", "TEXT")
  friendId!: string;

  @Column("name", "TEXT")
  name!: string;

  @Column("alias", "TEXT", true)
  alias?: string;

  @Column("avatar", "TEXT", true)
  avatar?: string;

  @Column("gender", "INTEGER", true)
  gender?: number;

  @Column("location", "TEXT", true)
  location?: string;

  @Column("black", "INTEGER")
  black!: number;

  @Column("flag", "INTEGER", true)
  flag?: number;

  @Column("birthday", "TEXT", true)
  birthday?: string;

  @Column("selfSignature", "TEXT", true)
  selfSignature?: string;

  @Column("sequence", "INTEGER")
  sequence!: number;
}
