// 数据同步协调器：从 MainManager 抽出的会话/好友群组/历史/离线补发同步逻辑。
// 让 core.ts 回归「编排」本职，同步细节内聚于此。全程绑定会话世代（isFresh），切号后迟到结果一律丢弃。

import { invoke } from "@tauri-apps/api/core";
import api from "@/api/index";
import { MessageType } from "@/constants";
import type Chats from "@/database/entity/Chats";
import { toChatEntities } from "@/database/sync/toEntity";
import { logger } from "@/hooks/useLogger";
import type { useChatStore } from "@/store/modules/chat";
import type { useFriendsStore } from "@/store/modules/friends";
import type { useGroupStore } from "@/store/modules/group";
import type { useUserStore } from "@/store/modules/user";
import { hydrateSessionIdCache, ingestChatSessionList, resolveSessionId } from "@/utils/chatCommand";
import { nextHistoryCursor } from "@/utils/historySync";
import { boot } from "@/utils/logMessage";
import { toHistoryChatType } from "@/utils/messageCommand";
import { getMessagePreviewText } from "@/utils/messagePreview";

/** 会话世代指纹：世代号 + userId，用于丢弃切号后旧账号的迟到结果 */
export type SessionToken = { epoch: number; userId: string };

export interface DataSyncDeps {
  stores: {
    user: ReturnType<typeof useUserStore>;
    chat: ReturnType<typeof useChatStore>;
    friend: ReturnType<typeof useFriendsStore>;
    group: ReturnType<typeof useGroupStore>;
  };
  /** 会话是否仍是当初抓取的那一个（世代号 + userId 未变） */
  isFresh: (token: SessionToken) => boolean;
}

/** 历史消息同步每页数量 */
const HISTORY_PAGE_LIMIT = 100;
/** 离线消息同步最大并发数 */
const MAX_CONCURRENT_SYNC = 5;
/** 群成员同步并发数 */
const GROUP_MEMBER_CONCURRENCY = 3;
/** 离线补发最小触发间隔：重连风暴下避免把补发接口打穿 */
const OFFLINE_REPLAY_MIN_INTERVAL = 30_000;

