<template>
  <div class="search-container no-select">
    <div class="search-bar">
      <div ref="triggerRef" class="search-input-wrapper">
        <el-input
v-model="searchStr" :placeholder="$t('components.search.placeholder')"
          class="custom-search-input" clearable @clear="handleClear" @input="handleInput"
          @keydown.enter="onEnterKey" @keydown.down="onArrowKey($event, 1)" @keydown.up="onArrowKey($event, -1)"
          @keydown.esc="onEscKey">
          <template #prefix>
            <el-icon class="search-icon">
              <Search />
            </el-icon>
          </template>
        </el-input>
      </div>
      <div class="action-btn-wrapper">
        <el-button class="add-btn" @click="openInvite">
          <el-icon>
            <Plus />
          </el-icon>
        </el-button>
      </div>
    </div>

    <el-popover
v-model:visible="popoverVisible" :teleported="true" :virtualRef="triggerRef" placement="bottom-start"
      popperClass="modern-search-popover" trigger="click" :trigger-keys="[]" virtualTriggering :width="340">
      <div class="search-results-panel no-select" role="dialog">
        <!-- 分类页签 -->
        <div class="search-tabs">
          <div
v-for="tab in tabs" :key="tab.value" :class="['tab-item', { active: activeTab === tab.value }]"
            @click="activeTab = tab.value">
            {{ tab.label }}
          </div>
        </div>

        <!-- 结果列表 -->
        <div ref="resultsScrollRef" class="results-viewport" tabindex="0">
          <!-- 搜索更多好友入口 -->
          <div
v-if="activeTab === 'all' || activeTab === 'friends'" class="search-more-entry"
            @click="openFriendSearchDialog">
            <div class="entry-icon">
              <el-icon>
                <Search />
              </el-icon>
            </div>
            <div class="entry-text">
              <div class="title">{{ t("components.search.moreFriends.title") }}</div>
              <div class="subtitle">{{ t("components.search.moreFriends.subtitle") }}</div>
            </div>
          </div>

          <!-- 联系人结果 -->
          <div v-if="(activeTab === 'all' || activeTab === 'friends') && friends.length" class="result-section">
            <div class="section-title">{{ t("components.search.sections.contacts") }}</div>
            <div
v-for="(f, idx) in friends" :key="`friend-${f.userId}`"
              :class="['result-item', { focused: isFocused(flatIndex('friend', idx)) }]"
              @click="selectResult('friend', f)" @mousemove="setHover(flatIndex('friend', idx))">
              <Avatar :avatar="f.avatar || ''" :name="resolveFriendName(f)" :width="40" :borderRadius="6" />
              <div class="item-info">
                <div class="item-row">
                  <span class="name" v-html="highlight(resolveFriendName(f))"></span>
                  <span v-if="f.location" class="tag" v-html="highlight(f.location)"></span>
                </div>
                <div class="item-sub">{{ f.selfSignature || "" }}</div>
              </div>
            </div>
          </div>

          <!-- 群组结果 -->
          <div v-if="(activeTab === 'all' || activeTab === 'groups') && groups.length" class="result-section">
            <div class="section-title">{{ t("components.search.sections.groups") }}</div>
            <div
v-for="(g, idx) in groups" :key="`group-${g.groupId}`"
              :class="['result-item', { focused: isFocused(flatIndex('group', idx)) }]"
              @click="selectResult('group', g)" @mousemove="setHover(flatIndex('group', idx))">
              <Avatar :avatar="g.avatar || ''" :name="g.groupName" :width="40" :borderRadius="6" :backgroundColor="'#ffb36b'" />
              <div class="item-info">
                <div class="item-row">
                  <span class="name" v-html="highlight(g.groupName)"></span>
                  <span v-if="g.memberCount" class="tag">{{ g.memberCount }}人</span>
                </div>
                <div class="item-sub">{{ g.introduction || "" }}</div>
              </div>
            </div>
          </div>

          <!-- 消息结果 -->
          <div v-if="(activeTab === 'all' || activeTab === 'messages') && messages.length" class="result-section">
            <div class="section-title">{{ t("components.search.sections.messages") }}</div>
            <div
