<template>
  <div
    :id="`message-${message.messageId}`"
    v-context-menu="menuConfig"
    :class="['bubble', 'forward-card', { owner: message.isOwner }]"
    @click="openDetail"
  >
    <div class="forward-card__title">{{ title }}</div>
    <div class="forward-card__lines">
      <div v-for="(r, i) in previewRecords" :key="i" class="forward-card__line">
        <span class="forward-card__name">{{ r.name || r.fromId }}:</span>
        <span class="forward-card__text">{{ summarize(r) }}</span>
      </div>
      <div v-if="records.length > previewRecords.length" class="forward-card__more">……</div>
    </div>
    <div class="forward-card__footer">{{ t("components.forward.chatRecord") }}</div>

    <el-dialog
      v-model="detailVisible"
      :title="title"
      width="480px"
      :appendToBody="true"
      @click.stop
    >
      <div class="forward-detail">
        <div v-for="(r, i) in records" :key="i" class="forward-detail__item">
          <div class="forward-detail__head">
            <span class="forward-detail__name">{{ r.name || r.fromId }}</span>
            <span class="forward-detail__time">{{ formatTime(r.messageTime) }}</span>
          </div>
          <div class="forward-detail__body">{{ summarize(r) }}</div>
        </div>
      </div>
    </el-dialog>
  </div>
</template>

<script lang="ts" setup>
import { Events, MessageContentType } from "@/constants";
import { globalEventBus } from "@/hooks/useEventBus";
import { canRecallMessage } from "@/hooks/useMessageActions";
import { useMessageContextMenu } from "@/hooks/useMessageContextMenu";
import { useMessageReport } from "@/hooks/useMessageReport";
import type { ForwardRecord } from "@/models/chatMessage";
import { ElMessageBox } from "element-plus";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";

const props = defineProps({
  message: { type: Object, required: true, default: () => ({}) }
});

const { t } = useI18n();

const detailVisible = ref(false);
const openDetail = () => { detailVisible.value = true; };

const records = computed<ForwardRecord[]>(() => (props.message?.messageBody?.records as ForwardRecord[]) ?? []);
const title = computed(() => String(props.message?.messageBody?.title ?? t("components.forward.chatRecord")));
const previewRecords = computed(() => records.value.slice(0, 3));

/** 单条记录的类型化摘要 */
function summarize(r: ForwardRecord): string {
  const code = r?.messageContentType;
  if (code === MessageContentType.IMAGE.code) return t("components.bubble.reply.image");
  if (code === MessageContentType.VIDEO.code) return t("components.bubble.reply.video");
  if (code === MessageContentType.AUDIO.code) return t("components.bubble.reply.audio");
  if (code === MessageContentType.FILE.code) return t("components.bubble.reply.file");
  if (code === MessageContentType.STICKER.code) return t("components.bubble.reply.image");
  if (code === MessageContentType.FORWARD.code) return String(r?.messageBody?.title ?? t("components.forward.chatRecord"));
  const text = r?.messageBody?.text;
  return typeof text === "string" ? text : t("components.bubble.reply.message");
}

function formatTime(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ===================== 右键菜单：转发 / 撤回 / 删除 / 举报 =====================
const { reportEnabled, reportOption, reportMessage } = useMessageReport();

const actionHandlers: Record<string, (msg: typeof props.message) => void> = {
  forward: (msg) => globalEventBus.emit(Events.MESSAGE_FORWARD, { messages: [msg] }),
  recall: (msg) => globalEventBus.emit(Events.MESSAGE_RECALL, msg),
  report: (msg) => reportMessage(msg),
  delete: async (msg) => {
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
    globalEventBus.emit(Events.MESSAGE_DELETE, msg);
  }
};

const { menuConfig, setTarget } = useMessageContextMenu<typeof props.message>({
  getOptions: (item) => {
    const target = item ?? props.message;
    const options = [
      { label: t("common.actions.forward"), value: "forward" },
      { label: t("common.actions.delete"), value: "delete" }
    ];
    if (canRecallMessage(target)) {
      options.splice(1, 0, { label: t("common.actions.recall"), value: "recall" });
    }
    if (reportEnabled.value) {
      options.push(reportOption());
    }
    return options;
  },
  onAction: (action, item) => {
    const handler = actionHandlers[action];
    if (handler) void Promise.resolve(handler(item ?? props.message)).catch(() => undefined);
  },
  beforeShow: () => setTarget(props.message)
});
</script>

<style lang="scss" scoped>
.forward-card {
  display: inline-block;
  max-width: 260px;
  padding: 8px 10px;
  background: #f0f1f3;
  border-radius: 8px;
  cursor: pointer;

  &:hover {
    background: #e9ebee;
  }

  &.owner {
    background: #dcf8c6;

    &:hover {
      background: #d3f3ba;
    }
  }

  &__title {
    font-size: 13px;
    font-weight: 500;
    margin-bottom: 4px;
    color: var(--content-message-font-color, #333);
  }

  &__line {
    font-size: 12px;
    color: #909399;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__name {
    margin-right: 4px;
  }

  &__more {
    font-size: 12px;
    color: #c0c4cc;
  }

  &__footer {
    margin-top: 6px;
    padding-top: 4px;
    border-top: 1px solid rgba(0, 0, 0, 0.06);
    font-size: 11px;
    color: #c0c4cc;
  }
}

.forward-detail {
  max-height: 60vh;
  overflow-y: auto;

  &__item {
    padding: 8px 0;
    border-bottom: 1px solid rgba(0, 0, 0, 0.05);
  }

  &__head {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    color: #909399;
    margin-bottom: 2px;
  }

  &__name {
    font-weight: 500;
    color: var(--side-bg-color, #409eff);
  }

  &__body {
    font-size: 13px;
    color: var(--content-message-font-color, #333);
    word-break: break-word;
  }
}
</style>
