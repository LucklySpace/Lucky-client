<template>
  <div :id="`message-${message.messageId}`"
    :class="['message-bubble', 'call-record', 'bubble', message.type, { owner: message.isOwner, 'call-record--missed': isMissed }]"
    :title="canRedial ? '点击回拨' : undefined" role="button" :tabindex="canRedial ? 0 : -1" @click="onRedial"
    @keydown.enter="onRedial">
    <el-icon class="call-record__icon">
      <component :is="isVideo ? 'VideoCamera' : 'Phone'" />
    </el-icon>
    <span class="call-record__text">{{ text }}</span>
  </div>
</template>

<script lang="ts" setup>
import { computed } from "vue";
import { CallMediaType, CallResult } from "@/constants";
import { useCallStore } from "@/store/modules/call";

const props = defineProps({
  message: {
    type: Object,
    required: true,
    default: () => ({})
  }
});

const callStore = useCallStore();

const body = computed(() => props.message?.messageBody ?? {});
const isVideo = computed(() => (body.value.callMediaType ?? CallMediaType.VIDEO.code) === CallMediaType.VIDEO.code);
/** isOwner 由消息规范化写入：true 表示这条通话是我发起的。 */
const isCaller = computed(() => Boolean(props.message?.isOwner));
const result = computed(() => body.value.callResult ?? CallResult.FAILED.code);

/** 未接通且我是被叫——微信在这种情况下把文案标红，提示"你错过了一通电话"。 */
const isMissed = computed(
  () =>
    !isCaller.value &&
    (result.value === CallResult.NO_ANSWER.code ||
      result.value === CallResult.CANCELED.code ||
      result.value === CallResult.BUSY.code)
);

/**
 * 文案按「我是主叫还是被叫」分别措辞，与微信一致：
 * 同一通被拒绝的通话，主叫看到的是"对方已拒绝"，被叫看到的是"已拒绝"。
 */
const text = computed(() => {
  switch (result.value) {
    case CallResult.COMPLETED.code:
      return `通话时长 ${formatDuration(body.value.durationSec ?? 0)}`;
    case CallResult.CANCELED.code:
      return isCaller.value ? "已取消" : "对方已取消";
    case CallResult.REJECTED.code:
      return isCaller.value ? "对方已拒绝" : "已拒绝";
    case CallResult.NO_ANSWER.code:
      return isCaller.value ? "对方无应答" : "未接听";
    case CallResult.BUSY.code:
      return isCaller.value ? "对方忙线中" : "忙线未接听";
    default:
      return "通话已结束";
  }
});

/** 回拨：只有单聊记录能一键重拨（群通话得回到群里发起）。兼容历史 p2p-<ids> 与新版 call-p2p-<uuid>。 */
const canRedial = computed(() => {
  const roomId = String(body.value.roomId ?? "");
  return roomId.startsWith("call-p2p-") || roomId.startsWith("p2p-");
});

function formatDuration(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

function onRedial() {
  if (!canRedial.value) return;
  void callStore.handleCreateCallMessage();
}
</script>

<style lang="scss" scoped>
/*
 * 配色跟着项目既有的气泡口径走：对方淡灰 #f0f1f3、本人微信绿 #dcf8c6（同 text 气泡），
 * 文字用 --content-bubble-font-color——气泡底色在明暗主题下都是浅色，所以文字色必须用这个
 * 气泡专用变量，而不是 --text-color（它在暗色主题里是接近白色的，落在浅底上就看不见了）。
 */
.call-record {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  cursor: pointer;
  user-select: none;
  font-size: 14px;
  background-color: #f0f1f3;
  color: var(--content-bubble-font-color, #333);
  transition: filter 140ms ease;

  &.owner {
    background-color: #dcf8c6;
  }

  &:hover {
    filter: brightness(0.96);
  }

  /* 未接来电：只把图标与文字标红，气泡底色保持不变（与微信一致） */
  &--missed {
    color: var(--ui-color-danger, #ff5f5f);
  }
}

.call-record__icon {
  font-size: 17px;
  flex: 0 0 auto;
}

.call-record__text {
  white-space: nowrap;
}
</style>
