<template>
  <div aria-label="消息记录" class="message-records" role="region">
    <DynamicScroller
v-if="validMessages.length > 0" ref="scrollerRef" :items="validMessages" :minItemSize="64"
      :buffer="200" class="message-records__list" keyField="messageId" @scroll="handleScroll">
      <template #default="{ item, index, active }">
        <DynamicScrollerItem :active="active" :index="index" :item="item" :sizeDependencies="[item.messageBody]">
          <Message
:id="`message-${item.messageId}`" :message="item"
            :loadingMore="scrollState.isLoadingMore"
            :more="isFirstItem(index) && active && hasMoreMessages" :time="shouldDisplayTime(index)"
            @handleMoreMessage="loadMoreMessages" />
        </DynamicScrollerItem>
      </template>
    </DynamicScroller>

    <!-- 空消息列表 -->
    <div v-else class="message-records__empty">
      <div class="message-records__empty-inner">
        <i class="iconfont icon-liaotian"></i>
        <span>暂无消息</span>
      </div>
    </div>

    <button v-if="newMessageTipVisible" class="message-records__new-tip" type="button" @click="jumpToLatest">
      新消息
    </button>

    <el-drawer
v-model="chatStore.isShowDetail" :destroyOnClose="true" :title="chatStore.getCurrentName" size="32%"
      style="position: absolute" @close="chatStore.handleChatDetail">
      <component
:is="detailComponent" @handleClearGroupMessage="handleClearMessage"
        @handleClearFriendMessage="handleClearMessage" @handleQuitGroup="handleDelete"
        @handleDeleteContact="handleDelete" />
    </el-drawer>
  </div>
</template>

<script lang="ts" setup>
import GroupDetail from "@/components/ChatDetail/group.vue";
import SingleDetail from "@/components/ChatDetail/single.vue";
import { MessageType } from "@/constants";
import type Chats from "@/database/entity/Chats";
import { useChatStore } from "@/store/modules/chat";
import { useFriendsStore } from "@/store/modules/friends";
import { useMessageStore } from "@/store/modules/message";
import { ElMessage } from "element-plus";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { DynamicScroller, DynamicScrollerItem } from "vue-virtual-scroller";

// ========================= 类型定义 =========================
interface MessageItem {
  messageId?: string;
  messageTime: number;
  isOwner?: boolean;
  [key: string]: unknown;
}

type ValidMessageItem = MessageItem & { messageId: string };
type MessageSnapshot = { firstId: string | null; lastId: string | null; length: number };

interface ScrollerInstance {
  $el: HTMLElement;
  update?: () => void;
  scrollToItem?: (index: number) => void;
  scrollToBottom?: (options?: { behavior: ScrollBehavior }) => void;
}

const props = defineProps<{
  data: MessageItem[];
  /** 是否还有更早历史可上翻（游标分页布尔） */
  more: boolean;
  chat: Chats;
}>();

const TIME_GAP_THRESHOLD = 5 * 60 * 1000; // 5分钟
const SCROLL_BOTTOM_THRESHOLD = 10;

const chatStore = useChatStore();
const messageStore = useMessageStore();
const friendStore = useFriendsStore();
const { t } = useI18n();

// 定位高亮
const LOCATE_HIGHLIGHT_CLASS = "search-locate-highlight";
const LOCATE_HIGHLIGHT_MS = 1600;
const LOCATE_MAX_PAGES = 60;

const scrollerRef = ref<ScrollerInstance | null>(null);
const loadMoreRequestId = ref(0);
const autoScrollState = ref({
  rafId: null as number | null,
  behavior: "smooth" as ScrollBehavior,
});

// 滚动状态
const scrollState = ref({
  previousHeight: 0,
  previousTop: 0,
  isLoadingMore: false,
  isAtBottom: true,
});
const newMessageTipVisible = ref(false);

/**
 * 每会话滚动位置记忆：chatId → scrollTop。
 * 「在底部」不记（删除条目）→ 下次进入回到底部；「滚动过(离底)」记下 → 切走再回时复位。
 * 注：切会话会重载首页(最新一页)，故仅能精确复位首页内的滚动；上翻加载过更早历史后为就近复位(clamp)。
 */
const scrollMemory = new Map<string, number>();

// 过滤有效消息（确保每条消息都有有效的 messageId）
const validMessages = computed<ValidMessageItem[]>(() => {
  if (!Array.isArray(props.data)) return [];

  const seen = new Set<string>();
  const result: ValidMessageItem[] = [];
  props.data.forEach((item) => {
    // 确保有有效的 messageId
    if (!item?.messageId) return;

    const id = String(item.messageId);

    // 去重
    if (seen.has(id)) return;
    seen.add(id);
    result.push({ ...item, messageId: id });
  });
  return result;
});

