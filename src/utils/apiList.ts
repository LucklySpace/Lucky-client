/**
 * 解析后端列表响应（items 包装或裸数组），与 lucky-cloud *ListVo 及移动端 ApiResponse 对齐。
 */
export function extractListItems<T = Record<string, unknown>>(json: unknown): T[] {
  if (json == null) return [];

  if (Array.isArray(json)) {
    return json as T[];
  }

  if (typeof json === "object") {
    const map = json as Record<string, unknown>;
    const items = map.items;
    if (Array.isArray(items)) {
      return items as T[];
    }

    for (const value of Object.values(map)) {
      if (Array.isArray(value) && value.length > 0 && typeof value[0] === "object") {
        return value as T[];
      }
    }
  }

  return [];
}
