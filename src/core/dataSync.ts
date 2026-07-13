// 数据同步协调器：从 MainManager 抽出的会话/好友群组/历史/离线补发同步逻辑。
// 让 core.ts 回归「编排」本职，同步细节内聚于此。全程绑定会话世代（isFresh），切号后迟到结果一律丢弃。

import api from "@/api/index";
import { MessageType } from "@/constants";
import type { MapperContext } from "@/database";
import type Chats from "@/database/entity/Chats";
import {
  groupEntitiesFromHistory,
  type MessagePersistContext,
  messageBodyTextForFts,
  singleEntitiesFromHistory,
  toChatEntities,
} from "@/database/sync/toEntity";
import { logger } from "@/hooks/useLogger";
import type { useChatStore } from "@/store/modules/chat";
import type { useFriendsStore } from "@/store/modules/friends";
import type { useGroupStore } from "@/store/modules/group";
import type { useUserStore } from "@/store/modules/user";
import type { MessageRecordVo } from "@/types/apiVo";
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
  mappers: MapperContext;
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

  /** 会话列表增量同步（服务端 → 本地库 → chat store）。 */
  async syncChatSessions(token: SessionToken): Promise<void> {
    if (!this.deps.isFresh(token)) return;
    const { chatsMapper } = this.deps.mappers;
    const { chat, user } = this.deps.stores;

    try {
      const lastChat = await chatsMapper.findLastChat();
      const sequence = lastChat?.[0]?.sequence ?? 0;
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

        await chatsMapper.batchInsertOrUpdate(rows);
        chatsMapper.batchInsertOrUpdateFTS(rows);
        hydrateSessionIdCache(rows);
      }
      this.log.prettySuccess("chat", boot.done("会话列表同步"));
    } catch (err) {
      this.log.prettyWarn("chat", boot.fail("会话列表同步"), err);
    } finally {
      // 写 chat store 前再校验一次：切号后旧账号的会话列表不得覆盖新账号内存态
      if (this.deps.isFresh(token)) {
        chat.chatList = (await chatsMapper.selectList()) ?? [];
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
    const { singleMessageMapper, groupMessageMapper, chatsMapper } = this.deps.mappers;
    const ownerId = this.deps.stores.user.userId;
    if (!ownerId) return;

    const chats: Chats[] = (await chatsMapper.selectList()) ?? [];
    if (!chats.length) {
      this.log.prettyDebug("message", boot.skip("无本地会话，历史消息"));
      return;
    }

    const chatIterator = chats[Symbol.iterator]();
    const workerCount = Math.min(MAX_CONCURRENT_SYNC, chats.length);
    await Promise.all(Array.from({ length: workerCount }, () =>
      this.syncChatHistoryWorker(chatIterator, ownerId, singleMessageMapper, groupMessageMapper)
    ));

    this.log.prettySuccess("message", boot.done("消息历史同步"));
  }

  /** 单个历史同步 Worker：从共享迭代器不断取 chat 处理，直到耗尽。 */
  private async syncChatHistoryWorker(
    chatIterator: IterableIterator<Chats>,
    ownerId: string,
    singleMessageMapper: any,
    groupMessageMapper: any,
  ): Promise<void> {
    for (const chat of chatIterator) {
      try {
        const sessionId = await resolveSessionId(chat, ownerId);
        if (!sessionId) {
          this.log.prettyWarn("message", `会话 ${chat.chatId}(to=${chat.toId}) 缺少 sessionId，跳过历史同步`);
          continue;
        }

        const isSingle = chat.chatType === MessageType.SINGLE_MESSAGE.code;
        const mapper = isSingle ? singleMessageMapper : groupMessageMapper;
        const persistCtx = { ownerId, messageTypeCode: chat.chatType, toId: chat.toId, groupId: chat.toId };

        // 起点：本地无消息（空表 getMaxSequence 返回 0）→ 从 0 全量恢复；有消息 → 从本地最大 seq 增量追平。
        // batchInsertOrUpdate 幂等，重叠安全。
        const start = await mapper.getMaxSequence(String(ownerId), String(chat.toId));
        const pulled = await this.pullHistory(mapper, chat, ownerId, sessionId, isSingle, persistCtx, start);

        // 观测：拉到多少条 + 起点 seq + 实际 sessionId（定位「拉到 0 条」是起点问题还是 sessionId 指错会话）
        this.log.prettyInfo("message", `会话 ${chat.chatId} 历史同步: 拉取 ${pulled} 条（起点 seq=${start}, session=${sessionId}）`);
      } catch (err) {
        this.log.prettyWarn("message", `会话 ${chat.chatId} 历史同步失败`, err);
      }
    }
  }

  /**
   * 从 startCursor 向上分页拉取历史（服务端 `sequence > minSequence ORDER BY sequence ASC`），
   * 幂等 upsert 落库，直到历史末尾。返回实际落库条数。
   */
  private async pullHistory(
    mapper: any,
    chat: Chats,
    ownerId: string,
    sessionId: string,
    isSingle: boolean,
    persistCtx: MessagePersistContext,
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

      const rows = isSingle
        ? singleEntitiesFromHistory(res as MessageRecordVo[], persistCtx)
        : groupEntitiesFromHistory(res as MessageRecordVo[], persistCtx);
      await mapper.batchInsertOrUpdate(rows);
      pulled += rows.length;

      const ftsRows = rows
        .map(row => {
          const text = messageBodyTextForFts(row.messageBody as string);
          return text ? { ...row, messageBody: text } : null;
        })
        .filter((r): r is NonNullable<typeof r> => r != null);
      if (ftsRows.length) await mapper.batchInsertOrUpdateFTS(ftsRows, undefined, 200);

      const pageMax = res.reduce((max, m) => Math.max(max, Number((m as { sequence?: number }).sequence) || 0), cursor);
      const decision = nextHistoryCursor({ cursor, pageMax, pageSize: res.length, pageLimit: HISTORY_PAGE_LIMIT });
      if (decision.done) break;
      cursor = decision.nextCursor;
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
