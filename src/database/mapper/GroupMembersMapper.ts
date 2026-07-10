import GroupMembers from "../entity/GroupMembers";
import { BaseMapper } from "../orm/BaseMapper";

class GroupMembersMapper extends BaseMapper<GroupMembers> {
  constructor() {
    super(GroupMembers);
  }

  async findByGroupId(groupId: string | number): Promise<GroupMembers[]> {
    return this.database.query<GroupMembers>(
      `SELECT * FROM ${this.tableName} WHERE groupId = ? ORDER BY role ASC, COALESCE(alias, name, userId) ASC`,
      [String(groupId)]
    );
  }

  async removeByGroupId(groupId: string | number): Promise<void> {
    await this.database.execute(`DELETE FROM ${this.tableName} WHERE groupId = ?`, [String(groupId)]);
  }

  async removeMember(groupId: string | number, userId: string | number): Promise<void> {
    await this.database.execute(
      `DELETE FROM ${this.tableName} WHERE groupId = ? AND userId = ?`,
      [String(groupId), String(userId)]
    );
  }
}

export default GroupMembersMapper;
