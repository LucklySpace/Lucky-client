<template>
  <div
:id="`message-${message.messageId}`" v-context-menu="menuConfig"
    v-memo="[message.messageId, message.isOwner, stickerUrl]"
    :class="['bubble', message.type, { owner: message.isOwner }]" class="message-bubble image-bubble">
    <div class="image-wrapper">
      <img v-if="stickerUrl" :src="stickerUrl" alt="Sticker" class="img-bubble lazy-img" loading="lazy" decoding="async" />
      <div v-else class="loading-placeholder">
        <div class="spinner"></div>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { resolveSticker } from "@/utils/stickerRegistry";
import { Events } from "@/constants";
import { globalEventBus } from "@/hooks/useEventBus";
import { useLogger } from "@/hooks/useLogger";
import { canRecallMessage } from "@/hooks/useMessageActions";
import { useMessageContextMenu } from "@/hooks/useMessageContextMenu";
import { useMessageReport } from "@/hooks/useMessageReport";
import { mediaCache } from "@/utils/mediaCache";
import { ElMessageBox } from "element-plus";
import { ref, watch } from "vue";
import { useI18n } from "vue-i18n";

type MessageBody = {
  key?: string;
  id?: string;
  content?: string;
  url?: string;
  name?: string;
};

type MessageItem = {
  messageId: string;
  messageBody?: MessageBody;
  messageTime?: number;
  fromId?: string;
  isOwner?: boolean;
  type?: string;
};

const props = defineProps<{
  message: MessageItem;
}>();

const stickerUrl = ref("");
const { t } = useI18n();
const logger = useLogger();
const promiseTry = <T>(fn: () => T | Promise<T>) => Promise.resolve().then(fn);
let lastRequestedStickerId = "";

/** 先即时显示远端地址，命中/下载后切到本地 asset（带竞态守卫）。 */
const setFromRemote = async (remote: string, id: string) => {
  if (!remote) {
    if (lastRequestedStickerId === id) stickerUrl.value = props.message.messageBody?.key || "";
    return;
  }
  if (lastRequestedStickerId === id) stickerUrl.value = remote;
  const local = await mediaCache.resolveSrc(remote, "sticker");
  if (lastRequestedStickerId === id && local) stickerUrl.value = local;
};

const fetchStickerInfo = async () => {
  const body = props.message.messageBody;
  const stickerId = body?.content || body?.id;
  lastRequestedStickerId = stickerId || "";

  // 1) 新契约：消息体随体携带 url → 直接渲染，0 RPC
  if (body?.url) {
    await setFromRemote(body.url, lastRequestedStickerId);
    return;
  }
  // 2) 连 id 都没有：用兜底 key
  if (!stickerId) {
    stickerUrl.value = body?.key || "";
    return;
  }
  // 3) 老消息：经注册表解析 id→url（会话内缓存 + 并发去重 + 微批量）
  try {
    const meta = await resolveSticker(stickerId);
    if (lastRequestedStickerId !== stickerId) return;
    await setFromRemote(meta?.url || body?.key || "", stickerId);
  } catch (error) {
    if (lastRequestedStickerId !== stickerId) return;
    stickerUrl.value = body?.key || "";
    logger.warn("bubble", "获取表情信息失败", stickerId, error);
  }
};

// 监听消息变化重新获取
watch(
  () => props.message.messageId,
  () => {
    fetchStickerInfo();
  },
  { immediate: true }
);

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

const { reportEnabled, reportOption, reportMessage } = useMessageReport();

const actionHandlers: Record<string, (target: MessageItem) => void | Promise<void>> = {
  forward: (target) => globalEventBus.emit(Events.MESSAGE_FORWARD, { messages: [target] }),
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
      { label: t("common.actions.forward"), value: "forward" },
      { label: t("common.actions.delete"), value: "delete" }
    ];
    if (canRecallMessage(target)) {
      options.push({ label: t("common.actions.recall"), value: "recall" });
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
</script>

<style lang="scss" scoped>
.message-bubble.image-bubble {
  background-color: transparent !important;
  padding: 0;
  max-width: 150px;
  overflow: hidden;

  .image-wrapper {
    position: relative;
    display: flex;
    box-sizing: border-box;
    border-radius: 5px;
    overflow: hidden;
    transition: transform 0.2s ease;
    // 固定盒子：虚拟列表在图片异步加载前即可量到稳定行高，避免相邻表情重叠
    width: 120px;
    height: 120px;
    justify-content: center;
    align-items: center;
    background: transparent;

    img {
      display: block;
      max-width: 100%;
      max-height: 100%;
      object-fit: contain; // 不裁剪，非方图居中留白
      cursor: pointer;
      border-radius: 4px;
      // 提升为独立合成层：动画表情逐帧重绘只在本层(GPU)，减少滚动/多图时的卡顿
      transform: translateZ(0);
      backface-visibility: hidden;
    }

    .loading-placeholder {
      display: flex;
      justify-content: center;
      align-items: center;
      width: 100%;
      height: 100%;
    }
  }

  &.owner {
    .image-wrapper {
      justify-content: flex-end;
    }
  }
}

// 简单的加载动画
.spinner {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid rgba(152, 128, 255, 0.2);
  border-top-color: #9880ff;
  animation: spinner-rotate 0.8s linear infinite;
}

@keyframes spinner-rotate {
  to {
    transform: rotate(360deg);
  }
}
</style>
