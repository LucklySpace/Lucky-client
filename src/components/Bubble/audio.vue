<template>
  <div
    :id="`message-${message.messageId}`"
    v-context-menu="menuConfig"
    v-memo="[message.messageId, message.isOwner, audioSrc, isPlaying, displayDuration, isAudioRead, replyInfo?.messageId]"
    :class="['message-bubble', 'audio-message-bubble', 'bubble', message.type, { owner: message.isOwner }]"
  >
    <div class="audio-wrapper" :style="bubbleStyle" @click="togglePlay">
      <div class="audio-voice-icon" :class="{ playing: isPlaying }" aria-hidden="true">
        <span></span>
        <span></span>
        <span></span>
      </div>
      <div class="audio-duration">{{ durationText }}</div>
      <button class="audio-toggle" type="button" :aria-label="isPlaying ? 'pause audio' : 'play audio'">
        <span v-if="isPlaying" class="pause-bars">
          <span></span>
          <span></span>
        </span>
        <span v-else class="audio-toggle-dot"></span>
      </button>
      <span v-if="showUnreadDot" class="audio-unread-dot"></span>
      <audio
        ref="audioRef"
        :src="audioSrc"
        preload="metadata"
        @loadedmetadata="handleLoadedMetadata"
        @ended="handleEnded"
      ></audio>
    </div>
    <ReplyQuote v-if="replyInfo" :replyMessage="replyInfo" :senderName="replySenderName" />
  </div>
</template>

<script lang="ts" setup>
import { Events, MessageContentType } from "@/constants";
import { globalEventBus } from "@/hooks/useEventBus";
import { useFile } from "@/hooks/useFile";
import { useLogger } from "@/hooks/useLogger";
import { canRecallMessage } from "@/hooks/useMessageActions";
import { useMessageContextMenu } from "@/hooks/useMessageContextMenu";
import { useMessageReport } from "@/hooks/useMessageReport";
import type { ReplyMessageInfo } from "@/models";
import { useChatStore } from "@/store/modules/chat";
import { useMessageStore } from "@/store/modules/message";
import { mediaCache } from "@/utils/mediaCache";
import { storage } from "@/utils/Storage";
import { ElMessageBox } from "element-plus";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import ReplyQuote from "./ReplyQuote.vue";

type MessageBody = {
  path?: string;
  name?: string;
  duration?: number;
  size?: number;
  isRead?: boolean;
  replyMessage?: ReplyMessageInfo;
};

type MessageItem = {
  messageId: string;
  messageBody?: MessageBody | string;
  messageTime?: number;
  fromId?: string;
  messageType?: number;
  isOwner?: boolean;
  name?: string;
  type?: string;
};

const props = defineProps<{
  message: MessageItem;
}>();

const { t } = useI18n();
const chatStore = useChatStore();
const messageStore = useMessageStore();
const { downloadFile } = useFile();
const logger = useLogger();

const audioRef = ref<HTMLAudioElement | null>(null);
const isPlaying = ref(false);
const displayDuration = ref(0);
const audioUrl = ref("");
const syncPlayEvent = "lucky-audio-bubble-play";

const parseBody = (raw: MessageItem["messageBody"]): MessageBody => {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === "object" && parsed ? parsed as MessageBody : {};
    } catch {
      return {};
    }
  }
  return raw;
};

const messageBody = computed(() => parseBody(props.message.messageBody));
const audioSrc = computed(() => audioUrl.value);
const replyInfo = computed(() => messageBody.value.replyMessage);
const replySenderName = computed(() => {
  const replyFromId = replyInfo.value?.fromId;
  if (!replyFromId) return "";

  const currentUserId = storage.get("userId");
  if (String(replyFromId) === String(currentUserId)) return t("components.message.me");

  const membersMap = chatStore.currentChatGroupMemberMap;
  const member = membersMap?.[String(replyFromId)];
  return member?.name || replyFromId;
});

const normalizeDuration = (value?: number) => {
  if (!value || Number.isNaN(value)) return 0;
  if (value > 1000) return Math.round(value / 1000);
  return Math.round(value);
};

