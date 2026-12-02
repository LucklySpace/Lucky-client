<template>
  <div :id="`message-${message.messageId}`" v-context-menu="menuConfig"
    v-memo="[message, message.isOwner, replyInfo?.messageId]"
    :class="['message-bubble', 'file-message-bubble', 'bubble', message.type, { owner: message.isOwner }]">
    <div :title="normalizedBody?.name" class="file-bubble no-select" @click="handleOpenFile">
      <svg class="file-icon">
        <use :xlink:href="fileIcon(normalizedBody?.suffix)"></use>
      </svg>
      <div class="file-details">
        <div class="file-name">{{ normalizedBody?.name }}</div>
        <div class="file-size">{{ formatFileSize(normalizedBody?.size) }}</div>
      </div>
      <button v-show="!normalizedBody?.local" class="download-btn" @click.stop="handleDownloadFile(message)">
        <i class="iconfont icon-xiazai"></i>
      </button>
    </div>
    <!-- 引用消息显示（在文件下方） -->
    <ReplyQuote v-if="replyInfo" :replyMessage="replyInfo" :senderName="replySenderName" />
  </div>
</template>

<script lang="ts" setup>
import { Events, MessageContentType } from "@/constants";
import { globalEventBus } from "@/hooks/useEventBus";
import { fileIcon, formatFileSize, useFile } from "@/hooks/useFile";
import { useMessageContextMenu } from "@/hooks/useMessageContextMenu";
import { useMessageReport } from "@/hooks/useMessageReport";
import { useMessageSelection } from "@/hooks/useMessageSelection";
import type { ReplyMessageInfo } from "@/models";
import { useChatStore } from "@/store/modules/chat";
import { storage } from "@/utils/Storage";
import { ElMessageBox } from "element-plus";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import ReplyQuote from "./ReplyQuote.vue";

const { t } = useI18n();
const chatStore = useChatStore();
const { previewFile } = useFile();

const props = defineProps<{
  message: {
    messageId: string | number;
    messageBody: any;
    type: string;
    isOwner: boolean;
    fromId?: string;
    name?: string;
  };
}>();

const parseBody = (raw: unknown): Record<string, any> => {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw.trim());
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" ? raw as Record<string, any> : {};
};

const parsedBody = computed(() => parseBody(props.message.messageBody));
const normalizedBody = computed<Record<string, any>>(() => {
  const body = parsedBody.value;
  const name = body.name || body.fileName || "未知文件";
  const suffix = body.suffix || String(name).split(".").pop() || "";
  return {
    ...body,
    name,
    size: body.size ?? body.fileSize,
    suffix,
    path: body.path || body.url || "",
  };
});

const replyInfo = computed(() => normalizedBody.value.replyMessage as ReplyMessageInfo | undefined);

// 获取被引用消息的发送者名称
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

const buildFilePayload = (message: any) => ({
  message,
  body: {
    name: normalizedBody.value.name,
    path: normalizedBody.value.path,
    size: normalizedBody.value.size,
    local: normalizedBody.value.local,
    suffix: normalizedBody.value.suffix
  }
});

const emitFileEvent = (event: string, message: any) => {
  globalEventBus.emit(event as any, buildFilePayload(message));
};
const promiseTry = <T>(fn: () => T | Promise<T>) => Promise.resolve().then(fn);

const handleOpenFile = async () => {
  await previewFile(normalizedBody.value.name, normalizedBody.value.path, normalizedBody.value.local);
};
const handleDownloadFile = (message: any) => emitFileEvent(Events.MESSAGE_FILE_DOWNLOAD, message);
const handleAutoDownloadFile = (message: any) => emitFileEvent(Events.MESSAGE_FILE_AUTO_DOWNLOAD, message);

/** 处理回复消息 */
function handleReply(msg: typeof props.message): void {
  const fileName = parsedBody.value.name || t("components.bubble.reply.file");
  globalEventBus.emit(Events.MESSAGE_REPLY, {
    messageId: msg.messageId,
    fromId: msg.fromId,
    previewText: `[文件] ${fileName}`,
    messageContentType: MessageContentType.FILE.code,
    senderName: msg.name || msg.fromId
  });
}

/** 处理转发消息：携带完整源消息，复用已上传资源地址、全类型保真 */
function handleForward(msg: typeof props.message): void {
  globalEventBus.emit(Events.MESSAGE_FORWARD, { messages: [msg] });
}

const { enter: enterSelection } = useMessageSelection();
const { reportEnabled, reportOption, reportMessage } = useMessageReport();

const actionHandlers: Record<string, (target: typeof props.message) => void | Promise<void>> = {
  reply: (target) => handleReply(target),
  forward: (target) => handleForward(target),
  multiSelect: (target) => enterSelection(target as never),
  report: (target) => reportMessage(target),
  delete: async (target) => {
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
  },
  openPath: (target) => emitFileEvent(Events.MESSAGE_FILE_OPEN_PATH, target),
  preview: () => handleOpenFile()
};

// ===================== 右键菜单 =====================
const { menuConfig, setTarget } = useMessageContextMenu<typeof props.message>({
  getOptions: () => {
    const options = [
      { label: t("components.bubble.reply.action"), value: "reply" },
      { label: t("common.actions.forward"), value: "forward" },
      { label: t("components.message.multiSelect"), value: "multiSelect" },
      { label: t("common.actions.preview"), value: "preview" },
      { label: t("common.actions.delete"), value: "delete" }
    ];
    if (normalizedBody.value.local) {
      options.splice(options.length - 1, 0, { label: t("common.actions.showInFolder"), value: "openPath" });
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

onMounted(() => {
  handleAutoDownloadFile(props.message);
});
</script>

<style lang="scss" scoped>
.file-message-bubble {
  display: flex;
  flex-direction: column;
  max-width: 260px;
}

.file-bubble {
  display: flex;
  align-items: center;
  background-color: #f0f1f3;
  width: 240px;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.04);
  cursor: pointer;
  transition: background-color 0.15s ease, box-shadow 0.15s ease;

  &:hover {
    background-color: #e9ebee;
    box-shadow: 0 6px 16px rgba(15, 23, 42, 0.06);
  }
}

.file-message-bubble.owner .file-bubble {
  background-color: #dcf8c6;

  &:hover {
    background-color: #d3f3ba;
  }
}

.file-icon {
  width: 28px;
  height: 28px;
  color: var(--content-active-color, #409eff);
  fill: currentColor;
  overflow: hidden;
  margin-right: 10px;
}

.file-details {
  flex-grow: 1;
  display: flex;
  flex-direction: column;
}

.file-name {
  width: 142px;
  font-weight: 500;
  overflow: hidden;
  color: var(--ui-text-primary, #202935);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-size {
  padding-top: 5px;
  font-size: 12px;
  color: var(--ui-text-secondary, #8a94a3);
}

.download-btn {
  width: 30px;
  height: 30px;
  border: none;
  padding: 0;
  border-radius: 6px;
  background-color: transparent;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.12s ease, color 0.12s ease;

  .icon-xiazai {
    color: var(--ui-text-secondary, #8a94a3);
    font-size: 20px;
  }

  &:hover {
    background-color: rgba(64, 158, 255, 0.1);

    .icon-xiazai {
      color: var(--content-active-color, #409eff);
    }
  }
}
</style>
