<template>
  <div :id="`message-${message.messageId}`" v-memo="[message]" :class="['bubble', message.type]" class="message-bubble">
    <span class="message no-select">
      <span>{{ displayText }}</span>
      <span v-if="canReedit" class="reedit-link" @click="onReedit">{{ t("components.bubble.tip.recall.reedit") }}</span>
    </span>
  </div>
</template>

<script lang="ts" setup>
import { Events, MessageContentType } from "@/constants";
import { globalEventBus } from "@/hooks/useEventBus";
import { getRecallWindowMs } from "@/hooks/useMessageActions";
import { computed } from "vue";
import { useI18n } from "vue-i18n";

const props = defineProps({
  message: {
    type: Object,
    required: true,
    default: () => ({})
  }
});

const { t } = useI18n();

const isRecalled = computed(() => props.message?.messageContentType === MessageContentType.RECALL_MESSAGE.code);

const displayText = computed(() => {
  if (isRecalled.value) {
    if (props.message?.isOwner) {
      return t("components.bubble.tip.recall.self");
    }
    const name = props.message?.name ?? "";
    return t("components.bubble.tip.recall.user", { name });
  }
  // 实时位置共享信令(301)：body 是 {sessionId,status}，桌面端只提示、不参与共享（发起/查看在移动端）
  if (props.message?.messageContentType === MessageContentType.LOCATION_SHARE.code) {
    const status = props.message?.messageBody?.status;
    return status === "end"
      ? t("components.bubble.tip.locationShare.end")
      : t("components.bubble.tip.locationShare.start");
  }
  // 群操作消息体是 description（"X 将 Y 取消管理员"）；普通 TIP 是 text。后续可按 operationType 本地化。
  const desc = props.message?.messageBody?.description;
  if (typeof desc === "string" && desc) return desc;
  const text = props.message?.messageBody?.text;
  return typeof text === "string" ? text : "";
});

/** 「重新编辑」：仅本人撤回的文本消息、保留了原文、且仍在撤回时间窗内时可用 */
const canReedit = computed(() => {
  if (!isRecalled.value || !props.message?.isOwner) return false;
  const reeditText = props.message?.messageBody?.reeditText;
  if (typeof reeditText !== "string" || reeditText.length === 0) return false;
  const recallTime = Number(props.message?.messageBody?.recallTime ?? 0);
  return recallTime > 0 && Date.now() - recallTime <= getRecallWindowMs();
});

const onReedit = () => {
  const reeditText = props.message?.messageBody?.reeditText;
  if (typeof reeditText === "string" && reeditText.length > 0) {
    globalEventBus.emit(Events.MESSAGE_REEDIT, reeditText);
  }
};
</script>

<style lang="scss" scoped>
.message-bubble {
  display: inline-block;
  //padding: 8px;
  color: #333;
  position: relative;
  word-wrap: break-word;

  .message {
    text-align: center;
    font-size: 12px;
    color: var(--content-message-font-color);
  }

  .reedit-link {
    margin-left: 6px;
    color: var(--el-color-primary, #409eff);
    cursor: pointer;

    &:hover {
      text-decoration: underline;
    }
  }
}
</style>
