import { describe, expect, it } from "vitest";
import {
  toGroupMemberEntities,
  toGroupMemberMap,
} from "./toEntity";

// 消息实体映射（single/groupEntityFrom*）已随消息域迁 Rust 数据核删除，
// 对应用例移至 src-tauri/src/data/message.rs 单测。

describe("toGroupMemberEntities（群成员 → SQLite 缓存）", () => {
  it("生成稳定复合主键并规范化用户字段", () => {
    const rows = toGroupMemberEntities("20001", [
      { userId: 10001, name: "Alice", avatar: "a.png", role: 0, mute: 1 },
      { memberId: "10002", groupNickname: "Bob", remark: "B", friendRemark: "老B", muteEndTime: 123 },
      { name: "invalid" },
    ], 1710000000000);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: "20001:10001",
      groupId: "20001",
      userId: "10001",
      name: "Alice",
      updatedAt: 1710000000000,
    });
    // name 恒为「用户昵称」，缺失则回退 userId——不再把群昵称烤进 name，
    // 否则显示优先级（friendRemark > groupNickname > name）会被架空
    expect(rows[1]).toMatchObject({
      id: "20001:10002",
      name: "10002",
      groupNickname: "Bob",
      remark: "B",
      friendRemark: "老B",
      muteEndTime: 123,
    });
  });

  it("缓存行可恢复为 @ 人使用的成员 Map", () => {
    const map = toGroupMemberMap([
      { id: "g:u1", groupId: "g", userId: "u1", name: "Alice", role: 0, updatedAt: 1 },
      { id: "g:u2", groupId: "g", userId: "u2", name: "Bob", groupNickname: "B", friendRemark: "老B", mute: 1, updatedAt: 1 },
    ]);

    expect(map.u1).toMatchObject({ userId: "u1", name: "Alice", role: 0 });
    expect(map.u2).toMatchObject({ userId: "u2", name: "Bob", groupNickname: "B", friendRemark: "老B", mute: 1 });
  });
});
