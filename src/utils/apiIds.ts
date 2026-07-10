/**
 * 出站 ID 规范化（与后端 Long 及移动端一致），保证发给后端的 ID 恒为可被 Long 反序列化的形态：
 * 所有 ID 均使用**十进制整数字符串**，避免 JS number 在雪花 ID 上丢精度，也避免同一字段 number/string 混用。
 *
 * 关键：绝不把科学计数法/浮点字符串（如 SQLite 对 REAL 列的 `%.15g` 输出 "6.74e+17"）原样透传，
 * 否则后端 `Long` 反序列化抛 HttpMessageNotReadableException（HTTP 400）。此类已损坏的 ID
 * 无法恢复原值，退而还原为合法十进制整数串，使请求至少合法可解析。
 */
export function parseApiId(
  value: string | number | null | undefined
): string | undefined {
  if (value == null || value === "") return undefined;

  if (typeof value === "number") {
    if (!Number.isFinite(value)) return undefined;
    return BigInt(Math.trunc(value)).toString();
  }

  const s = String(value).trim();
  // 纯十进制整数：原样保留字符串（雪花 ID 精确不丢精度）
  if (/^-?\d+$/.test(s)) {
    return s;
  }
  // 科学计数法 / 浮点等已损坏的 ID 文本：还原为合法整数串，避免后端 Long 反序列化 400
  const n = Number(s);
  if (!Number.isFinite(n)) return undefined;
  return BigInt(Math.trunc(n)).toString();
}

/**
 * 强制转成十进制整数字符串（在 {@link parseApiId} 基础上再 String 化）。
 * 用于 WS 上行消息体 ID：proto 编码时字符串走 `string_value`、数字走 `number_value`(double)，
 * 后者会让 >2^53 的雪花 ID 丢精度，故 ID 必须以字符串出站。
 */
export function toApiIdString(
  value: string | number | null | undefined
): string | undefined {
  return parseApiId(value);
}

const DEFAULT_ID_KEYS = [
  "fromId",
  "toId",
  "userId",
  "groupId",
  "sessionId",
  "sequence",
  "ownerId",
  "targetUserId",
  "requestId",
  "inviterId",
  "verifierId",
  "messageId",
  "chatId",
  "friendId",
  "memberId",
  "entityId",
  "actorId",
  "recipientId",
  "id",
] as const;

const DEFAULT_ID_ARRAY_KEYS = [
  "memberIds",
  "userIds",
  "targetUserIds",
  "mentionedUserIds",
] as const;

export function normalizeApiIds<T extends object>(
  data: T,
  keys: readonly string[] = DEFAULT_ID_KEYS
): T {
  const idKeys = new Set(keys);
  const idArrayKeys = new Set<string>(DEFAULT_ID_ARRAY_KEYS);

  const normalizeValue = (value: unknown, key?: string): unknown => {
    if (value == null) return value;

    if (idKeys.has(key ?? "")) {
      return parseApiId(value as string | number);
    }

    if (Array.isArray(value)) {
      return value
        .map((item) => {
          if (idArrayKeys.has(key ?? "")) {
            return parseApiId(item as string | number);
          }
          return normalizeValue(item);
        })
        .filter((item) => item !== undefined);
    }

    if (typeof value === "object") {
      return normalizeApiIds(value as Record<string, unknown>, keys);
    }

    return value;
  };

  const payload: Record<string, unknown> = {};
  const source = data as Record<string, unknown>;
  for (const [key, value] of Object.entries(source)) {
    payload[key] = normalizeValue(value, key);
  }

  for (const key of keys) {
    const value = payload[key];
    if (value != null) {
      payload[key] = parseApiId(value as string | number);
    }
  }
  return payload as T;
}
