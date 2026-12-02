<template>
  <div
    v-if="chatStore.currentChat"
    ref="containerRef"
    :class="['message-container', { 'message-container--selection': selectionActive }]">
    <!-- 消息转发对话框 -->
    <Teleport to="body">
      <Forward :visible="forwardDialogVisible" />
    </Teleport>

    <!-- 举报对话框：气泡经 globalEventBus 发 MESSAGE_REPORT，稳定父层统一承接（避免每个气泡各挂一个弹窗） -->
    <Teleport to="body">
      <ReportDialog
        v-model="reportDialogVisible"
        :targetType="reportTarget.targetType"
        :targetId="reportTarget.targetId" />
    </Teleport>
    <!-- 上半区：消息列表（EffectsManager 填满此区域） -->
    <div ref="topRef" class="message-content">
      <!-- 群公告横幅（限制在消息内容区域内渲染） -->
      <span class="group-notice">
        <GroupNoticeBanner />
      </span>
      <MessageView
v-show="chatStore.currentChat" :chat="chatStore.currentChat" :more="messageStore.hasMore"
        :data="messageStore.messageList" :rowHeight="64" />

      <!-- EffectsManager 填满 .message-content（absolute inset:0） -->
      <EffectsManager ref="effectsRef" :zIndex="999" style="height: 100%; width: 100%" />

    </div>

    <!-- 拖拽分隔条 -->
    <div class="drag-line" title="拖动调整输入区高度，双击恢复默认" @dblclick="resetPaneSize" @mousedown.prevent="onDragStart" />

    <!-- 文件预览区域 -->
    <FilePreview
      v-if="!selectionActive && inputRef?.pendingFiles?.length"
      :files="inputRef.pendingFiles"
      @remove="inputRef?.removeFile" />

    <!-- 下半区：输入框区域 -->
    <div ref="bottomRef" :class="['message-input', { 'message-input--selection': selectionActive }]">
      <SelectionBar v-if="selectionActive" />
      <InputView v-show="chatStore.currentChat && !selectionActive" ref="inputRef" @trigger="onTrigger" />
    </div>
  </div>

  <div v-else class="empty-chat-placeholder">
    <i class="iconfont icon-liaotian empty-icon"></i>
    <div class="empty-text">选择一个会话开始聊天</div>
    <div class="empty-subtext">消息记录、输入框和群资料会在这里显示</div>
  </div>
</template>

<script lang="ts" setup>
import GroupNoticeBanner from "@/components/ChatDetail/GroupNoticeBanner.vue";
import EffectsManager from "@/components/EffectsManager/index.vue";
import FilePreview from "@/components/FilePreview/index.vue";
import Forward from '@/components/Forward/index.vue';
import SelectionBar from "@/components/Message/SelectionBar.vue";
import ReportDialog from "@/components/Report/ReportDialog.vue";
import { Events } from "@/constants";
import { globalEventBus } from "@/hooks/useEventBus";
import { useMessageSelection } from "@/hooks/useMessageSelection";
import { useChatStore } from "@/store/modules/chat";
import { useMessageStore } from "@/store/modules/message";
import type { ReportTargetType } from "@/types/risk";
import { onBeforeUnmount, ref } from "vue";
import InputView from "./InputView/index.vue";
import MessageView from "./MessageView/index.vue";

// stores
const chatStore = useChatStore();
const messageStore = useMessageStore();
const log = useLogger();
const { active: selectionActive } = useMessageSelection();

// DOM refs
const containerRef = ref<HTMLElement | null>(null);
const topRef = ref<HTMLElement | null>(null);
const bottomRef = ref<HTMLElement | null>(null);
const inputRef = ref<InstanceType<typeof InputView> | null>(null);
const effectsRef = ref();
const promiseTry = <T>(fn: () => T | Promise<T>) => Promise.resolve().then(fn);

// 处理 trigger 事件（来自 InputView）
function onTrigger() {
  if (!effectsRef.value) {
    log.warn("main", "EffectsManager 尚未就绪");
    return;
  }
  effectsRef.value?.play({
    keyword: "party",
    emojis: ["🎉"],
    count: 150,
    duration: 3000,
  });
}

/* ----- 转发逻辑 ----- */
const forwardDialogVisible = ref(false)

globalEventBus.on(Events.MESSAGE_FORWARD, (msg) => {
  forwardDialogVisible.value = true
  globalEventBus.emit(Events.MESSAGE_FORWARD_CONTENT, msg)
})

