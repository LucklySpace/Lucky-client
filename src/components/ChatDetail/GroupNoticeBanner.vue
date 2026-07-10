<template>
  <div v-if="showBanner" class="group-notice-banner" role="button" @click="openDialog">
    <span class="notice-icon">
      <i class="iconfont icon-gonggao" aria-hidden="true"></i>
    </span>
    <span class="prefix">{{ t('business.group.notice.prefix') }}</span>
    <span class="text" :title="oneLineText">{{ oneLineText }}</span>
    <span class="action">{{ t("business.group.notice.view") }}</span>
  </div>

  <el-dialog
    v-model="dialogVisible"
    :title="t('business.group.notice.title')"
    width="480px"
    align-center
    append-to-body
    :close-on-click-modal="false"
    class="group-notice-view-dialog"
    @close="markRead"
  >
    <div class="notice-view">
      <pre v-if="fullText" class="notice-text">{{ fullText }}</pre>
      <div v-else class="notice-empty">{{ t("business.group.notice.empty") }}</div>
    </div>
    <template #footer>
      <el-button type="primary" @click="closeAndRead">{{ t("business.group.notice.confirm") }}</el-button>
    </template>
  </el-dialog>
</template>

<script lang="ts" setup>
import { Events, MessageType } from "@/constants";
import { globalEventBus } from "@/hooks/useEventBus";
import { useChatStore } from "@/store/modules/chat";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";

type NoticePayload = {
  chatId?: string | number;
  groupId?: string | number;
  content?: string;
};

const chatStore = useChatStore() as any;
const { t } = useI18n();

const dialogVisible = ref(false);
const currentText = ref("");
// 读状态本地响应式标记：用于立即隐藏横幅（localStorage 非响应式）
const readFlag = ref(false);

const isGroupChat = computed(() => {
  const cc = chatStore.currentChat;
  return !!cc && cc.chatType === MessageType.GROUP_MESSAGE.code;
});

const chatId = computed(() => chatStore.currentChat?.chatId || chatStore.currentChat?.id);
const groupId = computed(() => chatStore.currentChat?.toId);

const fullText = computed(() => {
  const fromChat = (chatStore.currentChat?.notification || "").toString();
  return (currentText.value || fromChat || "").trim();
});

const oneLineText = computed(() => {
  const base = fullText.value || "";
  if (!base) return "";
  const line = base.split(/\r?\n/)[0] || base;
  const max = 25;
  return line.length > max ? line.slice(0, max) + "…" : line;
});

function hash(str: string): string {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 131 + str.charCodeAt(i)) >>> 0;
  }
  return h.toString(16);
}

function readKey(): string {
  const id = chatId.value ?? "unknown";
  const txt = fullText.value ?? "";
  return `groupNoticeRead:${id}:${hash(txt)}`;
}

const showBanner = computed(() => {
  if (!isGroupChat.value) return false;
  if (!fullText.value) return false;
  if (readFlag.value) return false; // 立即隐藏（点击确认后）
  const key = readKey();
  return !localStorage.getItem(key);
});

function markRead() {
  if (!fullText.value) return;
  const key = readKey();
  localStorage.setItem(key, "1");
  readFlag.value = true; // 立刻隐藏横幅与弹窗
}

function openDialog() {
  if (!fullText.value) return;
  dialogVisible.value = true;
}

function closeAndRead() {
  markRead();
  dialogVisible.value = false;
}

function handleChatChanged() {
  currentText.value = "";
  readFlag.value = false; // 切换会话后重置（是否显示由 localStorage 决定）
}

function handleNoticeChanged(payload?: NoticePayload) {
  if (!payload) return;
  const currentChatId = chatId.value;
  const currentGroupId = groupId.value;
  const targetChatId = payload.chatId;
  const targetGroupId = payload.groupId;
  if (!currentChatId && !currentGroupId) return;
  if (targetChatId && currentChatId && String(targetChatId) !== String(currentChatId)) return;
  if (!targetChatId && targetGroupId && currentGroupId && String(targetGroupId) !== String(currentGroupId)) return;
  if (!Object.prototype.hasOwnProperty.call(payload, "content")) return;

  currentText.value = String(payload.content ?? "").trim();
  readFlag.value = !currentText.value; // 清空公告时立即隐藏；新公告到来允许展示
}

onMounted(() => {
  globalEventBus.on(Events.CHAT_CHANGED as any, handleChatChanged as any);
  globalEventBus.on(Events.GROUP_NOTICE_CHANGED as any, handleNoticeChanged as any);
});

onBeforeUnmount(() => {
  globalEventBus.off(Events.CHAT_CHANGED as any, handleChatChanged as any);
  globalEventBus.off(Events.GROUP_NOTICE_CHANGED as any, handleNoticeChanged as any);
});
</script>

<style scoped>
.group-notice-banner {
  --notice-gap: 10px;

  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 12px;
  width: calc(100% - var(--notice-gap) * 2);
  margin: 6px var(--notice-gap) 8px;
  box-sizing: border-box;
  overflow: hidden;
  border-radius: 8px;
  font-size: 13px;
  background: #fff8eb;
  color: #3d3d3d;
  border: 1px solid #f3ddba;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.group-notice-banner:hover {
  background: #fff4dd;
  border-color: #efcf98;
}

.group-notice-banner .notice-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  color: #d88b12;
  background: #ffe8bd;
  flex: 0 0 auto;
}

.group-notice-banner .prefix {
  color: #a5670b;
  font-weight: 500;
  flex: 0 0 auto;
}

.group-notice-banner .text {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.group-notice-banner .action {
  flex: 0 0 auto;
  color: #a5670b;
  font-size: 12px;
}

:deep(.group-notice-view-dialog .el-dialog__body) {
  padding: 16px 24px 6px !important;
}

.notice-view {
  border: 1px solid var(--ui-border-light, #eceff3);
  border-radius: 8px;
  background: var(--ui-bg-muted, #fafbfc);
  padding: 14px 16px;
}

.notice-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.7;
  min-height: 60px;
  max-height: 52vh;
  overflow: auto;
  color: var(--ui-text-primary, #30343b);
  font: inherit;
  font-size: 14px;
}

.notice-empty {
  min-height: 60px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ui-text-placeholder, #c4cad3);
  font-size: 14px;
}
</style>
