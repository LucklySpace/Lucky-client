import { MessageContentType } from "@/constants";
import { globalI18n } from "@/i18n";

/**
 * 消息「类型化预览」的<b>单一事实源</b>——会话列表、同步、复杂消息摘要等一处共用。
 *
 * 设计：映射表只存 i18n <b>key</b>，在调用时才 `t()` 解析，因此天然跟随语言切换（勿存已解析的字符串）。
 * 两个维度共享同一批文案 key：
 * - 内容类型码（{@link MessageContentType} 的 code）
 * - 复杂消息 part 的类型串（"image"/"video"…）
 */

const t = (key: string): string => (globalI18n.global.t as (k: string) => string)(key);

/** 预览文案的 i18n key（zh/en 均已配置：[图片]/[Image] 等）。 */
const PREVIEW_KEY = {
  image: "pages.chat.preview.image",
  sticker: "pages.chat.preview.sticker",
  video: "pages.chat.preview.video",
  audio: "pages.chat.preview.audio",
  file: "pages.chat.preview.file",
  location: "pages.chat.preview.location",
  groupInvite: "pages.chat.preview.groupInvite",
  callRecord: "pages.chat.preview.callRecord",
  unknown: "pages.chat.preview.unknown",
} as const;

type PreviewKind = keyof typeof PREVIEW_KEY;

/** 内容类型 code → 预览种类。 */
const CODE_TO_KIND: Readonly<Record<number, PreviewKind>> = {
  [MessageContentType.IMAGE.code]: "image",
  [MessageContentType.STICKER.code]: "sticker",
  [MessageContentType.VIDEO.code]: "video",
  [MessageContentType.AUDIO.code]: "audio",
  [MessageContentType.FILE.code]: "file",
  [MessageContentType.LOCATION.code]: "location",
  [MessageContentType.LOCATION_SHARE.code]: "location",
  [MessageContentType.INVITE_TO_GROUP.code]: "groupInvite",
  [MessageContentType.CALL_RECORD.code]: "callRecord",
};

/** 复杂消息 part 类型串 → 预览种类。 */
const PART_TYPE_TO_KIND: Readonly<Record<string, PreviewKind>> = {
  image: "image",
  sticker: "sticker",
  video: "video",
  audio: "audio",
  file: "file",
  location: "location",
};

/** 非文本内容类型的本地化占位（未知类型回退「[未知消息类型]」）。 */
export function getContentTypePlaceholder(code: number): string {
  return t(PREVIEW_KEY[CODE_TO_KIND[code] ?? "unknown"]);
}

/** 复杂消息 part 类型串的本地化占位（未知类型回退「[未知消息类型]」）。 */
export function getPartTypePlaceholder(type: string): string {
  return t(PREVIEW_KEY[PART_TYPE_TO_KIND[type] ?? "unknown"]);
}

/**
 * 从 buildMessagePreview 的结果里挑选「会话列表」要展示的预览文案。
 *
 * 文本消息：`originalText` 是正文（保留 @token）；
 * 非文本消息（图片/视频/文件…）：`originalText` 为<b>空串</b>，占位（如「[图片]」）在 `plainText`。
 * 故必须用 `||` 而非 `??`——`??` 只对 null/undefined 回退，空串不回退，会让非文本预览变空白。
 */
export function pickPreviewText(
  preview?: { originalText?: string; plainText?: string } | null
): string {
  return preview?.originalText || preview?.plainText || "";
}

/**
 * 单条消息的会话/列表预览文案：
 * - 文本：返回正文（兼容 body 为字符串或 {text}/{message} 对象，null-safe）
 * - 非文本：返回类型占位（[图片]/[视频]…），<b>无需消息体</b>
 * contentType 缺失/非法时返回空串。
 */
export function getMessagePreviewText(contentType: unknown, body?: unknown): string {
  if (contentType == null || contentType === "") return "";
  const code = typeof contentType === "number" ? contentType : parseInt(String(contentType), 10);
  if (Number.isNaN(code)) return "";

  if (code === MessageContentType.TEXT.code) {
    if (typeof body === "string") return body;
    const obj = body as { message?: unknown; text?: unknown } | null | undefined;
    return String(obj?.message ?? obj?.text ?? "");
  }
  return getContentTypePlaceholder(code);
}