// 是否是群聊
const isGroupMessage = computed(
  () => chatStore.getCurrentType === MessageType.GROUP_MESSAGE.code
);

// 详情组件
const detailComponent = computed(() =>
  isGroupMessage.value ? GroupDetail : SingleDetail
);

// 是否有更多消息
const hasMoreMessages = computed(() => props.more);
const currentChatId = computed(() => String(props.chat?.chatId ?? ""));
const messageSignature = computed(() => {
  const messages = validMessages.value;
  const firstId = messages[0]?.messageId ?? "";
  const lastId = messages[messages.length - 1]?.messageId ?? "";
  return `${messages.length}:${firstId}:${lastId}`;
});

// 获取滚动元素
const getScrollerEl = (): HTMLElement | null => scrollerRef.value?.$el ?? null;

// 更新滚动元素
const updateScroller = () => {
  scrollerRef.value?.update?.();
};

// 滚动到元素底部
const scrollToEnd = (el: HTMLElement, behavior: ScrollBehavior = "smooth") => {
  const scroller = scrollerRef.value;
  if (scroller?.scrollToBottom) {
    scroller.scrollToBottom({ behavior });
  } else {
    el.scrollTo({ top: el.scrollHeight, behavior });
  }
};

// 是否是第一条消息
const isFirstItem = (index: number): boolean => index === 0;

// 是否显示时间
const shouldDisplayTime = (index: number): boolean => {
  if (index === 0) return true;
  const messages = validMessages.value;
  const curr = messages[index];
  const prev = messages[index - 1];
  if (!curr || !prev) return false;
  return curr.messageTime - prev.messageTime >= TIME_GAP_THRESHOLD;
};

const createSnapshot = (messages: ValidMessageItem[]): MessageSnapshot => ({
  firstId: messages[0]?.messageId ?? null,
  lastId: messages[messages.length - 1]?.messageId ?? null,
  length: messages.length,
});

const messageSnapshot = ref<MessageSnapshot>(createSnapshot(validMessages.value));

const isHeadPrepended = (prev: MessageSnapshot, next: MessageSnapshot) =>
  next.length > prev.length && prev.lastId !== null && next.lastId === prev.lastId && next.firstId !== prev.firstId;

const isTailAppended = (prev: MessageSnapshot, next: MessageSnapshot) =>
  next.length > prev.length && prev.firstId !== null && next.firstId === prev.firstId && next.lastId !== prev.lastId;

const resetScrollState = () => {
  scrollState.value = {
    previousHeight: 0,
    previousTop: 0,
    isLoadingMore: false,
    isAtBottom: true,
  };
  newMessageTipVisible.value = false;
};

// 加载更多消息
const loadMoreMessages = async () => {
  if (scrollState.value.isLoadingMore || !hasMoreMessages.value) return;

  const requestId = ++loadMoreRequestId.value;
  const expectedChatId = currentChatId.value;
  const el = getScrollerEl();
  if (!el) return;

  scrollState.value = {
    ...scrollState.value,
    previousHeight: el.scrollHeight,
    previousTop: el.scrollTop,
    isLoadingMore: true,
  };

  try {
    const loaded = await messageStore.handleMoreMessage();
    if (requestId !== loadMoreRequestId.value || currentChatId.value !== expectedChatId) {
      return;
    }
    if (!loaded) {
      scrollState.value.isLoadingMore = false;
    }
  } catch {
    if (requestId !== loadMoreRequestId.value) return;
    scrollState.value.isLoadingMore = false;
  }
};

// 删除会话对象
const handleDelete = async () => {
  if (chatStore.currentChat) {
    await friendStore.handleDeleteContact(chatStore.currentChat);
  }
};

// 清空会话消息
const handleClearMessage = async () => {
  if (chatStore.currentChat) {
    scrollMemory.delete(currentChatId.value); // 清空后无内容，丢弃陈旧滚动记忆 → 下次进入落底部
    await messageStore.handleClearMessage(chatStore.currentChat);
  }
};

// 滚动到元素底部
const scrollToBottom = async (behavior: ScrollBehavior = "smooth") => {
  await nextTick();

  return new Promise<void>((resolve) => {
    requestAnimationFrame(async () => {
      const el = getScrollerEl();
      if (!el) return resolve();

      try {
        updateScroller();
        const lastIndex = Math.max(0, validMessages.value.length - 1);
        scrollerRef.value?.scrollToItem?.(lastIndex);
        await nextTick();
        scrollToEnd(el, behavior);
      } catch {
        // 兜底 DOM 操作
        el.scrollTop = el.scrollHeight;
      } finally {
        scrollState.value.isAtBottom = true;
        resolve();
      }
    });
  });
};

