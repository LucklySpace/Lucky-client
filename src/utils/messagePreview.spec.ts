import { beforeEach, describe, expect, it, vi } from "vitest";

// i18n 以「返回 key」方式打桩：既能断言 key 映射正确，也能验证是在调用时才解析（而非模块加载时固化）。
const { t } = vi.hoisted(() => ({ t: vi.fn((key: string) => key) }));
vi.mock("@/i18n", () => ({ globalI18n: { global: { t } } }));

import { MessageContentType } from "@/constants";
import {
  getContentTypePlaceholder,
  getMessagePreviewText,
  getPartTypePlaceholder,
  pickPreviewText,
} from "./messagePreview";

const KEY = {
  image: "pages.chat.preview.image",
  sticker: "pages.chat.preview.sticker",
  video: "pages.chat.preview.video",
  audio: "pages.chat.preview.audio",
  file: "pages.chat.preview.file",
  location: "pages.chat.preview.location",
  groupInvite: "pages.chat.preview.groupInvite",
  unknown: "pages.chat.preview.unknown",
} as const;

beforeEach(() => {
  t.mockClear();
  t.mockImplementation((key: string) => key);
});

describe("getContentTypePlaceholder（内容类型码 → 占位）", () => {
  it.each([
    [MessageContentType.IMAGE.code, KEY.image],
    [MessageContentType.STICKER.code, KEY.sticker],
    [MessageContentType.VIDEO.code, KEY.video],
    [MessageContentType.AUDIO.code, KEY.audio],
    [MessageContentType.FILE.code, KEY.file],
    [MessageContentType.LOCATION.code, KEY.location],
    [MessageContentType.INVITE_TO_GROUP.code, KEY.groupInvite],
  ])("码 %i 映射到 %s", (code, key) => {
    expect(getContentTypePlaceholder(code)).toBe(key);
  });

  it("未知码回退到 unknown 占位", () => {
    expect(getContentTypePlaceholder(99999)).toBe(KEY.unknown);
  });
});

describe("getPartTypePlaceholder（复杂消息 part 类型串 → 占位）", () => {
  it.each([
    ["image", KEY.image],
    ["sticker", KEY.sticker],
    ["video", KEY.video],
    ["audio", KEY.audio],
    ["file", KEY.file],
    ["location", KEY.location],
  ])("part 类型 %s 映射到 %s", (type, key) => {
    expect(getPartTypePlaceholder(type)).toBe(key);
  });

  it("未知 part 类型回退到 unknown 占位（旧实现曾错误回退到 file）", () => {
    expect(getPartTypePlaceholder("whatever")).toBe(KEY.unknown);
  });
});

describe("getMessagePreviewText（整条预览）", () => {
  it("文本：从 {text} / {message} / 裸字符串三种形态取正文", () => {
    const code = MessageContentType.TEXT.code;
    expect(getMessagePreviewText(code, { text: "hi" })).toBe("hi");
    expect(getMessagePreviewText(code, { message: "hi" })).toBe("hi");
    expect(getMessagePreviewText(code, "hi")).toBe("hi");
  });

  it("文本：body 缺失时返回空串（null-safe，不抛）", () => {
    const code = MessageContentType.TEXT.code;
    expect(getMessagePreviewText(code, null)).toBe("");
    expect(getMessagePreviewText(code, undefined)).toBe("");
    expect(getMessagePreviewText(code, {})).toBe("");
  });

  // 回归：会话列表里图片消息预览空白。根因是同步路径 `if (!messageObj) return ""` 提前返回，
  // 而非文本消息的占位「只依赖 contentType、不需要消息体」。
  it.each([undefined, null, "", {}])(
    "非文本：body 为 %o 时仍必须返回类型占位，而不是空串",
    (body) => {
      expect(getMessagePreviewText(MessageContentType.IMAGE.code, body)).toBe(KEY.image);
    }
  );

  it("非文本：各类型都产出对应占位（不受 body 影响）", () => {
    expect(getMessagePreviewText(MessageContentType.VIDEO.code, { path: "x" })).toBe(KEY.video);
    expect(getMessagePreviewText(MessageContentType.FILE.code, undefined)).toBe(KEY.file);
    expect(getMessagePreviewText(MessageContentType.LOCATION.code, {})).toBe(KEY.location);
  });

  it("contentType 为字符串数字时按数字解析", () => {
    expect(getMessagePreviewText(String(MessageContentType.IMAGE.code), {})).toBe(KEY.image);
  });

  it("contentType 缺失/非法时返回空串", () => {
    expect(getMessagePreviewText(null, { text: "hi" })).toBe("");
    expect(getMessagePreviewText(undefined, { text: "hi" })).toBe("");
    expect(getMessagePreviewText("", { text: "hi" })).toBe("");
    expect(getMessagePreviewText("abc", { text: "hi" })).toBe("");
  });

  it("占位在调用时才 t() 解析，故语言切换后立即生效（映射表存 key 而非已解析文案）", () => {
    expect(getContentTypePlaceholder(MessageContentType.IMAGE.code)).toBe(KEY.image);
    t.mockImplementation((key: string) => (key === KEY.image ? "[Image]" : key));
    expect(getContentTypePlaceholder(MessageContentType.IMAGE.code)).toBe("[Image]");
    expect(t).toHaveBeenLastCalledWith(KEY.image);
  });
});

describe("pickPreviewText（会话列表预览取值）", () => {
  it("文本消息取 originalText（正文，保留 @token）", () => {
    expect(pickPreviewText({ originalText: "@张三 hi", plainText: "[有人@我] hi" })).toBe("@张三 hi");
  });

  // 回归：非文本消息 originalText 是空串，用 ?? 不会回退 → 会话预览空白。
  it("非文本消息 originalText 为空串时必须回退到 plainText 的占位（不能用 ??）", () => {
    expect(pickPreviewText({ originalText: "", plainText: "[图片]" })).toBe("[图片]");
  });

  it("两者皆空 / 传入空值时返回空串", () => {
    expect(pickPreviewText({ originalText: "", plainText: "" })).toBe("");
    expect(pickPreviewText(null)).toBe("");
    expect(pickPreviewText(undefined)).toBe("");
  });
});
