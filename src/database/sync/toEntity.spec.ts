import { describe, expect, it } from "vitest";
import {
  toGroupMemberEntities,
  toGroupMemberMap,
  groupEntityFromCanonical,
  messageBodyTextForFts,
  singleEntityFromCanonical,
  singleEntityFromHistory,
} from "./toEntity";
import type { ChatMessage } from "@/models/chatMessage";

const canonical = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  messageId: "2",
  fromId: "10001",
  toId: "10003",
  groupId: undefined,
  ownerId: "10001",
  messageContentType: 1,
  messageBody: { text: "hi" },
  messageTime: 1,
  sequence: 2,
  readStatus: 0,
  messageType: 1000,
  sendStatus: "sent",
  isOwner: true,
  name: "",
  avatar: "",
  mentionAll: false,
  mentionedUserIds: [],
  ...over,
});

describe("singleEntityFromHistory（MessageRecordVo → 实体）", () => {
  it("读 message 字段并序列化为含 text 的 JSON", () => {
    const e = singleEntityFromHistory(
      { messageId: "1", fromId: "10003", messageContentType: 1, message: { text: "你好" }, sequence: 5 },
      { ownerId: "10001", messageTypeCode: 1000, toId: "10003" }
    );
    expect(e.fromId).toBe("10003");
    expect(e.messageContentType).toBe(1);
    expect(messageBodyTextForFts(e.messageBody)).toBe("你好");
  });

  it("对方发来的历史：toId 推导为自己（ownerId），双向匹配才读得出", () => {
    const e = singleEntityFromHistory(
      { messageId: "1", fromId: "10003", messageContentType: 1, message: { text: "你好" }, sequence: 5 },
      { ownerId: "10001", messageTypeCode: 1000, toId: "10003" }
    );
    expect(e.fromId).toBe("10003");
    expect(e.toId).toBe("10001");
  });

  it("自己发的历史：toId 推导为对端（ctx.toId）", () => {
    const e = singleEntityFromHistory(
      { messageId: "2", fromId: "10001", messageContentType: 1, message: { text: "hi" }, sequence: 6 },
      { ownerId: "10001", messageTypeCode: 1000, toId: "10003" }
    );
    expect(e.fromId).toBe("10001");
    expect(e.toId).toBe("10003");
  });

  it("无 messageId 返回空对象（会被上层过滤）", () => {
    expect(singleEntityFromHistory({}, { ownerId: "1", messageTypeCode: 1000 })).toEqual({});
  });
});

describe("singleEntityFromCanonical（ChatMessage → 实体）", () => {
  it("messageBody 对象序列化一次为 JSON 字符串且含 text", () => {
    const e = singleEntityFromCanonical(canonical());
    expect(e.messageId).toBe("2");
    expect(e.fromId).toBe("10001");
    expect(e.toId).toBe("10003");
    expect(typeof e.messageBody).toBe("string");
    expect(messageBodyTextForFts(e.messageBody)).toBe("hi");
  });
});

describe("groupEntityFromCanonical（ChatMessage → 群实体）", () => {
  it("写入 groupId 并序列化 messageBody", () => {
    const e = groupEntityFromCanonical(
      canonical({ groupId: "20002", toId: undefined, messageType: 1001, messageBody: { text: "群消息" } })
    );
    expect(e.groupId).toBe("20002");
    expect(messageBodyTextForFts(e.messageBody)).toBe("群消息");
  });
});

describe("toGroupMemberEntities（群成员 → SQLite 缓存）", () => {
  it("生成稳定复合主键并规范化用户字段", () => {
    const rows = toGroupMemberEntities("20001", [
      { userId: 10001, name: "Alice", avatar: "a.png", role: 0, mute: 1 },
      { memberId: "10002", alias: "Bob", remark: "B", muteEndTime: 123 },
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
    expect(rows[1]).toMatchObject({
      id: "20001:10002",
      name: "Bob",
      remark: "B",
      muteEndTime: 123,
    });
  });

  it("缓存行可恢复为 @ 人使用的成员 Map", () => {
    const map = toGroupMemberMap([
      { id: "g:u1", groupId: "g", userId: "u1", name: "Alice", role: 0, updatedAt: 1 },
      { id: "g:u2", groupId: "g", userId: "u2", name: "Bob", alias: "B", mute: 1, updatedAt: 1 },
    ]);

    expect(map.u1).toMatchObject({ userId: "u1", name: "Alice", role: 0 });
    expect(map.u2).toMatchObject({ userId: "u2", name: "Bob", alias: "B", mute: 1 });
  });
});
