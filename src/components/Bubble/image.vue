<template>
  <div :id="`message-${message.messageId}`" v-context-menu="menuConfig"
    v-memo="[message.messageId, message.isOwner, imageUrl, loadState]"
    :class="['message-bubble', 'image-bubble', { owner: message.isOwner }]">
    <div class="image-wrapper" @click="handlePreview">
      <img v-if="imageUrl" :src="imageUrl" alt="Image" class="img-bubble lazy-img" loading="lazy"
        decoding="async" @error="handleImageError" />
      <div v-else-if="loadState === 'loading'" class="loading-placeholder">
        <div class="spinner"></div>
      </div>
      <button v-else class="image-error" type="button" @click.stop="fetchImageInfo">
        <i class="iconfont icon-tupian"></i>
        <span>重试</span>
      </button>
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
import { useMessageSelection } from "@/hooks/useMessageSelection";
import type { ReplyMessageInfo } from "@/models";
import { useChatStore } from "@/store/modules/chat";
import { useMessageStore } from "@/store/modules/message";
import ClipboardManager from "@/utils/Clipboard";
import { mediaCache } from "@/utils/mediaCache";
import { storage } from "@/utils/Storage";
import { ShowPreviewWindow, singleMediaPayload } from "@/windows/preview";
import { readFile } from "@tauri-apps/plugin-fs";
import { ElMessageBox } from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import ReplyQuote from "./ReplyQuote.vue";

type MessageItem = {
  messageId: string;
  messageBody?: Record<string, any> & { path?: string; thumbnailPath?: string; name?: string; replyMessage?: ReplyMessageInfo };
  messageTime?: number;
  fromId?: string;
  isOwner?: boolean;
  name?: string;
};

const props = defineProps<{
  message: MessageItem;
}>();

const { t } = useI18n();
const chatStore = useChatStore();
const messageStore = useMessageStore();
const replyInfo = computed(() => props.message.messageBody?.replyMessage);
const replySenderName = computed(() => {
  const replyFromId = replyInfo.value?.fromId;
  if (!replyFromId) return "";

  const currentUserId = storage.get("userId");
  if (String(replyFromId) === String(currentUserId)) {
    return t("components.message.me");
  }

  const membersMap = chatStore.currentChatGroupMemberMap;
  const member = membersMap?.[String(replyFromId)];
  return member?.name || replyFromId;
});

const imageUrl = ref("");
const previewUrl = ref("");
const loadState = ref<"idle" | "loading" | "loaded" | "error">("idle");
const { downloadFile } = useFile();
const logger = useLogger();

// 汇集当前会话已加载的图片消息，定位当前图，供预览器前后翻阅
const buildConversationImageGallery = (currentId: string, fallbackUrl: string) => {
  const list = messageStore.messageList || [];
  const items = list
    .filter(m => Number(m.messageContentType) === MessageContentType.IMAGE.code)
    .map(m => {
      const body = (m.messageBody || {}) as Record<string, any>;
      return {
        id: String(m.messageId),
        url: (body.path || body.url || "") as string,
        name: body.name as string | undefined,
        type: "image" as const,
      };
    })
    .filter(it => it.url);
  const idx = items.findIndex(it => it.id === String(currentId));
  // 当前图不在已加载列表（极少）：退化为单张预览
  return idx === -1 ? singleMediaPayload(fallbackUrl, "image") : { items, index: idx };
};

const handlePreview = () => {
  const fallbackUrl = previewUrl.value || imageUrl.value;
  if (!fallbackUrl) return;
  ShowPreviewWindow(buildConversationImageGallery(props.message.messageId, fallbackUrl));
};

const handleImageError = () => {
  if (previewUrl.value && imageUrl.value !== previewUrl.value) {
    imageUrl.value = previewUrl.value;
    loadState.value = "loaded";
    return;
  }
  loadState.value = "error";
};

const promiseTry = <T>(fn: () => T | Promise<T>) => Promise.resolve().then(fn);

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
  await downloadFile(target.messageBody?.name || `image_${Date.now()}.png`, target.messageBody?.path || "");
};

const handleCopy = async (target: MessageItem) => {
  await ClipboardManager.clear();
  const key = await mediaCache.resolvePath(target.messageBody?.path || "", "image");
  if (!key) throw new Error("图片缓存失败，无法复制");
  const imgBuf = await readFile(key);
  await ClipboardManager.writeImage(imgBuf);
  logger.prettySuccess("bubble", "复制图片成功", target.messageBody?.path);
};

const { enter: enterSelection } = useMessageSelection();
const { reportEnabled, reportOption, reportMessage } = useMessageReport();