const boundedDuration = computed(() => Math.min(60, Math.max(1, displayDuration.value || 1)));
const isAudioRead = computed(() => messageBody.value.isRead === true);
const showUnreadDot = computed(() => !props.message.isOwner && !isAudioRead.value);

const durationText = computed(() => {
  return `${Math.round(boundedDuration.value)}"`;
});

const bubbleStyle = computed(() => {
  const width = 112 + Math.sqrt(boundedDuration.value / 60) * 116;
  return { width: `${Math.round(width)}px` };
});

const promiseTry = <T>(fn: () => T | Promise<T>) => Promise.resolve().then(fn);

const fetchAudioInfo = async () => {
  const remote = messageBody.value.path || "";
  audioUrl.value = remote; // 先即时用远端地址
  if (!remote) {
    logger.warn("bubble", "音频消息缺少文件地址", props.message.messageId);
    return;
  }
  const local = await mediaCache.resolveSrc(remote, "audio");
  if (messageBody.value.path === remote && local) audioUrl.value = local;
};

const handleLoadedMetadata = () => {
  if (!audioRef.value) return;
  const duration = audioRef.value.duration;
  if (Number.isFinite(duration) && duration > 0) {
    displayDuration.value = Math.round(duration);
  }
};

const handleEnded = () => {
  isPlaying.value = false;
};

const pauseAudio = () => {
  if (!audioRef.value) return;
  audioRef.value.pause();
  isPlaying.value = false;
};

const markAudioRead = () => {
  if (props.message.isOwner || isAudioRead.value || !props.message.messageId || props.message.messageType == null) return;
  messageStore.handleUpdateMessage(
    { messageId: props.message.messageId, messageType: props.message.messageType },
    { messageBody: { ...messageBody.value, isRead: true } }
  );
};

const togglePlay = async () => {
  if (!audioRef.value || !audioSrc.value) return;
  if (isPlaying.value) {
    pauseAudio();
    return;
  }
  window.dispatchEvent(new CustomEvent(syncPlayEvent, { detail: { messageId: props.message.messageId } }));
  try {
    await audioRef.value.play();
    isPlaying.value = true;
    markAudioRead();
  } catch {
    isPlaying.value = false;
  }
};

const onOtherAudioPlay = (event: Event) => {
  const customEvent = event as CustomEvent<{ messageId?: string }>;
  const playingMessageId = customEvent.detail?.messageId;
  if (playingMessageId && String(playingMessageId) !== String(props.message.messageId)) {
    pauseAudio();
  }
};

const handleDelete = async (target: MessageItem) => {
  await ElMessageBox.confirm(
    t("components.dialog.deleteMessage.confirm"),
    t("components.dialog.title.warning"),
    {
      distinguishCancelAndClose: true,
      confirmButtonText: t("components.dialog.buttons.confirm"),
      cancelButtonText: t("components.dialog.buttons.cancel"),
      type: "warning"
    }
  );
  globalEventBus.emit(Events.MESSAGE_DELETE, target);
};

const handleSaveAs = async (target: MessageItem) => {
  const body = parseBody(target.messageBody);
  await downloadFile(body.name || `audio_${Date.now()}.mp3`, body.path || "");
};

function handleReply(msg: MessageItem): void {
  globalEventBus.emit(Events.MESSAGE_REPLY, {
    messageId: msg.messageId,
    fromId: msg.fromId,
    previewText: t("components.bubble.reply.audio"),
    messageContentType: MessageContentType.AUDIO.code,
    senderName: msg.name || msg.fromId
  });
}

const { reportEnabled, reportOption, reportMessage } = useMessageReport();

const actionHandlers: Record<string, (target: MessageItem) => void | Promise<void>> = {
  reply: (target) => handleReply(target),
  saveAs: (target) => handleSaveAs(target),
  delete: (target) => handleDelete(target),
  report: (target) => reportMessage(target),
  recall: (target) => {
    globalEventBus.emit(Events.MESSAGE_RECALL, target);
  }
};