v-for="(m, idx) in messages" :key="`msg-${m.chatId}`"
              :class="['result-item', { focused: isFocused(flatIndex('message', idx)) }]"
              @click="selectResult('message', m)" @mousemove="setHover(flatIndex('message', idx))">
              <Avatar
:avatar="m.avatar || ''" :name="m.name" :width="40" :borderRadius="6"
                :backgroundColor="m.chatType === MessageType.GROUP_MESSAGE.code ? '#ffb36b' : undefined" />
              <div class="item-info">
                <div class="item-row">
                  <span class="name">{{ m.name || "未知" }}</span>
                  <span class="time">{{ useFriendlyTime(m.messageTime as number) }}</span>
                </div>
                <div class="item-sub">
                  <span class="preview" v-html="highlight(m.message)"></span>
                  <span class="count">{{ t("components.search.count", { count: m.count }) }}</span>
                </div>
              </div>
            </div>
          </div>

          <!-- 加载中 -->
          <div v-if="searching" class="search-status">
            <el-icon class="is-loading">
              <Loading />
            </el-icon>
            <span>{{ t("components.search.searching") }}</span>
          </div>

          <!-- 空状态（消息页签无结果） -->
          <div v-else-if="showEmpty" class="empty-state">
            <el-empty :image-size="60" :description="t('components.search.noResult')" />
          </div>
        </div>
      </div>
    </el-popover>

    <!-- 弹窗部分 -->
    <el-dialog