globalEventBus.on(Events.MESSAGE_FORWARD_CANCEL, () => {
  forwardDialogVisible.value = false
})

/* ----- 举报逻辑：气泡发 MESSAGE_REPORT，父层挂 ReportDialog 承接 ----- */
const reportDialogVisible = ref(false)
const reportTarget = ref<{ targetType: ReportTargetType; targetId: string }>({
  targetType: "PRIVATE_MESSAGE",
  targetId: "",
})

globalEventBus.on(Events.MESSAGE_REPORT, (payload: { targetType: ReportTargetType; targetId: string }) => {
  if (!payload?.targetId) return
  reportTarget.value = { targetType: payload.targetType, targetId: String(payload.targetId) }
  reportDialogVisible.value = true
})
/* ----- 拖拽调整上下区域高度（带 RAF 节流，保持 EffectsManager 同步） ----- */
let startY = 0;
let startTopHeight = 0;
let startBotHeight = 0;

let resizeRaf: number | null = null;

function scheduleEffectsResize() {
  if (resizeRaf !== null) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = null;
    void promiseTry(() => effectsRef.value?.updateSize?.()).catch(() => undefined);
  });
}

function onDragStart(e: MouseEvent) {
  if (!containerRef.value || !topRef.value || !bottomRef.value) return;
  startY = e.clientY;
  startTopHeight = topRef.value.offsetHeight;
  startBotHeight = bottomRef.value.offsetHeight;

  document.addEventListener("mousemove", onDragging);
  document.addEventListener("mouseup", onDragEnd);
}

function onDragging(e: MouseEvent) {
  if (!topRef.value || !bottomRef.value) return;
  const delta = e.clientY - startY;
  const newTop = startTopHeight + delta;
  const newBot = startBotHeight - delta;
  const total = newTop + newBot;

  const minTop = 220;
  const minBot = 180;

  if (newTop >= minTop && newBot >= minBot) {
    topRef.value.style.height = `${(newTop / total) * 100}%`;
    bottomRef.value.style.height = `${(newBot / total) * 100}%`;
    scheduleEffectsResize();
  }
}

function resetPaneSize() {
  if (!topRef.value || !bottomRef.value) return;
  topRef.value.style.height = "70%";
  bottomRef.value.style.height = "30%";
  scheduleEffectsResize();
}

function onDragEnd() {
  document.removeEventListener("mousemove", onDragging);
  document.removeEventListener("mouseup", onDragEnd);
  if (resizeRaf !== null) {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = null;
  }
  void promiseTry(() => effectsRef.value?.updateSize?.()).catch(() => undefined);
}

onBeforeUnmount(() => {
  document.removeEventListener("mousemove", onDragging);
  document.removeEventListener("mouseup", onDragEnd);
  if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
});
</script>

<style lang="scss" scoped>
.message-container {
  display: flex;
  flex-direction: column;
  height: 100%; // 父容器要有高度
  min-height: 0;
  background: var(--content-bg-color);
  overflow: hidden;
  user-select: none;

  .message-content {
    position: relative;
    /* 初始占比：可在父级或 JS 中动态设置 */
    height: 70%;
    min-height: 220px;
    /* 内部 MessageView 的 message-records__list 自带滚动，外层不再滚动，避免露出 macOS 默认粗滚动条 */
    overflow: hidden;

    .group-notice {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      z-index: 1;
    }
  }

  .drag-line {
    height: 1px;
    background-color: var(--content-drag-line-color);
    cursor: ns-resize;
    user-select: none;
    z-index: 10;
  }

  .message-input {
    height: 30%;
    min-height: 180px;
    /* 内部 InputView 自带滚动，外层不再滚动 */
    overflow: hidden;

    :deep(input),
    :deep(textarea),
    :deep([contenteditable="true"]) {
      user-select: text;
    }

    &--selection {
      height: 112px;
      min-height: 112px;
    }
  }

  &--selection {
    .message-content {
      height: calc(100% - 113px);
      min-height: 0;
    }

    .message-input {
      height: 112px;
      min-height: 112px;
    }
  }
}

.empty-chat-placeholder {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--content-message-font-color);
  background: var(--content-bg-color);
  font-size: 16px;
  opacity: 0.68;

  .empty-icon {
    font-size: 48px;
    margin-bottom: 12px;
  }

  .empty-text {
    font-size: 17px;
    font-weight: 600;
  }

  .empty-subtext {
    margin-top: 8px;
    font-size: 13px;
    opacity: 0.75;
  }
}
</style>
