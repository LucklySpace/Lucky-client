<template>
  <div class="chat">
    <div ref="listRef" class="chat__list" role="log" aria-live="polite" @scroll="onScroll">
      <template v-if="messages.length">
        <template v-for="(msg, idx) in messages" :key="idx">
          <!-- 系统消息：居中细体，不占用气泡视觉 -->
          <div v-if="msg.system" class="chat__system">{{ msg.body }}</div>

          <div v-else :class="['row', { 'row--mine': isMine(msg) }]">
            <Avatar v-if="!isMine(msg)" :avatar="avatarOf(msg.userId)" :name="nameOf(msg.userId)" :width="32"
              :borderRadius="8" class="row__avatar" />

            <div class="row__body">
              <div class="row__meta">
                <span class="row__name">{{ isMine(msg) ? "我" : nameOf(msg.userId) }}</span>
                <span class="row__time">{{ formatTime(msg.time) }}</span>
              </div>
              <div class="row__bubble">{{ msg.body }}</div>
            </div>
          </div>
        </template>
      </template>

      <div v-else class="chat__empty">
        <el-icon class="chat__empty-icon">
          <ChatDotRound />
        </el-icon>
        <p>会议中的消息只在本次通话内可见</p>
      </div>
    </div>

    <div class="chat__input">
      <textarea ref="textareaRef" v-model="draft" class="chat__textarea" rows="2" placeholder="发送消息…"
        aria-label="输入消息（Enter 发送，Shift + Enter 换行）" @keydown="onKeydown"></textarea>
      <button class="chat__send" type="button" :disabled="!canSend" aria-label="发送" @click="doSend">
        <el-icon>
          <Promotion />
        </el-icon>
      </button>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed, nextTick, ref, watch } from "vue";
import type { Participant } from "@/types/env";
import type { MeetingMessage } from "@/views/call/services/useMeeting";
import Avatar from "@/components/Avatar/index.vue";

const props = defineProps<{
  messages: MeetingMessage[];
  participants: Map<string, Participant>;
  userId: string;
  newMessage?: string;
}>();

const emits = defineEmits<{
  (e: "sendMessage"): void;
  (e: "update:newMessage", v: string): void;
}>();

const listRef = ref<HTMLElement | null>(null);
const textareaRef = ref<HTMLTextAreaElement | null>(null);

const draft = computed({
  get: () => props.newMessage ?? "",
  set: v => emits("update:newMessage", v)
});

const canSend = computed(() => draft.value.trim().length > 0);

/** 用户往上翻历史时不要把他拽回底部 */
let stickToBottom = true;

function onScroll() {
  const el = listRef.value;
  if (!el) return;
  stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
}

function scrollToBottom(force = false) {
  const el = listRef.value;
  if (!el || (!stickToBottom && !force)) return;
  el.scrollTop = el.scrollHeight;
}

watch(
  () => props.messages.length,
  () => nextTick(() => scrollToBottom())
);

function doSend() {
  if (!canSend.value) return;
  emits("sendMessage");
  stickToBottom = true;
  nextTick(() => scrollToBottom(true));
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  doSend();
}

function participantOf(userId?: string) {
  return userId ? props.participants.get(userId) : undefined;
}

function nameOf(userId?: string) {
  return participantOf(userId)?.name ?? `用户-${userId ?? "?"}`;
}

function avatarOf(userId?: string) {
  return participantOf(userId)?.avatar ?? "";
}

function isMine(msg: MeetingMessage) {
  return msg.userId === props.userId;
}

function formatTime(time: number) {
  return new Date(time).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}
</script>

<style lang="scss" scoped>
.chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.chat__list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;

  &::-webkit-scrollbar {
    width: 6px;
  }

  &::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.14);
    border-radius: 3px;
  }
}

.chat__system {
  align-self: center;
  max-width: 90%;
  padding: 3px 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.05);
  color: #7c828a;
  font-size: 12px;
  text-align: center;
}

.row {
  display: flex;
  gap: 8px;
  align-items: flex-start;

  &--mine {
    flex-direction: row-reverse;

    .row__meta {
      flex-direction: row-reverse;
    }

    .row__bubble {
      background: #3b82f6;
      color: #fff;
      border-top-right-radius: 4px;
      border-top-left-radius: 12px;
    }
  }
}

.row__avatar {
  flex: 0 0 auto;
}

.row__body {
  min-width: 0;
  max-width: 80%;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.row__meta {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 11px;
  color: #7c828a;
}

.row__name {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row__time {
  font-variant-numeric: tabular-nums;
}

.row__bubble {
  padding: 8px 12px;
  border-radius: 12px;
  border-top-left-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  color: #e8eaed;
  font-size: 14px;
  line-height: 1.5;
  word-break: break-word;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.chat__empty {
  margin: auto;
  text-align: center;
  color: #7c828a;

  p {
    margin: 8px 0 0;
    font-size: 13px;
  }
}

.chat__empty-icon {
  font-size: 30px;
  opacity: 0.5;
}

.chat__input {
  flex: 0 0 auto;
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.chat__textarea {
  flex: 1 1 auto;
  min-height: 40px;
  max-height: 120px;
  padding: 9px 12px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.05);
  color: #e8eaed;
  font-family: inherit;
  font-size: 14px;
  line-height: 1.4;
  resize: none;
  outline: none;
  transition: border-color 140ms ease;

  &::placeholder {
    color: #7c828a;
  }

  &:focus {
    border-color: rgba(138, 180, 248, 0.6);
  }
}

.chat__send {
  flex: 0 0 auto;
  width: 40px;
  height: 40px;
  border: none;
  border-radius: 10px;
  background: #3b82f6;
  color: #fff;
  font-size: 17px;
  cursor: pointer;
  transition: background 140ms ease, opacity 140ms ease;

  &:hover:not(:disabled) {
    background: #4b8df8;
  }

  &:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
}
</style>
