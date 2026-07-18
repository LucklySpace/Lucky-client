import { describe, expect, it } from "vitest";
import {
  hydrateStoredMessage,
  isRecalledMessage,
  normalizeMessage,
  parseMessageBody,
  serializeMessageBody,
  type NormalizeContext,
} from "./chatMessage";
import { MessageContentType } from "../constants";

const ctx: NormalizeContext = {
  ownerId: "10001",
  self: { name: "我", avatar: "me.png" },
  getMember: id => (id === "10003" ? { name: "对方", avatar: "peer.png" } : undefined),
};

describe("normalizeMessage", () => {
  it("DB 行(JSON 字符串 body)归一为对象并派生 isOwner/name", () => {
    const row = {
      messageId: "1",
      fromId: "10003",
      toId: "10001",
      messageContentType: 1,
      messageBody: '{"text":"你好","mentionAll":false}',
      messageTime: 123,
      sequence: 5,
      messageType: 1000,
    };
    const m = normalizeMessage(row, { name: "对方" }, ctx);
    expect(m.messageBody.text).toBe("你好");
    expect(m.isOwner).toBe(false);
    expect(m.name).toBe("对方");
    expect(m.messageId).toBe("1");
    expect(m.sequence).toBe(5);
  });

  it("实时对象 body 保留 text，本人消息 isOwner=true", () => {
    const msg = {
      messageId: "2",
      fromId: "10001",
      toId: "10003",
      messageContentType: 1,
      messageBody: { text: "hi" },
      messageType: 1000,
    };
    const m = normalizeMessage(msg, null, ctx);
    expect(m.messageBody.text).toBe("hi");
    expect(m.isOwner).toBe(true);
    expect(m.name).toBe("我");
  });

  it("mention 字段统一为字符串数组", () => {
    const msg = {
      messageId: "3",
      fromId: "10003",
      messageContentType: 1,
      messageBody: { text: "@all", mentionAll: true, mentionedUserIds: [10001, ""] },
    };
    const m = normalizeMessage(msg, null, ctx);
    expect(m.mentionAll).toBe(true);
    expect(m.mentionedUserIds).toEqual(["10001"]);
  });
});

describe("normalizeMessage · 发送者显示名口径", () => {
  // 与 Rust 的 page_sender_name_follows_display_precedence 同口径：
  // 两边只改一边，同一个人在「实时到达」与「翻历史」时会显示成两个名字。
  const groupMsg = {
    messageId: "g1",
    fromId: "10003",
    groupId: "20001",
    messageContentType: 1,
    messageBody: { text: "hi" },
    messageTime: 123,
    sequence: 1,
    messageType: 1001,
  };
  const withMember = (member: Record<string, unknown>): NormalizeContext => ({
    ownerId: "10001",
    self: { name: "我", avatar: "me.png" },
    getMember: id => (id === "10003" ? (member as never) : undefined),
  });
  const nameOf = (raw: Record<string, unknown>, member: Record<string, unknown>) =>
    normalizeMessage(raw, { name: "技术群" }, withMember(member)).name;

  it("好友备注 > 群昵称 > 用户昵称", () => {
    expect(nameOf(groupMsg, { friendRemark: "王哥", groupNickname: "群里的老王", name: "老王" })).toBe("王哥");
    expect(nameOf(groupMsg, { groupNickname: "群里的老王", name: "老王" })).toBe("群里的老王");
    expect(nameOf(groupMsg, { name: "老王" })).toBe("老王");
  });

  it("空串=已清空：继续回退，不显示空白", () => {
    expect(nameOf(groupMsg, { friendRemark: "", groupNickname: "群里的老王", name: "老王" })).toBe("群里的老王");
    expect(nameOf(groupMsg, { friendRemark: "", groupNickname: "", name: "老王" })).toBe("老王");
  });

  // denorm senderNickname 与成员表 name 同属「他的用户昵称」这一档：denorm 优先
  // （退群/注销后成员表查不到，它是唯一还认得出人的来源），但压不过更高档的备注/群昵称。
  it("denorm senderNickname 只在用户昵称这一档生效", () => {
    const denorm = { ...groupMsg, senderNickname: "服务端昵称" };
    expect(nameOf(denorm, { name: "老王" })).toBe("服务端昵称");
    expect(nameOf(denorm, { friendRemark: "王哥", name: "老王" })).toBe("王哥");
    expect(nameOf(denorm, { groupNickname: "群里的老王", name: "老王" })).toBe("群里的老王");
  });

  // 群聊的 chat 身份是「群」不是「人」：回退成群名会让每个查不到的发送者都顶着群名、
  // 群头像发言（曾经的真实现象——成员表未同步时群里所有人都显示成群名）。
  it("群聊查不到成员时兜底「用户{fromId}」，绝不用群名/群头像", () => {
    const m = normalizeMessage(
      groupMsg,
      { name: "java开发测试群", avatar: "g.png", chatType: 1001 },
      { ownerId: "10001", self: { name: "我" }, getMember: () => undefined }
    );
    expect(m.name).toBe("用户10003");
    expect(m.name).not.toBe("java开发测试群");
    expect(m.avatar).toBe("");
  });

  it("单聊相反：会话身份就是对端本人，兜底到它是对的", () => {
    const m = normalizeMessage(
      { ...groupMsg, groupId: undefined, toId: "10001", messageType: 1000 },
      { name: "老王", avatar: "w.png", chatType: 1000 },
      { ownerId: "10001", self: { name: "我" }, getMember: () => undefined }
    );
    expect(m.name).toBe("老王");
    expect(m.avatar).toBe("w.png");
  });
});

describe("hydrateStoredMessage", () => {
  it("纯信任 Rust canonical：零派生，仅归一 extra 的 null→undefined", () => {
    // Rust 数据核已产出的完全渲染就绪 canonical（body 对象、isOwner/mention/sendStatus/name/avatar 全备）
    const canonical = {
      messageId: "9",
      fromId: "10003",
      toId: "10001",
      ownerId: "10001",
      messageContentType: 1,
      messageBody: { text: "来自 Rust" },
      messageTime: 1,
      sequence: 7,
      readStatus: 0,
      messageType: 1000,
      isOwner: false,
      mentionAll: false,
      mentionedUserIds: [],
      sendStatus: "sent",
      name: "对方", // Rust 已填充
      avatar: "peer.png",
      extra: null,
    };
    const m = hydrateStoredMessage(canonical);
    expect(m.messageBody.text).toBe("来自 Rust"); // 原样，无二次 parse
    expect(m.isOwner).toBe(false); // 采信 Rust
    expect(m.sendStatus).toBe("sent");
    expect(m.name).toBe("对方"); // 采信 Rust，前端不再派生
    expect(m.avatar).toBe("peer.png");
    expect(m.extra).toBeUndefined(); // null → undefined
  });
});

describe("parseMessageBody / serializeMessageBody", () => {
  it("对象 round-trip 保留 text", () => {
    expect(parseMessageBody(serializeMessageBody({ text: "你好" })).text).toBe("你好");
  });
  it("JSON 字符串数组 → parts", () => {
    expect(parseMessageBody('["a","b"]').parts).toEqual(["a", "b"]);
  });
  it("非法 JSON 字符串 → { text }", () => {
    expect(parseMessageBody("裸文本").text).toBe("裸文本");
  });
});

describe("isRecalledMessage", () => {
  it("按内容类型判定撤回", () => {
    expect(isRecalledMessage({ messageContentType: MessageContentType.RECALL_MESSAGE.code })).toBe(true);
    expect(isRecalledMessage({ messageContentType: 1 })).toBe(false);
  });
});
