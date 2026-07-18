import { invoke } from "@tauri-apps/api/core";
import { MessageType, StoresEnum } from "@/constants";
import type { PageResult} from "@/database";
import { Segmenter } from "@/database";
import { logger } from "@/hooks/useLogger";
import { useUserStore } from "@/store/modules/user";
import { highlightTextByTokens } from "@/utils/Strings";
import { defineStore } from "pinia";
import { ref } from "vue";

// ==================== 类型定义 ====================

/** 聚合后返回的会话级别搜索结果 */
interface ChatSearchResult {
  chatId: string;
  chatType: number;
  name: string;
  avatar?: string;
  unread?: number;
  message?: string;
  messageTime?: number;
  count?: number;
  /** 最近一条命中消息的 id，用于点击后跳转并高亮定位 */
  messageId?: string;
}

/** 历史消息搜索的会话上下文 */
interface ChatContext {
  toId: string;
  chatType: number;
  name?: string;
  avatar?: string;
}

/** 历史消息搜索的用户上下文 */
interface UserContext {
  ownerId: string;
  userInfo?: { name?: string; avatar?: string | null };
  groupMembers?: Map<string, { userId: string; name?: string; avatar?: string | null }>;
}

/** 历史消息搜索结果 */
interface HistorySearchResult {
  list: any[];
  total: number;
}



