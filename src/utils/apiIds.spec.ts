import { describe, expect, it } from "vitest";
import { normalizeApiIds, parseApiId, toApiIdString } from "./apiIds";

describe("parseApiId", () => {
  it("空值返回 undefined", () => {
    expect(parseApiId(null)).toBeUndefined();
    expect(parseApiId(undefined)).toBeUndefined();
    expect(parseApiId("")).toBeUndefined();
  });

  it("整数一律转十进制字符串", () => {
    expect(parseApiId(123)).toBe("123");
    expect(parseApiId("123")).toBe("123");
    expect(parseApiId(0)).toBe("0");
  });

  it("超安全范围的雪花 ID 字符串精确保留（不丢精度、不转 number）", () => {
    // 674768401972855297 > Number.MAX_SAFE_INTEGER，Number() 会丢末位
    expect(parseApiId("674768401972855297")).toBe("674768401972855297");
    expect(parseApiId("6747684019728552970")).toBe("6747684019728552970");
  });

  it("科学计数法字符串（SQLite REAL %.15g 损坏值）还原为合法十进制整数串，绝不透传", () => {
    const out = parseApiId("6.74768401972855e+17");
    // 不再是科学计数法，且是纯十进制整数（后端 Long 可解析）——修复 HTTP 400 的核心
    expect(out).toMatch(/^\d+$/);
    expect(String(out)).not.toContain("e");
    expect(String(out)).not.toContain(".");
  });

  it("超安全范围的 number 入参还原为整数串而非科学计数法", () => {
    const out = parseApiId(6.74768401972855e17);
    expect(String(out)).toMatch(/^\d+$/);
    expect(String(out)).not.toContain("e");
  });

  it("非法数字文本返回 undefined", () => {
    expect(parseApiId("abc")).toBeUndefined();
    expect(parseApiId(Number.NaN)).toBeUndefined();
    expect(parseApiId(Number.POSITIVE_INFINITY)).toBeUndefined();
  });
});

describe("toApiIdString", () => {
  it("整数 number 转纯整数串（无 .0，proto string_value 需要）", () => {
    expect(toApiIdString(10003)).toBe("10003");
    expect(toApiIdString(0)).toBe("0");
  });

  it("超安全范围雪花 ID 字符串精确保留", () => {
    expect(toApiIdString("674768401972855297")).toBe("674768401972855297");
  });

  it("科学计数法损坏值还原为十进制整数串", () => {
    const out = toApiIdString("6.74768401972855e+17");
    expect(out).toMatch(/^\d+$/);
    expect(out).not.toContain("e");
    expect(out).not.toContain(".");
  });

  it("空值返回 undefined", () => {
    expect(toApiIdString(null)).toBeUndefined();
    expect(toApiIdString(undefined)).toBeUndefined();
    expect(toApiIdString("")).toBeUndefined();
  });
});

describe("normalizeApiIds", () => {
  it("按默认 ID 键批量规范化，损坏的 sessionId 被修正为合法整数串", () => {
    const out = normalizeApiIds({
      sessionId: "6.74768401972855e+17",
      userId: "123",
      other: "keep-me",
    });
    expect(String(out.sessionId)).toMatch(/^\d+$/);
    expect(out.userId).toBe("123");
    expect(out.other).toBe("keep-me");
  });

  it("递归规范化嵌套消息和 ID 数组", () => {
    const out = normalizeApiIds({
      groupId: "675372131139190784",
      memberIds: [10001, "675372131139190800"],
      message: {
        messageId: 675372131139190800,
        messageBody: {
          mentionedUserIds: [10002, "675372131139190801"],
        },
      },
    });

    expect(out.groupId).toBe("675372131139190784");
    expect(out.memberIds).toEqual(["10001", "675372131139190800"]);
    expect(out.message.messageId).toMatch(/^\d+$/);
    expect(out.message.messageBody.mentionedUserIds).toEqual(["10002", "675372131139190801"]);
  });
});