v-model="inviteDialogVisible" :title="$t('components.search.inviteMembers')" width="600px"
      destroyOnClose class="modern-dialog invite-select-dialog">
      <SelectContact @handleAddGroupMember="handleAddGroupMember" @handleClose="inviteDialogVisible = false" />
    </el-dialog>

    <el-dialog
      v-model="friendSearchDialogVisible"
      :title="$t('business.friend.search.title')"
      width="520px"
      destroyOnClose
      class="modern-dialog friend-search-dialog"
    >
      <div class="friend-search-body">
        <div class="friend-search-box">
          <el-input
            v-model="searchFriendStr"
            :placeholder="$t('components.search.moreFriends.subtitle')"
            clearable
            class="friend-search-input"
            @keydown.enter.prevent="handleFriendSearch"
            @clear="handleFriendSearchClear"
          >
            <template #prefix>
              <el-icon>
                <Search />
              </el-icon>
            </template>
          </el-input>
          <el-button
            type="primary"
            class="friend-search-button"
            :loading="friendSearching"
            :disabled="!searchFriendStr.trim()"
            @click="handleFriendSearch"
          >
            {{ t("business.friend.search.button") }}
          </el-button>
        </div>

        <div class="search-results-list">
          <div v-if="friendSearching" class="friend-search-state">
            <el-icon class="is-loading">
              <Loading />
            </el-icon>
            <span>{{ t("components.search.searching") }}</span>
          </div>
          <div v-else-if="!friendSearchTouched" class="friend-search-state friend-search-state--idle">
            <el-icon>
              <Search />
            </el-icon>
            <span>{{ t("components.search.moreFriends.subtitle") }}</span>
          </div>
          <template v-else>
            <div v-for="friend in searchedFriends" :key="friend.userId" class="friend-item">
              <Avatar :avatar="friend.avatar || ''" :name="friend.name" :width="44" :borderRadius="8" />
              <div class="info">
                <div class="name-row">
                  <span class="name">{{ resolveFriendName(friend) }}</span>
                  <span v-if="friend.flag == 1" class="friend-badge">{{ t("business.friend.addFriend.added") }}</span>
                </div>
                <div class="id">ID: {{ friend.friendId || friend.userId }}</div>
                <div v-if="friend.selfSignature" class="signature">{{ friend.selfSignature }}</div>
              </div>
              <div class="action">
                <el-button v-if="friend.flag == 1" disabled size="small">
                  {{ t("business.friend.addFriend.added") }}
                </el-button>
                <el-button v-else type="primary" size="small" @click="handleAddFriend(friend)">
                  {{ t("business.friend.addFriend.button") }}
                </el-button>
              </div>
            </div>
          </template>
          <div v-if="!friendSearching && friendSearchTouched && !searchedFriends.length" class="no-data">
            {{ t("business.friend.search.noResult") }}
          </div>
        </div>
      </div>
    </el-dialog>

    <el-dialog
      v-model="addFriendDialogVisible"
      :title="$t('business.friend.addFriend.title')"
      width="440px"
      class="modern-dialog add-friend-dialog"
    >
      <div v-if="currentAddingFriend" class="add-friend-target">
        <Avatar
          :avatar="currentAddingFriend.avatar || ''"
          :name="currentAddingFriend.name"
          :width="46"
          :borderRadius="8"
        />
        <div class="add-friend-target__info">
          <div class="add-friend-target__name">{{ currentAddingFriend.name || currentAddingFriend.friendId }}</div>
          <div class="add-friend-target__id">ID: {{ currentAddingFriend.friendId || currentAddingFriend.userId }}</div>
        </div>
      </div>
      <el-form labelPosition="top" class="add-friend-form">
        <el-form-item :label="$t('business.friend.addFriend.verifyLabel')">
          <el-input
            v-model="verifyMsg"
            type="textarea"
            :rows="3"
            maxlength="100"
            showWordLimit
            resize="none"
          />
        </el-form-item>
        <el-form-item :label="$t('business.profile.fields.remark')">
          <el-input v-model="remark" maxlength="20" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addFriendDialogVisible = false">{{ t("common.actions.cancel") }}</el-button>
        <el-button type="primary" @click="confirmAddFriend">{{ t("common.actions.confirm") }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script lang="ts" setup>
import api from "@/api/index";
import Avatar from "@/components/Avatar/index.vue";
import { MessageType } from "@/constants";
import { resolveFriendName } from "@/utils/displayName";
import { useTimeFormat } from "@/hooks/useTimeFormat";
import { useChatStore } from "@/store/modules/chat";
import { useFriendsStore } from "@/store/modules/friends";
import { useGroupStore } from "@/store/modules/group";
import { useMessageStore } from "@/store/modules/message";
import { useSearchStore } from "@/store/modules/search";
import { useUserStore } from "@/store/modules/user";
import { useLogger } from "@/hooks/useLogger";
import { escapeHtml } from "@/utils/Strings";
import { ElMessage } from "element-plus";
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import SelectContact from "../SelectContact/index.vue";

/* -------------------- 类型定义 -------------------- */
interface Chat {
  chatId: string;
  chatType: number;
  name: string;
  avatar?: string;
  message?: string;
  messageTime?: number;
  count?: number;
}

interface Friend {
  userId: string;
  friendId: string;
  /** 该好友的用户昵称 */
  name: string;
  /** 我给他设的备注（私有） */
  remark?: string;
  avatar?: string;
  location?: string;
  flag?: number;
  selfSignature?: string;
}

interface Group {
  groupId: string;
  groupName: string;
  avatar?: string;
  introduction?: string;
  memberCount?: number;
}

/* -------------------- 依赖与状态 -------------------- */
const { t } = useI18n();
const logger = useLogger();
const userStore = useUserStore();
const chatStore = useChatStore();
const groupStore = useGroupStore();
const messageStore = useMessageStore();
const searchStore = useSearchStore();
const friendStore = useFriendsStore();
const { useFriendlyTime } = useTimeFormat();

const currentGroupId = computed(() => {
  const chat = chatStore.currentChat;
  return chat?.chatType === MessageType.GROUP_MESSAGE.code && chat.toId ? String(chat.toId) : "";
});
const currentSinglePeerId = computed(() => {
  const chat = chatStore.currentChat;
  return chat?.chatType === MessageType.SINGLE_MESSAGE.code && chat.toId ? String(chat.toId) : "";
});

const searchStr = ref("");
const activeTab = ref<"all" | "friends" | "groups" | "messages">("all");
const tabs = computed(() => [
  { label: t("components.search.tabs.all"), value: "all" as const },
  { label: t("components.search.tabs.contacts"), value: "friends" as const },
  { label: t("components.search.tabs.groups"), value: "groups" as const },
  { label: t("components.search.tabs.messages"), value: "messages" as const }
]);

const inviteDialogVisible = ref(false);
const friendSearchDialogVisible = ref(false);
const addFriendDialogVisible = ref(false);

const searchFriendStr = ref("");
const searchedFriends = ref<Friend[]>([]);
const currentAddingFriend = ref<Friend | null>(null);
const verifyMsg = ref("");
const remark = ref("");
const friendSearching = ref(false);
const friendSearchTouched = ref(false);

const friends = ref<Friend[]>([]);
const groups = ref<Group[]>([]);
const messages = ref<Chat[]>([]);

const triggerRef = ref<HTMLElement>();
const popoverVisible = ref(false);
const resultsScrollRef = ref<HTMLElement | null>(null);
const focusedIndex = ref<number>(-1);
const searching = ref(false);
// 已成功应用结果的关键词（用于回车时判断结果是否新鲜）
const appliedQuery = ref("");
// 递增的搜索批次号：仅应用最新一次请求的结果，规避异步竞态导致的旧结果覆盖
let searchRunId = 0;

const DEBOUNCE_MS = 300;

/* -------------------- 计算属性 -------------------- */
const flatList = computed(() => {
  const arr: { type: string; index: number; item: any }[] = [];
  if (activeTab.value === "all" || activeTab.value === "friends") {
    friends.value.forEach((it, i) => arr.push({ type: "friend", index: i, item: it }));
  }
  if (activeTab.value === "all" || activeTab.value === "groups") {
    groups.value.forEach((it, i) => arr.push({ type: "group", index: i, item: it }));
  }
  if (activeTab.value === "all" || activeTab.value === "messages") {
    messages.value.forEach((it, i) => arr.push({ type: "message", index: i, item: it }));
  }
  return arr;
});

// 空状态：群组/消息页签下有关键词、检索完成且无结果时展示
// （全部/联系人页签始终有“搜索更多好友”入口，无需空态）
const showEmpty = computed(() => {
  if (!searchStr.value.trim() || searching.value) return false;
  if (activeTab.value === "messages") return !messages.value.length;
  if (activeTab.value === "groups") return !groups.value.length;
  return false;
});

/* -------------------- 搜索逻辑 -------------------- */
async function performSearch(query: string) {
  const trimmed = (query ?? "").trim();
  const runId = ++searchRunId;

  if (!trimmed) {
    friends.value = [];
    groups.value = [];
    messages.value = [];
    focusedIndex.value = -1;
    appliedQuery.value = "";
    searching.value = false;
    return;
  }

  searching.value = true;
  try {
    const [friendRes, groupRes, messageRes] = await Promise.all([
      searchStore.searchFriends(trimmed),
      searchStore.searchGroups(trimmed),
      searchStore.searchMessages(trimmed)
    ]);

    // 仅当仍是最新一次搜索时才落地结果，避免慢请求覆盖新请求
    if (runId !== searchRunId) return;

    friends.value = (friendRes as any) ?? [];
    groups.value = (groupRes as any) ?? [];
    messages.value = (messageRes as any) ?? [];
    appliedQuery.value = trimmed;
    focusedIndex.value = flatList.value.length > 0 ? 0 : -1;

    await nextTick();
    scrollFocusedIntoView();
  } catch (err) {
    if (runId === searchRunId) logger.error("search", "搜索失败", err);
  } finally {
    if (runId === searchRunId) searching.value = false;
  }
}

const debouncedPerformSearch = useDebounceWithCancel(() => performSearch(searchStr.value), DEBOUNCE_MS);

function handleInput() {
  focusedIndex.value = -1;
  debouncedPerformSearch();
}

/** 是否处于输入法组词过程中（组词时的回车/空格/方向键用于选字，不应触发搜索交互） */
function isComposing(e: KeyboardEvent) {
  return e.isComposing || e.keyCode === 229;
}

function onEnterKey(e: Event) {
  const ev = e as KeyboardEvent;
  if (isComposing(ev)) return; // 组词确认，交给输入法
  ev.preventDefault();
  void handleEnter();
}

function onArrowKey(e: Event, delta: number) {
  const ev = e as KeyboardEvent;
  if (isComposing(ev)) return; // 组词中方向键用于切换候选词
  ev.preventDefault();
  moveFocus(delta);
}

function onEscKey(e: Event) {
  if (isComposing(e as KeyboardEvent)) return; // 组词中 Esc 用于取消组词
  closePopover();
}

async function handleEnter() {
  // 结果已就绪且有选中项：直接选中当前项（尊重方向键导航的结果，避免重复检索）
  if (appliedQuery.value === searchStr.value.trim() && focusedIndex.value >= 0) {
    selectFocused();
    return;
  }
  // 防抖尚未触发（用户输入后立即回车）：立即检索后选中首项
  debouncedPerformSearch.cancel?.();
  await performSearch(searchStr.value);
  selectFocused();
}

/** 键盘上下键在扁平结果列表内移动焦点（循环） */
function moveFocus(delta: number) {
  const len = flatList.value.length;
  if (!len) return;
  const cur = focusedIndex.value;
  focusedIndex.value = cur < 0 ? (delta > 0 ? 0 : len - 1) : (cur + delta + len) % len;
  scrollFocusedIntoView();
}

function selectFocused() {
  const sel = flatList.value[focusedIndex.value];
  if (sel) selectResult(sel.type, sel.item);
}

function closePopover() {
  popoverVisible.value = false;
}

function handleClear() {
  debouncedPerformSearch.cancel?.();
  searchRunId++; // 作废在途请求，避免清空后旧结果回填
  searchStr.value = "";
  friends.value = [];
  groups.value = [];
  messages.value = [];
  focusedIndex.value = -1;
  appliedQuery.value = "";
  searching.value = false;
}

async function selectResult(type: string, item: any) {
  closePopover();
  try {
    if (type === "friend") {
      const peerId = String(item.friendId ?? item.userId ?? "").trim();
      if (!peerId) return;
      await chatStore.handleChangeCurrentChatByTarget({ friendId: peerId }, MessageType.SINGLE_MESSAGE.code);
    } else if (type === "group") {
      const groupId = String(item.groupId ?? "").trim();
      if (!groupId) return;
      await chatStore.handleChangeCurrentChatByTarget({ groupId }, MessageType.GROUP_MESSAGE.code);
    } else if (type === "message") {
      const targetId = String(item.toId ?? "").trim();
      if (!targetId) return;
      const isGroup = item.chatType === MessageType.GROUP_MESSAGE.code;
      await chatStore.handleChangeCurrentChatByTarget(
        isGroup ? { groupId: targetId } : { friendId: targetId },
        item.chatType
      );
      // 跳转后由消息列表视图（持有虚拟滚动实例）负责按需加载并高亮定位命中消息
      const targetMsgId = String(item.messageId ?? "").trim();
      if (targetMsgId) messageStore.handleRequestLocate(targetMsgId);
    }
  } catch (err) {
    logger.error("search", "跳转会话失败", err);
  }
}

/* -------------------- 好友搜索与添加 -------------------- */
function openFriendSearchDialog() {
  searchFriendStr.value = searchStr.value;
  searchedFriends.value = [];
  friendSearchTouched.value = false;
  friendSearching.value = false;
  closePopover();
  friendSearchDialogVisible.value = true;
}

async function handleFriendSearch() {
  const query = searchFriendStr.value.trim();
  if (!query) return;
  friendSearchTouched.value = true;
  friendSearching.value = true;
  try {
    const res = await friendStore.handleSearchFriendInfo?.(query);
    searchedFriends.value = (res as any) || [];
  } catch (err) {
    searchedFriends.value = [];
    ElMessage.error(t("business.friend.search.noResult"));
  } finally {
    friendSearching.value = false;
  }
}

function handleFriendSearchClear() {
  searchedFriends.value = [];
  friendSearchTouched.value = false;
}

function handleAddFriend(friend: Friend) {
  currentAddingFriend.value = friend;
  verifyMsg.value = `我是 ${userStore.name}`;
  remark.value = friend.name;
  addFriendDialogVisible.value = true;
}

async function confirmAddFriend() {
  if (!currentAddingFriend.value) return;
  try {
    await friendStore.handleAddContact(currentAddingFriend.value, verifyMsg.value.trim(), remark.value.trim());
    ElMessage.success(t("business.friend.addFriend.sentRequest", { name: currentAddingFriend.value.name }));
    addFriendDialogVisible.value = false;
  } catch (err) {
    logger.error("search", "添加好友失败", err);
  }
}

function openInvite() {
  if (!currentGroupId.value && !currentSinglePeerId.value) {
    ElMessage.warning(t("business.group.messages.selectGroupFirst"));
    return;
  }
  inviteDialogVisible.value = true;
}

function normalizeSelectedIds(ids: Array<string | number>, extraIds: Array<string | number> = []) {
  const owner = String(userStore.userId ?? "");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...extraIds, ...ids]) {
    const id = String(raw ?? "").trim();
    if (!id || id === owner || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function resolveCreatedGroupId(result: unknown): string {
  if (result == null) return "";
  if (typeof result === "string" || typeof result === "number") return String(result);
  if (typeof result !== "object") return "";
  const data = result as Record<string, unknown>;
  return String(data.value ?? data.groupId ?? data.id ?? "");
}

async function handleAddGroupMember(arr: any[]) {
  if (arr?.length) {
    const groupId = currentGroupId.value;
    if (groupId) {
      await groupStore.inviteMembers({
        groupId,
        memberIds: arr.map((id: string | number) => String(id)),
      });
      inviteDialogVisible.value = false;
      return;
    }

    const peerId = currentSinglePeerId.value;
    if (peerId) {
      const memberIds = normalizeSelectedIds(arr, [peerId]);
      if (!memberIds.length) return;
      const result = await api.CreateGroup({
        userId: userStore.userId,
        memberIds,
      });
      const createdGroupId = resolveCreatedGroupId(result);
      if (!createdGroupId) return;
      await chatStore.handleChangeCurrentChatByTarget(
        { groupId: createdGroupId },
        MessageType.GROUP_MESSAGE.code
      );
      inviteDialogVisible.value = false;
      ElMessage.success(t("business.group.messages.inviteSent"));
    }
  }
}

/* -------------------- 工具函数 -------------------- */
function useDebounceWithCancel<T extends (...args: any[]) => any>(fn: T, wait = 300) {
  let tid: number | undefined;
  const wrapped = (...args: Parameters<T>) => {
    if (tid) clearTimeout(tid);
    tid = window.setTimeout(() => fn(...args), wait);
  };
  (wrapped as any).cancel = () => {
    if (tid) {
      clearTimeout(tid);
      tid = undefined;
    }
  };
  return wrapped as T & { cancel: () => void };
}

/** 转义正则元字符，避免用户输入（如 () [] \ 等）破坏高亮匹配 */
function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function highlight(text?: string) {
  const safe = escapeHtml(text ?? "");
  const q = searchStr.value.trim();
  if (!q) return safe;
  try {
    // 先按 HTML 转义再按正则转义，确保与已转义的文本一致匹配
    const re = new RegExp(`(${escapeRegExp(escapeHtml(q))})`, "ig");
    return safe.replace(re, "<mark class=\"highlight-text\">$1</mark>");
  } catch {
    return safe;
  }
}

function scrollFocusedIntoView() {
  nextTick(() => {
    const container = resultsScrollRef.value;
    if (!container || focusedIndex.value < 0) return;
    const items = container.querySelectorAll(".result-item");
    const el = items[focusedIndex.value] as HTMLElement;
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });
}

function flatIndex(type: string, localIndex: number) {
  // 非“全部”页签下各区段独立展示，扁平索引即局部索引
  if (activeTab.value !== "all") return localIndex;
  // “全部”页签按 好友 → 群组 → 消息 顺序拼接，需累加前序区段长度
  if (type === "friend") return localIndex;
  let offset = friends.value.length;
  if (type === "group") return offset + localIndex;
  offset += groups.value.length;
  return offset + localIndex;
}

function setHover(globalIndex: number) {
  focusedIndex.value = globalIndex;
}

function isFocused(globalIndex: number) {
  return globalIndex >= 0 && focusedIndex.value === globalIndex;
}

watch(searchStr, v => {
  if (!v?.trim()) handleClear();
});

// 弹窗关闭时清空搜索态（替代原 el-popover @hide 回调，受控模式下由此统一处理）
watch(popoverVisible, v => {
  if (!v) handleClear();
});

// 切换页签时结果集（flatList）变化，重置焦点并滚动到首项，避免焦点越界
watch(activeTab, () => {
  focusedIndex.value = flatList.value.length ? 0 : -1;
  scrollFocusedIntoView();
});
</script>

<style lang="scss" scoped>
.search-container {
  padding: 12px 8px;

  .search-bar {
    display: flex;
    align-items: center;
    gap: 5px;

    .search-input-wrapper {
      flex: 1;

      .custom-search-input {
        :deep(.el-input__wrapper) {
          background-color: #f2f3f5;
          box-shadow: none;
          border-radius: 6px;
          padding: 0 5px;
          transition: all 0.2s;

          &.is-focus {
            background-color: #fff;
            box-shadow: 0 0 0 1px #409eff inset;
          }
        }

        .search-icon {
          color: #8a919f;
          font-size: 16px;
        }
      }
    }

    .add-btn {
      width: 32px;
      height: 32px;
      padding: 0;
      border-radius: 6px;
      background-color: #f2f3f5;
      border: none;
      color: #4e5969;

      &:hover {
        background-color: #e5e6eb;
        color: #1d2129;
      }

      .el-icon {
        font-size: 18px;
      }
    }
  }
}

.search-results-panel {
  display: flex;
  flex-direction: column;
  max-height: 500px;

  .search-tabs {
    display: flex;
    padding: 8px 12px;
    gap: 8px;
    border-bottom: 1px solid #f2f3f5;

    .tab-item {
      padding: 4px 12px;
      font-size: 13px;
      color: #8a919f;
      border-radius: 8px;
      cursor: pointer;
      transition: all 0.2s;

      &:hover {
        background-color: #f2f3f5;
        color: #4e5969;
      }

      &.active {
        background-color: #e8f3ff;
        color: #1e80ff;
        font-weight: 500;
      }
    }
  }

  .results-viewport {
    flex: 1;
    overflow-y: auto;
    padding: 8px 0;

    &::-webkit-scrollbar {
      width: 4px;
    }

    &::-webkit-scrollbar-thumb {
      background: #e5e6eb;
      border-radius: 4px;
    }

    .search-more-entry {
      display: flex;
      align-items: center;
      padding: 10px 16px;
      gap: 12px;
      cursor: pointer;
      border-radius: 6px;
      transition: background 0.2s;
      background-color: #f2f3f5;

      &:hover {
        background-color: #e3e6eb;
      }

      .entry-icon {
        width: 40px;
        height: 40px;
        background-color: #e8f3ff;
        color: #1e80ff;
        border-radius: 6px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 20px;
      }

      .entry-text {
        .title {
          font-size: 14px;
          color: #1d2129;
        }

        .subtitle {
          font-size: 12px;
          color: #86909c;
        }
      }
    }

    .result-section {
      .section-title {
        padding: 8px 16px 4px;
        font-size: 12px;
        color: #86909c;
      }

      .result-item {
        display: flex;
        padding: 10px 16px;
        gap: 12px;
        cursor: pointer;
        transition: background 0.2s;

        &:hover,
        &.focused {
          background-color: #f7f8fa;
        }

        .item-info {
          flex: 1;
          min-width: 0;
          display: flex;
          flex-direction: column;
          justify-content: center;

          .item-row {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 2px;

            .name {
              font-size: 14px;
              color: #1d2129;
              font-weight: 500;
              overflow: hidden;
              text-overflow: ellipsis;
              white-space: nowrap;
            }

            .time,
            .tag {
              font-size: 12px;
              color: #86909c;
              flex-shrink: 0;
            }
          }

          .item-sub {
            display: flex;
            justify-content: space-between;
            font-size: 12px;
            color: #86909c;

            .preview {
              overflow: hidden;
              text-overflow: ellipsis;
              white-space: nowrap;
            }

            .count {
              flex-shrink: 0;
              color: #1e80ff;
            }
          }
        }
      }
    }
  }
}

.friend-search-body {
  padding: 4px 4px 2px;

  .friend-search-box {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 88px;
    gap: 10px;
    align-items: center;
    padding: 4px 0 18px;
    border-bottom: 1px solid #edf0f3;
  }

  .friend-search-input {
    :deep(.el-input__wrapper) {
      height: 38px;
      background: #f6f7f9;
      border-radius: 7px;
      box-shadow: none;
      padding: 0 12px;

      &.is-focus {
        background: #fff;
        box-shadow: 0 0 0 1px var(--content-active-color, #409eff) inset;
      }
    }

    :deep(.el-input__prefix) {
      color: #8a929c;
    }
  }

  .friend-search-button {
    height: 38px;
    border-radius: 7px;
    font-weight: 500;
  }

  .search-results-list {
    min-height: 220px;
    max-height: 360px;
    overflow-y: auto;
    padding: 8px 0 0;

    &::-webkit-scrollbar {
      width: 4px;
    }

    &::-webkit-scrollbar-thumb {
      background: #d9dee5;
      border-radius: 999px;
    }

    .friend-search-state {
      min-height: 210px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      color: #8a929c;
      font-size: 13px;

      .el-icon {
        font-size: 24px;
        color: #a0a7b0;
      }

      &--idle {
        color: #7d8792;
      }
    }

    .friend-item {
      display: flex;
      align-items: center;
      min-height: 72px;
      padding: 12px 4px;
      gap: 12px;
      border-bottom: 1px solid #edf0f3;

      &:last-child {
        border-bottom: none;
      }

      &:hover {
        background: #f7f9fb;
      }

      .info {
        flex: 1;
        min-width: 0;

        .name-row {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
        }

        .name {
          min-width: 0;
          font-size: 14px;
          color: #1f2933;
          font-weight: 500;
          line-height: 21px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .friend-badge {
          flex-shrink: 0;
          height: 20px;
          padding: 0 7px;
          color: #7d8792;
          font-size: 12px;
          line-height: 20px;
          background: #f4f6f8;
          border: 1px solid #e8ebef;
          border-radius: 999px;
        }

        .id {
          margin-top: 2px;
          font-size: 12px;
          color: #8a929c;
          line-height: 18px;
        }

        .signature {
          margin-top: 2px;
          color: #7d8792;
          font-size: 12px;
          line-height: 18px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      }

      .action {
        flex-shrink: 0;

        .el-button {
          min-width: 68px;
          height: 30px;
          border-radius: 6px;
          font-weight: 400;
        }
      }
    }

    .no-data {
      padding: 30px 0;
      text-align: center;
      color: #86909c;
      font-size: 14px;
    }
  }
}

.add-friend-target {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 2px 0 18px;
  margin-bottom: 18px;
  border-bottom: 1px solid #edf0f3;

  &__info {
    min-width: 0;
  }

  &__name {
    color: #1f2933;
    font-size: 15px;
    font-weight: 500;
    line-height: 22px;
  }

  &__id {
    margin-top: 2px;
    color: #8a929c;
    font-size: 12px;
    line-height: 18px;
  }
}

.add-friend-form {
  :deep(.el-form-item__label) {
    color: #58616d;
    font-weight: 500;
  }

  :deep(.el-textarea__inner),
  :deep(.el-input__wrapper) {
    border-radius: 7px;
    box-shadow: 0 0 0 1px #d9dee5 inset;
  }

  :deep(.el-textarea__inner:focus),
  :deep(.el-input__wrapper.is-focus) {
    box-shadow: 0 0 0 1px var(--content-active-color, #409eff) inset;
  }
}

:deep(.modern-search-popover) {
  padding: 0 !important;
  border-radius: 8px;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.1);
  border: none;
}

:deep(.modern-dialog) {
  .el-dialog__body {
    padding-top: 20px !important;
  }
}

:deep(.invite-select-dialog .el-dialog__body) {
  padding: 18px 28px 20px !important;
}

:deep(.highlight-text) {
  background-color: transparent;
  color: #1e80ff;
  font-weight: bold;
}
</style>