const scheduleAutoScrollToBottom = (behavior: ScrollBehavior = "smooth") => {
  const state = autoScrollState.value;
  if (behavior === "auto") {
    state.behavior = "auto";
  } else if (state.behavior !== "auto") {
    state.behavior = "smooth";
  }

  if (state.rafId !== null) return;

  state.rafId = requestAnimationFrame(() => {
    const currentBehavior = autoScrollState.value.behavior;
    autoScrollState.value.behavior = "smooth";
    autoScrollState.value.rafId = null;
    void scrollToBottom(currentBehavior);
  });
};

/**
 * 进入会话时的滚动落点：该会话有记忆的滚动位置(即曾滚动离底)则复位，否则落到底部。
 * 满足「首次进入 / 在底部 → 底部」「滚动过后切走再回 → 原位置」。
 */
const restoreOrScrollBottom = (behavior: ScrollBehavior = "auto") => {
  const id = currentChatId.value;
  const saved = id ? scrollMemory.get(id) : undefined;
  if (saved == null) {
    scheduleAutoScrollToBottom(behavior);
    return;
  }
  void nextTick().then(() => {
    requestAnimationFrame(() => {
      const el = getScrollerEl();
      if (!el) return;
      updateScroller();
      el.scrollTop = Math.min(saved, Math.max(0, el.scrollHeight - el.offsetHeight));
      scrollState.value.isAtBottom = false;
    });
  });
};

// 处理滚动事件：同步记录「是否在底部」+「当前会话滚动位置」。
// 同步（非防抖）确保切会话前最后的位置已写入记忆，不依赖防抖是否已 flush。
const handleScroll = () => {
  const el = getScrollerEl();
  if (!el) return;

  const { scrollTop, scrollHeight, offsetHeight } = el;
  const isAtBottom =
    Math.ceil(scrollTop + offsetHeight) >= scrollHeight - SCROLL_BOTTOM_THRESHOLD;

  scrollState.value.isAtBottom = isAtBottom;
  if (isAtBottom) newMessageTipVisible.value = false;

  const id = currentChatId.value;
  if (id) {
    if (isAtBottom) scrollMemory.delete(id);
    else scrollMemory.set(id, scrollTop);
  }
};

// 加载更多消息完成
const handleLoadMoreComplete = (el: HTMLElement) => {
  const { previousHeight, previousTop } = scrollState.value;
  const delta = el.scrollHeight - previousHeight;
  el.scrollTop = previousTop + delta;
  scrollState.value.isLoadingMore = false;
};

// 处理新消息
const handleNewMessages = async (newLen: number, oldLen: number) => {
  const deltaCount = newLen - oldLen;
  if (deltaCount <= 0) return;

  const messages = validMessages.value;
  const lastMessage = messages[messages.length - 1];
  const isOwnMessage = lastMessage?.isOwner;

  // 自己发送的消息或已在底部时，自动滚动
  if (isOwnMessage || scrollState.value.isAtBottom) {
    scheduleAutoScrollToBottom("smooth");
  } else {
    newMessageTipVisible.value = true;
  }
};

const jumpToLatest = () => {
  newMessageTipVisible.value = false;
  scheduleAutoScrollToBottom("smooth");
};

// ========================= 跳转并高亮定位命中消息 =========================
const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
const findMessageIndex = (id: string) => validMessages.value.findIndex((m) => m.messageId === id);

/**
 * 定位并高亮某条消息（供搜索等场景跳转后调用）。
 * 因列表为虚拟滚动，离屏消息不在 DOM 中：需先把目标加载进内存列表、取其索引，
 * 用 scrollToItem 滚动渲染，再对渲染出的元素做高亮闪烁。
 */
const locateMessage = async (messageId: string) => {
  const id = String(messageId ?? "").trim();
  if (!id) return;

  // 1) 等待切换会话后的首屏消息就绪（父组件异步加载）
  for (let i = 0; i < 20 && validMessages.value.length === 0; i++) {
    await wait(80);
  }

  // 2) 命中消息可能是较旧历史，逐页向上加载直到出现或没有更多（有上限，防极旧消息无限加载）
  let idx = findMessageIndex(id);
  let guard = 0;
  while (idx < 0 && guard++ < LOCATE_MAX_PAGES) {
    const loaded = await messageStore.handleMoreMessage();
    await nextTick();
    idx = findMessageIndex(id);
    if (!loaded) break;
  }

  if (idx < 0) {
    ElMessage.info(t("components.search.locateFailed"));
    return;
  }

  // 3) 虚拟滚动定位到目标索引，渲染完成后对该消息做一次高亮闪烁
  await nextTick();
  scrollerRef.value?.scrollToItem?.(idx);
  await nextTick();
  requestAnimationFrame(() => {
    const el = document.getElementById(`message-${id}`);
    if (!el) return;
    el.classList.remove(LOCATE_HIGHLIGHT_CLASS);
    void el.offsetWidth; // 强制重排以便重复定位同一条也能重放动画
    el.classList.add(LOCATE_HIGHLIGHT_CLASS);
    window.setTimeout(() => el.classList.remove(LOCATE_HIGHLIGHT_CLASS), LOCATE_HIGHLIGHT_MS);
  });
};