// 使用 setup 语法重构 Pinia store
export const useSearchStore = defineStore(StoresEnum.SEARCH, () => {
  // 响应式状态
  const searchResults = ref<any[]>([]);
  const recentItems = ref<any[]>([]);

  // 好友/群/会话/消息 数据全走 Rust 数据核，前端不再持有 mapper。
  const currentOwner = () => String(useUserStore().userId ?? "");

  /**
   * 清空搜索结果
   */
  function clearSearch() {
    searchResults.value = [];
    recentItems.value = [];
  }

  /** 联系人搜索：name / remark / location（内存 LIKE） */
  async function searchFriends(query: string) {
    const q = (query ?? "").trim().toLowerCase();
    const owner = currentOwner();
    if (!q || !owner) return [];
    const all = (await invoke<any[]>("friend_list", { ownerId: owner })) || [];
    return all.filter(f => [f.name, f.remark, f.location].some(v => String(v ?? "").toLowerCase().includes(q)));
  }

  /** 群组搜索：groupName / introduction（内存 LIKE） */
  async function searchGroups(query: string) {
    const q = (query ?? "").trim().toLowerCase();
    const owner = currentOwner();
    if (!q || !owner) return [];
    const all = (await invoke<any[]>("group_list", { ownerId: owner })) || [];
    return all.filter(g => [g.groupName, g.introduction].some(v => String(v ?? "").toLowerCase().includes(q)));
  }

  /**
   * 消息搜索：在 SingleMessage 和 GroupMessage 中匹配 messageBody
   * 返回按会话聚合的结果列表
   */
  async function searchMessages(query: string): Promise<ChatSearchResult[]> {
    const q = (query ?? "").trim();
    if (!q) return [];

    const MAX_RESULT_GROUPS = 200;

    try {
      const ownerId = String(useUserStore().userId ?? "");
      if (!ownerId) return [];

      // 1) Rust 数据核：跨单聊/群聊 FTS + 按会话聚合
      const aggs = await invoke<Array<{
        toId: string; chatType: number; count: number;
        lastMessageTime: number; lastMessage: string; lastMessageId: string;
      }>>("message_search", { ownerId, query: q });
      if (!aggs.length) return [];

      // 2) 查询 chats 元数据（Rust 数据核）并按 toId 合并
      const toIdList = aggs.map(a => a.toId).slice(0, MAX_RESULT_GROUPS);
      const wanted = new Set(toIdList.map(String));
      const allChats = (await invoke<any[]>("chat_list", { ownerId })) || [];
      const chatMap = new Map(
        allChats.filter(r => r?.toId != null && wanted.has(String(r.toId))).map(r => [String(r.toId), r])
      );

      const merged: ChatSearchResult[] = [];
      for (const a of aggs) {
        const chat = chatMap.get(a.toId);
        if (chat) {
          merged.push({ ...chat, count: a.count, messageTime: a.lastMessageTime, message: a.lastMessage, messageId: a.lastMessageId });
        }
        if (merged.length >= MAX_RESULT_GROUPS) break;
      }

      return merged.sort((a, b) => (b.messageTime ?? 0) - (a.messageTime ?? 0));
    } catch (err) {
      logger.error("search", "搜索消息失败", err);
      return [];
    }
  }

  // ==================== 历史消息搜索 ====================

  /**
   * 对搜索关键词进行分词处理
   */
  async function tokenizeQuery(query?: string | string[]): Promise<string[]> {
    if (Array.isArray(query)) {
      return query.map(String).map(t => t.trim().replace(/["']/g, "")).filter(Boolean);
    }

    const str = (query ?? "").trim();
    if (!str) return [];

    let tokens: string[];
    if (str.includes(" ")) {
      tokens = str.split(/\s+/);
    } else {
      try {
        const segmented = await Segmenter.segment(str);
        tokens = segmented?.length ? segmented : (/[\p{Script=Han}]/u.test(str) ? Array.from(str) : [str]);
      } catch {
        tokens = /[\p{Script=Han}]/u.test(str) ? Array.from(str) : [str];
      }
    }

    return tokens.map(t => t.trim().replace(/["']/g, "")).filter(Boolean);
  }

  /**
   * 在指定会话中搜索历史消息
   *
   * @param chatContext - 会话上下文（toId, chatType, name, avatar）
   * @param userContext - 用户上下文（ownerId, userInfo, groupMembers）
   * @param pageInfo - 分页参数
   * @param query - 搜索关键词（可选）
   */
  async function searchChatHistory(
    chatContext: ChatContext,
    userContext: UserContext,
    pageInfo: PageResult<any>,
    query?: string | string[]
  ): Promise<HistorySearchResult> {
    const EMPTY_RESULT: HistorySearchResult = { list: [], total: 0 };

    // 参数校验
    if (!chatContext?.toId || !userContext?.ownerId) {
      return EMPTY_RESULT;
    }

    const { toId, chatType, name: chatName, avatar: chatAvatar } = chatContext;
    const { ownerId, userInfo, groupMembers } = userContext;
    const isSingleChat = chatType === MessageType.SINGLE_MESSAGE.code;

    try {
      // 分词仅用于前端高亮；匹配/分页/取记录全在 Rust 数据核（FTS）
      const tokens = await tokenizeQuery(query);
      const queryStr = Array.isArray(query) ? query.join(" ") : String(query ?? "");

      // 1) Rust 会话内 FTS 搜索（分页），返回完整消息行 + total
      const res = await invoke<{ list: any[]; total: number }>("message_search_in_chat", {
        ownerId,
        chatType,
        peer: String(toId),
        query: queryStr,
        page: pageInfo.page,
        size: pageInfo.size,
      });
      const records = res.list ?? [];
      if (!records.length) {
        return { list: [], total: res.total ?? 0 };
      }

      // 5) 构建成员映射（群聊场景）
      const memberMap = groupMembers ?? new Map();

      // 6) 格式化结果
      const list = records.map((item: any) => {
        if (!item) return null;

        // 解析 messageBody
        let body: any;
        if (typeof item.messageBody === "string") {
          try {
            body = JSON.parse(item.messageBody);
          } catch {
            body = { text: item.messageBody ?? "" };
          }
        } else {
          body = item.messageBody ?? {};
        }

        // 高亮搜索词
        if (tokens.length && body?.text) {
          body.text = highlightTextByTokens(body.text, tokens);
        }

        const isOwner = String(ownerId) === String(item.fromId);
        const member = !isSingleChat ? memberMap.get?.(item.fromId) : null;

        return {
          ...item,
          messageBody: body,
          name: isOwner ? userInfo?.name : isSingleChat ? chatName : member?.name ?? "未知",
          avatar: isOwner ? userInfo?.avatar : isSingleChat ? chatAvatar : member?.avatar ?? "",
          isOwner
        };
      }).filter(Boolean);

      return { list, total: res.total ?? 0 };
    } catch (err) {
      logger.error("search", "搜索聊天记录失败", err);
      return EMPTY_RESULT;
    }
  }

  // ==================== 导出 ====================

  return {
    // 状态
    searchResults,
    recentItems,

    // 方法
    clearSearch,
    searchFriends,
    searchGroups,
    searchMessages,
    searchChatHistory,
    tokenizeQuery
  };
});