const actionHandlers: Record<string, (target: MessageItem) => void | Promise<void>> = {
  reply: (target) => handleReply(target),
  forward: (target) => globalEventBus.emit(Events.MESSAGE_FORWARD, { messages: [target] }),
  multiSelect: (target) => enterSelection(target as never),
  copy: (target) => handleCopy(target),
  saveAs: (target) => handleSaveAs(target),
  delete: (target) => handleDelete(target),
  report: (target) => reportMessage(target),
  recall: (target) => {
    globalEventBus.emit(Events.MESSAGE_RECALL, target);
  }
};

const { menuConfig, setTarget } = useMessageContextMenu<typeof props.message>({
  getOptions: (item) => {
    const target = item ?? props.message;
    const opts = [
      { label: t("components.bubble.reply.action"), value: "reply" },
      { label: t("common.actions.forward"), value: "forward" },
      { label: t("components.message.multiSelect"), value: "multiSelect" },
      { label: t("common.actions.copy"), value: "copy" },
      { label: t("common.actions.saveAs"), value: "saveAs" },
      { label: t("common.actions.delete"), value: "delete" }
    ];
    if (canRecallMessage(target)) {
      opts.splice(opts.length - 1, 0, { label: t("common.actions.recall"), value: "recall" });
    }
    if (reportEnabled.value) {
      opts.push(reportOption());
    }
    return opts;
  },
  onAction: async (action, item) => {
    const target = item ?? props.message;
    const handler = actionHandlers[action];
    if (!handler) return;
    await promiseTry(() => handler(target)).catch(() => undefined);
  },
  beforeShow: () => setTarget(props.message)
});

function handleReply(msg: typeof props.message): void {
  globalEventBus.emit(Events.MESSAGE_REPLY, {
    messageId: msg.messageId,
    fromId: msg.fromId,
    previewText: t("components.bubble.reply.image"),
    messageContentType: MessageContentType.IMAGE.code,
    senderName: msg.name || msg.fromId
  });
}

const fetchImageInfo = async () => {
  const body = props.message.messageBody || {};
  const path = body.path || body.url || "";
  const thumbnailPath = body.thumbnailPath || path;
  previewUrl.value = path;
  imageUrl.value = thumbnailPath;
  loadState.value = imageUrl.value ? "loaded" : "error";
  if (!imageUrl.value) {
    logger.warn("bubble", "图片消息缺少文件地址", props.message.messageId);
    return;
  }
  // 走统一媒体缓存：先即时显示远端缩略图，命中/下载后切到本地地址
  const local = await mediaCache.resolveSrc(thumbnailPath, "image");
  if (local && imageUrl.value === thumbnailPath) imageUrl.value = local;
};

watch(
  () => [props.message.messageBody?.path, props.message.messageBody?.thumbnailPath],
  () => {
    fetchImageInfo();
  },
  { immediate: true }
);

</script>

<style lang="scss" scoped>
.message-bubble.image-bubble {
  background-color: transparent !important;
  padding: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  margin: 4px 0;
  max-width: 300px;

  :deep(.reply-quote) {
    max-width: 280px;
  }

  .image-wrapper {
    position: relative;
    display: flex;
    box-sizing: border-box;
    border: 1px solid var(--ui-border-regular, #d9dee5);
    border-radius: 8px;
    overflow: hidden;
    cursor: pointer;
    min-height: 40px;
    min-width: 40px;
    align-items: center;
    justify-content: center;
    background: var(--ui-bg-surface, #fff);
  }

  .img-bubble {
    display: block;
    max-width: 280px;
    max-height: 300px;
    object-fit: cover;
    border-radius: 7px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
    transition: transform 0.2s ease;
    // 提升为独立合成层：GIF 逐帧重绘只在本层(GPU)进行，不牵动整条消息列表重绘（且不裁剪阴影）
    transform: translateZ(0);
    backface-visibility: hidden;
  }

  .image-wrapper:hover .img-bubble {
    transform: scale(1.02);
  }

  .loading-placeholder {
    display: flex;
    justify-content: center;
    align-items: center;
    width: 56px;
    height: 56px;
    border-radius: 8px;
    background: var(--ui-bg-muted, #f6f8fa);
  }

  .image-error {
    width: 96px;
    height: 64px;
    border: 1px solid var(--ui-border-light, #edf0f3);
    border-radius: 8px;
    background: var(--ui-bg-muted, #f6f8fa);
    color: var(--ui-text-secondary, #8a94a3);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    font-size: 13px;
    cursor: pointer;

    .iconfont {
      font-size: 16px;
    }

    &:hover {
      color: var(--content-active-color, #409eff);
      border-color: rgba(64, 158, 255, 0.35);
      background: rgba(64, 158, 255, 0.08);
    }
  }

  &.owner .image-wrapper {
    justify-content: flex-end;
  }
}

.spinner {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid rgba(64, 158, 255, 0.18);
  border-top-color: var(--content-active-color, #409eff);
  animation: spinner-rotate 0.8s linear infinite;
}

@keyframes spinner-rotate {
  to {
    transform: rotate(360deg);
  }
}
</style>