const { menuConfig, setTarget } = useMessageContextMenu<MessageItem>({
  getOptions: (item) => {
    const target = item ?? props.message;
    const options = [
      { label: t("components.bubble.reply.action"), value: "reply" },
      { label: t("common.actions.saveAs"), value: "saveAs" },
      { label: t("common.actions.delete"), value: "delete" }
    ];
    if (canRecallMessage(target)) {
      options.splice(2, 0, { label: t("common.actions.recall"), value: "recall" });
    }
    if (reportEnabled.value) {
      options.push(reportOption());
    }
    return options;
  },
  onAction: async (action, item) => {
    const target = item ?? props.message;
    const handler = actionHandlers[action];
    if (!handler) return;
    await promiseTry(() => handler(target)).catch(() => undefined);
  },
  beforeShow: () => setTarget(props.message)
});

watch(
  () => props.message.messageBody,
  () => {
    displayDuration.value = normalizeDuration(messageBody.value.duration);
    pauseAudio();
  },
  { immediate: true }
);

watch(
  () => messageBody.value.path,
  () => {
    fetchAudioInfo();
  },
  { immediate: true }
);

onMounted(() => {
  window.addEventListener(syncPlayEvent, onOtherAudioPlay as EventListener);
});

onBeforeUnmount(() => {
  window.removeEventListener(syncPlayEvent, onOtherAudioPlay as EventListener);
  pauseAudio();
});
</script>

<style lang="scss" scoped>
.message-bubble.audio-message-bubble {
  background-color: transparent !important;
  padding: 0;
  display: flex;
  flex-direction: column;
  max-width: 240px;
  gap: 4px;

  :deep(.reply-quote) {
    max-width: 240px;
  }

  .audio-wrapper {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    box-sizing: border-box;
    height: 40px;
    min-height: 40px;
    padding: 0 14px;
    border-radius: 8px;
    background: #f0f1f3;
    cursor: pointer;
    user-select: none;
    transition: background-color 0.16s ease, transform 0.16s ease;

    &:hover {
      background: #e9ebee;
    }

    &:active {
      transform: scale(0.995);
    }
  }

  .audio-voice-icon {
    position: relative;
    flex: 0 0 auto;
    width: 20px;
    height: 20px;
    transform: rotate(0deg);

    span {
      position: absolute;
      top: 50%;
      left: 0;
      border: 1.6px solid #2d333b;
      border-left-color: transparent;
      border-top-color: transparent;
      border-bottom-color: transparent;
      border-radius: 50%;
      transform: translateY(-50%);
      opacity: 0.95;
    }

    span:nth-child(1) {
      width: 6px;
      height: 6px;
    }

    span:nth-child(2) {
      width: 12px;
      height: 12px;
    }

    span:nth-child(3) {
      width: 18px;
      height: 18px;
    }

    &.playing span {
      animation: voice-pulse 1s ease-in-out infinite;
    }

    &.playing span:nth-child(2) {
      animation-delay: 0.12s;
    }

    &.playing span:nth-child(3) {
      animation-delay: 0.24s;
    }
  }

  .audio-toggle {
    position: absolute;
    inset: 0;
    flex: 0 0 auto;
    width: 100%;
    height: 100%;
    border: none;
    border-radius: inherit;
    background: transparent;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    cursor: pointer;
  }

  .audio-toggle-dot {
    display: none;
  }

  .pause-bars {
    position: absolute;
    right: 12px;
    display: inline-flex;
    gap: 2px;
    opacity: 0.65;

    span {
      width: 2px;
      height: 9px;
      border-radius: 2px;
      background: #2d333b;
    }
  }

  .audio-duration {
    flex: 0 0 auto;
    min-width: 28px;
    text-align: left;
    font-size: 14px;
    line-height: 1.5;
    font-weight: 400;
    color: #2d333b;
  }

  .audio-unread-dot {
    position: absolute;
    top: 50%;
    right: -16px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #ff4d4f;
    transform: translateY(-50%);
  }

  &.owner {
    .audio-wrapper {
      margin-left: auto;
      background: #dcf8c6;
      flex-direction: row-reverse;
    }

    .audio-wrapper:hover {
      background: #d3f3ba;
    }

    .audio-voice-icon {
      transform: rotate(180deg);
    }

    .audio-duration {
      text-align: right;
    }
  }
}

@keyframes voice-pulse {

  0%,
  100% {
    opacity: 0.45;
  }

  50% {
    opacity: 1;
  }
}
</style>
