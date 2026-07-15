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