export class DataSyncCoordinator {
  /** 是否已在本轮连接中触发过离线补发 */
  private offlineReplayTriggered = false;
  /** 上次真正发出补发请求的时刻，配合节流 */
  private lastOfflineReplayAt = 0;
  /** 节流窗口内的待执行补发（窗口末尾合并触发一次） */
  private offlineReplayTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: DataSyncDeps) {}

  private get log() { return logger; }

  // ==================== 关键同步（READY 前完成） ====================

  /** 会话列表增量同步（服务端 → 本地库 → chat store）。启动时用，只取游标之后的增量。 */
  async syncChatSessions(token: SessionToken): Promise<void> {
    return this.pullChatSessions(token, false);
  }

  /**
   * 会话列表**全量**重拉（sequence=0）。
   *
   * 「改群名 / 改备注」这类变更**不会 bump 会话 sequence**（sequence 只随新消息推进），
   * 增量同步按 `sequence > 游标` 过滤，天然拿不到它们——只能全量。
   * 会话标题由服务端按「我的备注 > 公共名」解析后给出，故必须回服务端，
   * 读本地库（`chat_list`）拿到的还是旧名字。
   */
  async refreshChatSessions(token: SessionToken): Promise<void> {
    return this.pullChatSessions(token, true);
  }

  private async pullChatSessions(token: SessionToken, full: boolean): Promise<void> {
    if (!this.deps.isFresh(token)) return;
    const { chat, user } = this.deps.stores;
    const ownerId = String(user.userId ?? "");

    try {
      const lastChat = full
        ? null
        : await invoke<{ sequence?: number } | null>("chat_last", { ownerId });
      const sequence = lastChat?.sequence ?? 0;
      const res: any = await api.GetChatList({ ownerId: user.userId, sequence });

      if (Array.isArray(res) && res.length > 0) {
        ingestChatSessionList(res);
        const rows = toChatEntities(res, (item) => {
          let parsedMessage = item.message;
          try {
            if (typeof item.message === "string" && item.message) parsedMessage = JSON.parse(item.message);
          } catch { /* 忽略解析错误 */ }
          return getMessagePreviewText(item.messageContentType as number, parsedMessage);
        });

        await invoke("chat_upsert_batch", { ownerId, chats: rows });
        hydrateSessionIdCache(rows);
      }
      this.log.prettySuccess("chat", boot.done(full ? "会话列表全量重拉" : "会话列表同步"));
    } catch (err) {
      this.log.prettyWarn("chat", boot.fail(full ? "会话列表全量重拉" : "会话列表同步"), err);
    } finally {
      // 写 chat store 前再校验一次：切号后旧账号的会话列表不得覆盖新账号内存态
      if (this.deps.isFresh(token)) {
        chat.chatList = (await invoke<any[]>("chat_list", { ownerId })) ?? [];
        hydrateSessionIdCache(chat.chatList);
        chat.handleSortChatList();
      }
    }
  }

  /**
   * 好友 / 群组 / 新朋友列表同步（关键数据）。
   * await + allSettled：异常不再被吞、同步流程会等待完成。启动前校验会话新鲜度。
   */
  async syncFriendLists(token: SessionToken): Promise<void> {
    if (!this.deps.isFresh(token)) return;
    const { friend } = this.deps.stores;
    const results = await Promise.allSettled([
      friend.loadNewFriends(),
      friend.loadGroups(),
      friend.loadContacts(),
    ]);
    results.forEach((r, i) => {
      if (r.status === "rejected") this.log.prettyWarn("friend", `好友列表同步 #${i + 1} 失败`, r.reason);
    });
  }

  // ==================== 历史消息 / 群成员 ====================

  /** 群成员缓存（后台同步，READY 后调度）。 */
  async syncGroupMembers(token: SessionToken): Promise<void> {
    if (!this.deps.isFresh(token)) return;
    const { chat, group } = this.deps.stores;
    const groupChats = (chat.chatList || [])
      .filter(c => Number(c.chatType) === MessageType.GROUP_MESSAGE.code && c.toId != null);
    if (!groupChats.length) return;

    const groupIds = Array.from(new Set(groupChats.map(c => String(c.toId))));
    const workerCount = Math.min(GROUP_MEMBER_CONCURRENCY, groupIds.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < groupIds.length) {
        // 每轮迭代前校验：切号后旧账号的群成员同步立即停手，不写新账号 group store
        if (!this.deps.isFresh(token)) return;
        const groupId = groupIds[cursor++];
        try {
          await group.syncMembersFromServer(groupId);
        } catch (err) {
          this.log.prettyWarn("group", `群成员缓存同步失败: ${groupId}`, err);
        }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, worker));
  }

  /**
   * DB 历史消息同步（关键路径）。**必须在放行实时缓冲之前调用**：此刻本地库尚未写入离线/实时消息，
   * 每条会话 getMaxSequence 反映的是「拉取前」状态（清库→0→从 0 全量恢复）。若放到实时消息落库之后，
   * getMaxSequence 会被离线补发的高序号后缀顶高，从而只拉更新、跳过更老的历史 → 丢消息。
   */
  async syncHistory(token: SessionToken): Promise<void> {
    if (!this.deps.isFresh(token)) return;
    const ownerId = this.deps.stores.user.userId;
    if (!ownerId) return;

    const chats: Chats[] = (await invoke<Chats[]>("chat_list", { ownerId: String(ownerId) })) ?? [];
    // 诊断：本轮要历史同步的会话集合——若某会话「没同步」，先看它在不在这里（不在=会话列表没拉到它；在=看下面每会话的拉取条数）
    this.log.prettyInfo("message", `历史同步：本地会话 ${chats.length} 个 → ` +
      chats.map(c => `[chat=${c.chatId} to=${c.toId} type=${c.chatType} seq=${(c as any).sequence}]`).join(" "));
    if (!chats.length) {
      this.log.prettyDebug("message", boot.skip("无本地会话，历史消息"));
      return;
    }

    const chatIterator = chats[Symbol.iterator]();
    const workerCount = Math.min(MAX_CONCURRENT_SYNC, chats.length);
    await Promise.all(Array.from({ length: workerCount }, () =>
      this.syncChatHistoryWorker(chatIterator, ownerId)
    ));

    this.log.prettySuccess("message", boot.done("消息历史同步"));
  }

  /** 单个历史同步 Worker：从共享迭代器不断取 chat 处理，直到耗尽。落库全部转交 Rust 数据核。 */
  private async syncChatHistoryWorker(
    chatIterator: IterableIterator<Chats>,
    ownerId: string,
  ): Promise<void> {
    for (const chat of chatIterator) {
      try {
        const sessionId = await resolveSessionId(chat, ownerId);
        if (!sessionId) {
          this.log.prettyWarn("message", `会话 ${chat.chatId}(to=${chat.toId}) 缺少 sessionId，跳过历史同步`);
          continue;
        }

        const isSingle = chat.chatType === MessageType.SINGLE_MESSAGE.code;
        // 起点：已**完整**同步到的 seq（从未同步过为 0 → 从头全量恢复）。
        // 不能用本地 MAX(sequence)：netcore 是收帧即落库（先落库再 emit 给前端，RealtimeBuffer 挡不住），
        // 初始化期到达的实时消息会把最大值顶高，更早的历史就被 `sequence > max` 整段跳过——丢消息的根因。
        // Rust 落库幂等，区间重叠安全。
        const start = await invoke<number>("message_synced_up_to", {
          ownerId,
          peer: String(chat.toId),
          chatType: chat.chatType,
        });
        const pulled = await this.pullHistory(chat, ownerId, sessionId, isSingle, start);

        this.log.prettyInfo("message", `会话 ${chat.chatId} 历史同步: 拉取 ${pulled} 条（起点 seq=${start}, session=${sessionId}）`);
      } catch (err) {
        this.log.prettyWarn("message", `会话 ${chat.chatId} 历史同步失败`, err);
      }
    }
  }

  /**
   * 从 startCursor 向上分页拉取历史（服务端 `sequence > minSequence ORDER BY sequence ASC`）。
   * JS 只负责带鉴权取数，映射 + 幂等落库转交 Rust 数据核。返回落库条数。
   */
  private async pullHistory(
    chat: Chats,
    ownerId: string,
    sessionId: string,
    isSingle: boolean,
    startCursor: number,
  ): Promise<number> {
    let cursor = startCursor;
    let pulled = 0;
    while (true) {
      const query = {
        messageTypeCode: chat.chatType,
        chatType: toHistoryChatType(chat.chatType),
        userId: ownerId,
        sessionId,
        minSequence: cursor,
        limit: HISTORY_PAGE_LIMIT,
      };
      const res = isSingle ? await api.GetSingleMessageList(query) : await api.GetGroupMessageList(query);
      if (!res?.length) break;

      pulled += await invoke<number>("message_persist_history", {
        ownerId,
        chatType: chat.chatType,
        peer: String(chat.toId),
        records: res,
      });

      const pageMax = res.reduce((max, m) => Math.max(max, Number((m as { sequence?: number }).sequence) || 0), cursor);
      const decision = nextHistoryCursor({ cursor, pageMax, pageSize: res.length, pageLimit: HISTORY_PAGE_LIMIT });

      // 本页已全部落库，游标才能推进——顺序不能反：先推游标后落库，崩在中间就留下永远补不回的空洞。
      // 逐页落盘（含末页，decision.nextCursor 在 done 时仍为 pageMax）：后续页失败/断网时，
      // 已证明完整的区间不必重来。
      if (decision.nextCursor > cursor) {
        cursor = decision.nextCursor;
        await invoke("message_advance_synced_up_to", {
          ownerId,
          peer: String(chat.toId),
          chatType: chat.chatType,
          syncedUpTo: cursor,
        });
      }
      if (decision.done) break;
    }
    return pulled;
  }

  // ==================== 离线补发 ====================

  /**
   * 触发服务端离线消息补发（需在 WS 注册成功后调用）。节流：窗口内多次触发合并为窗口末尾一次调用，
   * 既压住重连风暴放大，又保证「风暴停止后的最后一次重连」仍会补发。
   */
  triggerOfflineReplay(): void {
    if (this.offlineReplayTriggered) return;
    const ownerId = this.deps.stores.user.userId;
    if (!ownerId) return;

    const waitMs = OFFLINE_REPLAY_MIN_INTERVAL - (Date.now() - this.lastOfflineReplayAt);
    if (waitMs > 0) {
      if (this.offlineReplayTimer != null) return; // 已排队则不重复排
      this.offlineReplayTimer = setTimeout(() => {
        this.offlineReplayTimer = null;
        this.triggerOfflineReplay();
      }, waitMs);
      return;
    }

    this.lastOfflineReplayAt = Date.now();
    this.offlineReplayTriggered = true;
    api.ReplayOfflineMessages().catch(err => {
      this.offlineReplayTriggered = false;
      this.log.prettyWarn("message", "离线消息补发失败", err);
    });
  }

  /** 重连打开：允许本轮连接的 REGISTER_SUCCESS 再触发一次补发。 */
  resetReplayGate(): void {
    this.offlineReplayTriggered = false;
  }

  /** 拆除：清理待执行补发并复位状态（登出 / 切号）。 */
  dispose(): void {
    if (this.offlineReplayTimer != null) {
      clearTimeout(this.offlineReplayTimer);
      this.offlineReplayTimer = null;
    }
    this.offlineReplayTriggered = false;
    this.lastOfflineReplayAt = 0;
  }
}