// 监听定位信号：消费即置空，避免重复/陈旧触发；immediate 覆盖“信号先于本视图挂载”的场景
watch(
  () => messageStore.locateTarget,
  (target) => {
    if (!target) return;
    messageStore.locateTarget = null;
    void locateMessage(target.messageId);
  },
  { immediate: true }
);

onMounted(() => {
  messageSnapshot.value = createSnapshot(validMessages.value);
  restoreOrScrollBottom("auto");
});

watch(
  () => currentChatId.value,
  async (newChatId, oldChatId) => {
    if (!newChatId || newChatId === oldChatId) return;
    loadMoreRequestId.value++;
    resetScrollState();
    messageSnapshot.value = createSnapshot(validMessages.value);
    if (props.chat?.unread) {
      await chatStore.handleUpdateReadStatus(props.chat);
    }
    restoreOrScrollBottom("auto");
  }
);

// 监听有效消息列表变化
watch(
  () => messageSignature.value,
  async () => {
    await nextTick();
    const el = getScrollerEl();
    if (!el) return;

    updateScroller();

    const prevSnapshot = messageSnapshot.value;
    const nextSnapshot = createSnapshot(validMessages.value);
    const headPrepended = isHeadPrepended(prevSnapshot, nextSnapshot);
    const tailAppended = isTailAppended(prevSnapshot, nextSnapshot);
    const initialFilled = prevSnapshot.length === 0 && nextSnapshot.length > 0;

    if (scrollState.value.isLoadingMore && headPrepended) {
      handleLoadMoreComplete(el);
    } else if (scrollState.value.isLoadingMore && !headPrepended) {
      scrollState.value.isLoadingMore = false;
    }

    if (initialFilled) {
      restoreOrScrollBottom("auto");
    } else if (tailAppended) {
      await handleNewMessages(nextSnapshot.length, prevSnapshot.length);
    }

    messageSnapshot.value = nextSnapshot;
  }
);

onBeforeUnmount(() => {
  const rafId = autoScrollState.value.rafId;
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    autoScrollState.value.rafId = null;
  }
});
</script>

<style lang="scss" scoped>
/* 滚动条 mixin（BEM兼容） */
@mixin scroll-bar($width: 6px) {
  &::-webkit-scrollbar-track {
    border-radius: 10px;
    background-color: transparent;
  }

  &::-webkit-scrollbar {
    width: $width;
    height: 10px;
    background-color: transparent;
    transition: opacity 0.3s ease;
  }

  &::-webkit-scrollbar-thumb {
    border-radius: 10px;
    background-color: transparent;
  }

  &:hover::-webkit-scrollbar-thumb {
    background-color: rgba(0, 0, 0, 0.25)
  }

}

.message-records {
  height: 100%;
  width: 100%;
  position: relative;
  background: var(--content-bg-color);

  &__list {
    height: 100%;
    overflow-y: auto;
    padding: 8px 0 12px;
    box-sizing: border-box;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: none;
    overflow-anchor: none;
    @include scroll-bar();
  }

  &__empty {
    height: 100%;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--content-message-font-color);
    opacity: 0.62;

    &-inner {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      font-size: 14px;

      .iconfont {
        font-size: 34px;
      }
    }
  }

  &__new-tip {
    position: absolute;
    right: 18px;
    bottom: 18px;
    z-index: 6;
    height: 32px;
    padding: 0 14px;
    color: #fff;
    background: var(--content-active-color, #409eff);
    border: none;
    border-radius: 16px;
    box-shadow: 0 6px 18px rgba(64, 158, 255, 0.22);
    cursor: pointer;
    font-size: 13px;
    line-height: 32px;
  }
}
</style>

<!-- 全局（非 scoped）：搜索跳转后对命中消息的定位高亮闪烁 -->
<style lang="scss">
.search-locate-highlight {
  animation: search-locate-flash 1.6s ease-out;
}

@keyframes search-locate-flash {

  0%,
  30% {
    background-color: rgba(64, 158, 255, 0.16);
  }

  100% {
    background-color: transparent;
  }
}
</style>
