<template>
  <article class="msg">
    <!-- 系统消息：仅渲染气泡 -->
    <section v-if="isSystem" :aria-label="$t('components.message.system')" class="msg--system">
      <div class="msg__system-bubble">
        <Suspense>
          <template #default>
            <component :is="currentComponent" :message="message" />
          </template>
          <template #fallback>
            <div class="msg__loading">{{ $t("components.message.loading") }}</div>
          </template>
        </Suspense>
      </div>
    </section>

    <template v-else>
      <div v-if="more || time" class="msg__meta">
        <button
v-if="more" :aria-label="$t('components.message.loadMoreHistory')" class="msg__more no-select"
          :disabled="loadingMore"
          type="button" @click="handleMoreMessage">
          <span>{{ loadingMore ? "加载中..." : $t("components.message.loadMore") }}</span>
        </button>

        <time v-if="time" :datetime="new Date(message.messageTime).toISOString()" class="msg__time no-select">
          <span>{{ useFriendlyTime(message.messageTime, "yyyy-MM-dd", true) }}</span>
        </time>
      </div>

      <!-- 非系统消息：头像/昵称/气泡/气泡弹出 -->
      <section
        :class="[
          'msg__row',
          {
            'msg__row--owner': message.isOwner,
            'msg__row--selecting': selectionActive,
            'msg__row--selected': selectionActive && selected
          }
        ]"
        @click.capture="onRowClick"
      >
        <button
          v-if="selectionActive"
          class="msg__select no-select"
          :class="{ 'msg__select--checked': selected }"
          type="button"
          :aria-pressed="selected"
          @click.stop="toggleSelect(message as never)">
          <span class="msg__select-dot"></span>
        </button>

      <!-- 左侧头像（仅当非本人） -->
      <span
v-show="!message.isOwner" ref="leftAvatarRef" class="msg__avatar msg__avatar--left lazy-img no-select"
        @click="handleSelectAvatar">
        <Avatar :avatar="message.avatar" :name="message.name" :width="35"></Avatar>

        <!-- {{ message.avatar }}, {{ message.name }} -->
      </span>
      <!-- <el-image
        v-show="!message.isOwner"
        ref="leftAvatarRef"
        :src="message.avatar"
        class="msg__avatar msg__avatar--left lazy-img no-select"
        loading="lazy"
        @click="handleSelectAvatar"
      /> -->

      <!-- 消息内容 -->
      <div :class="['msg__content', { 'msg__content--owner': message.isOwner }]">
        <header :class="['msg__author', { 'msg__author--owner': message.isOwner }]">
          {{ message.name }}
        </header>

        <div class="msg__bubble-row">
          <!-- 发送态指示（仅本人未送达的消息）：sending 转圈，failed 可点击重发 -->
          <span
            v-if="isSending"
            :aria-label="$t('components.message.sending')"
            :title="$t('components.message.sending')"
            class="msg__status msg__status--sending"
            role="status"></span>
          <button
            v-else-if="isSendFailed"
            :aria-label="message?.failReason || $t('components.message.sendFailed')"
            :title="message?.failReason || $t('components.message.sendFailed')"
            class="msg__status msg__status--failed"
            type="button"
            @click.stop="handleResend">
            !
          </button>

          <div class="msg__bubble">
            <Suspense>
              <template #default>
                <component :is="currentComponent" v-if="currentComponent" :key="message.messageId" :message="message" />
              </template>
            </Suspense>
          </div>
        </div>
      </div>

      <!-- 右侧头像（仅本人） -->
      <span
v-show="message.isOwner" class="msg__avatar msg__avatar--right lazy-img no-select"
        @click="handleSelectAvatar">
        <Avatar ref="rightAvatarRef" :avatar="message.avatar" :name="message.name" :width="35" :borderRadius="3">
        </Avatar>
      </span>
      <!-- <el-image
        v-show="message.isOwner"
        ref="rightAvatarRef"
        :src="message.avatar"
        class="msg__avatar msg__avatar--right lazy-img no-select"
        loading="lazy"
        @click="handleSelectAvatar"
      /> -->
      </section>
    </template>

    <!-- 头像弹出 -->
    <el-popover
ref="avatarPopoverRef" :autoClose="5000" :offset="12"
      :placement="message?.isOwner ? 'left-start' : 'right-start'" :showArrow="false"
      :virtualRef="message.isOwner ? rightAvatarRef : leftAvatarRef" popperClass="msg__popover" trigger="click"
      virtualTriggering width="250">
      <template #default>
        <UserPopover :contact="userInfo" :isMe="message.isOwner" />
      </template>
    </el-popover>
  </article>
</template>

<script lang="ts" setup>
import Avatar from "@/components/Avatar/index.vue";
import ImageBubble from "@/components/Bubble/image.vue";
import LocationBubble from "@/components/Bubble/location.vue";
import TextBubble from "@/components/Bubble/text.vue";
import VideoBubble from "@/components/Bubble/video.vue";
import { MessageContentType } from "@/constants";
import { useMessageSelection } from "@/hooks/useMessageSelection";
import { useTimeFormat } from "@/hooks/useTimeFormat";
import { useFriendsStore } from "@/store/modules/friends";
import { useMessageStore } from "@/store/modules/message";
import { useUserStore } from "@/store/modules/user";
const FileBubble = defineAsyncComponent(() => import("@/components/Bubble/file.vue"));
const AudioBubble = defineAsyncComponent(() => import("@/components/Bubble/audio.vue"));
const StickerBubble = defineAsyncComponent(() => import("@/components/Bubble/sticker.vue"));
const TipBubble = defineAsyncComponent(() => import("@/components/Bubble/tip.vue"));
const ForwardCardBubble = defineAsyncComponent(() => import("@/components/Bubble/ForwardCard.vue"));
const GroupInviteBubble = defineAsyncComponent(() => import("@/components/Bubble/groupInvite.vue"));
const CallRecordBubble = defineAsyncComponent(() => import("@/components/Bubble/callRecord.vue"));
const UserPopover = defineAsyncComponent(() => import("@/components/UserPopover/index.vue"));

const { useFriendlyTime } = useTimeFormat();

const userStore = useUserStore();
const friendStore = useFriendsStore();

const avatarPopoverRef = ref();
const leftAvatarRef = ref();
const rightAvatarRef = ref();

const props = defineProps({
  message: {
    type: Object,
    required: true,
    default: () => ({}),
  },
  time: {
    type: Boolean,
    required: true,
    default: false,
  },
  more: {
    type: Boolean,
    required: true,
    default: false,
  },
  loadingMore: {
    type: Boolean,
    default: false,
  },
});

const { message } = toRefs(props);
const userInfo = ref();

// 多选模式：选择态下点击整行切换勾选，拦截气泡本身的交互
const { active: selectionActive, isSelected: isMsgSelected, toggle: toggleSelect } = useMessageSelection();
const selected = computed(() => isMsgSelected(props.message?.messageId));
function onRowClick(e: MouseEvent) {
  if (!selectionActive.value) return;
  if ((e.target as HTMLElement | null)?.closest?.(".msg__select")) return;
  e.stopPropagation();
  e.preventDefault();
  toggleSelect(props.message as never);
}

// 发送态：只有本人乐观插入、尚未被下行回包认领的消息才是 sending/failed（见 chatMessage.MessageSendStatus）
const isSending = computed(() => Boolean(message.value?.isOwner) && message.value?.sendStatus === "sending");
const isSendFailed = computed(() => Boolean(message.value?.isOwner) && message.value?.sendStatus === "failed");

const messageStore = useMessageStore();
function handleResend() {
  const tempId = message.value?.messageTempId;
  if (tempId) void messageStore.handleResendMessage(String(tempId));
}

const emit = defineEmits(["handleMoreMessage"]);

const componentMap: any = {
  [MessageContentType.TEXT.code]: TextBubble,
  [MessageContentType.IMAGE.code]: ImageBubble,
  [MessageContentType.AUDIO.code]: AudioBubble,
  [MessageContentType.VIDEO.code]: VideoBubble,
  [MessageContentType.FILE.code]: FileBubble,
  [MessageContentType.STICKER.code]: StickerBubble,
  [MessageContentType.INVITE_TO_GROUP.code]: GroupInviteBubble,
  [MessageContentType.FORWARD.code]: ForwardCardBubble,
  [MessageContentType.TIP.code]: TipBubble,
  [MessageContentType.RECALL_MESSAGE.code]: TipBubble,
  [MessageContentType.GROUP_OPERATION.code]: TipBubble,
  [MessageContentType.CALL_RECORD.code]: CallRecordBubble,
  [MessageContentType.LOCATION.code]: LocationBubble,
  [MessageContentType.LOCATION_SHARE.code]: TipBubble, // 实时共享信令:会话内提示行
};

const currentComponent = computed(() => componentMap[props.message?.messageContentType]);

const isSystem = computed(() => {
  const code = props.message?.messageContentType;
  return code === MessageContentType.TIP.code
    || code === MessageContentType.RECALL_MESSAGE.code
    || code === MessageContentType.GROUP_OPERATION.code;
});

const handleMoreMessage = () => emit("handleMoreMessage");

const handleSelectAvatar = async () => {
  const msg = message.value as any;
  if (msg.isOwner) {
    userInfo.value = userStore.userInfo;
  } else {
    userInfo.value = await friendStore.handleGetContactInfo(msg.fromId);
  }
};
</script>

<style lang="scss" scoped>
/* 多选模式：勾选框列 + 选择态整行可点 */
.msg__row--selecting {
  cursor: pointer;
}

.msg__row--selected {
  background: rgba(0, 0, 0, 0.045);
}

.msg__select {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 38px;
  width: 38px;
  height: 36px;
  padding: 0;
  margin-top: 20px;
  background: transparent;
  border: 0;
  cursor: pointer;

  &-dot {
    width: 16px;
    height: 16px;
    box-sizing: border-box;
    border: 2px solid #aeb4bb;
    border-radius: 50%;
    background: #fff;
    transition: background-color 0.16s ease, border-color 0.16s ease;
  }

  &--checked &-dot {
    position: relative;
    background: #07c160;
    border-color: #07c160;

    &::after {
      content: "";
      position: absolute;
      left: 4px;
      top: 1px;
      width: 4px;
      height: 8px;
      border: solid #fff;
      border-width: 0 2px 2px 0;
      transform: rotate(45deg);
    }
  }
}

// 基础变量（可扩展为全局变量）
$avatar-size: 40px;
$avatar-size-sm: 36px;
$gap: 12px;
$meta-padding-x: 6px;
$max-content-width: 70%;
$transition-fast: 0.2s;

.msg {
  min-height: 0;
  user-select: none;
  // 每条消息间距
  //margin: 6px 0;

  // 系统消息样式（居中）
  &--system {
    display: flex;
    justify-content: center;
    // padding: 6px 0;

    .msg__system-bubble {
      font-size: 12px;
      padding: 10px 16px;
      max-width: 70%;
      text-align: center;
      line-height: 1.5;
      // box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
      backdrop-filter: blur(6px);
      // border-radius: 12px;
    }
  }

  &__meta {
    width: 100%;
    display: grid;
    grid-template-rows: auto auto;
    justify-items: center;
    row-gap: 8px;
    padding: 6px $meta-padding-x 2px;
    box-sizing: border-box;
  }

  // ---------- 主行：checkbox + avatar + body ----------
  &__row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    padding: 10px 10px 20px 10px;
    transition:
      background-color $transition-fast ease,
      transform $transition-fast ease;
    gap: $gap;

    // &:hover {
    //   background-color: rgba(0, 0, 0, 0.02);
    //   border-radius: 8px;
    // }

    // 当为自己消息时使用修饰类
    //&--owner {
    // 通过子元素 .msg__content--owner 来推到右侧
    //}

    // 头像（左右两个变体）
    &>.msg__avatar {
      order: 1;
      flex: 0 0 $avatar-size;
      margin-top: 20px;
      border-radius: 6px;
      cursor: pointer;
      transition:
        transform $transition-fast ease,
        box-shadow $transition-fast ease;
      display: flex;
      justify-content: center;
      // box-shadow: 0 2px 4px rgba(0, 0, 0, 0.08);
      // border: 2px solid transparent;

      // &:hover {
      //   transform: scale(1.05);
      //   box-shadow: 0 4px 8px rgba(0, 0, 0, 0.12);
      //   border-color: var(--content-active-color, #409eff);
      // }

      &--left {
        order: 1;
      }

      &--right {
        order: 2;
      }
    }

    // 内容容器
    .msg__content {
      order: 1;
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-width: 0;
      // 限制内容宽度：总宽度减去头像和间距，避免与头像同排时换行
      max-width: calc(100% - #{$avatar-size} - #{$gap});

      &--owner {
        align-items: flex-end;
        margin-left: auto;
      }

      .msg__author {
        font-size: 12px;
        color: var(--content-message-font-color);
        margin-bottom: 4px;
        font-weight: 500;
        opacity: 0.85;
        letter-spacing: 0.3px;

        &--owner {
          text-align: right;
        }
      }

      .msg__bubble {
        position: relative;
        word-break: break-word;
        overflow-wrap: anywhere;
        min-width: 0;
      }

      // 气泡与发送态指示同排。本人消息整体靠右（父级 align-items: flex-end），
      // 指示器落在气泡左侧，与主流 IM 一致。
      .msg__bubble-row {
        display: flex;
        align-items: center;
        gap: 6px;
        max-width: 100%;
        min-width: 0;
      }

      .msg__status {
        flex: 0 0 auto;
        width: 16px;
        height: 16px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: transparent;

        &--sending {
          border: 1.5px solid var(--content-message-font-color, #909399);
          border-top-color: transparent;
          opacity: 0.6;
          animation: msg-status-spin 0.8s linear infinite;
        }

        &--failed {
          display: flex;
          align-items: center;
          justify-content: center;
          color: #fff;
          font-size: 12px;
          font-weight: 700;
          line-height: 1;
          cursor: pointer;
          background: var(--el-color-danger, #f56c6c);
        }
      }
    }
  }

  @keyframes msg-status-spin {
    to {
      transform: rotate(360deg);
    }
  }

  // 尊重系统「减少动态效果」偏好
  @media (prefers-reduced-motion: reduce) {
    .msg__status--sending {
      animation: none;
    }
  }

  // 响应式：窄屏时调整
  @media (max-width: 640px) {
    .msg__row {
      padding: 10px;
      gap: 8px;

      >.msg__avatar {
        width: $avatar-size-sm;
        height: $avatar-size-sm;
        flex: 0 0 $avatar-size-sm;
        margin: 0 8px;
        box-sizing: border-box;
      }

      .msg__content {
        max-width: calc(100% - #{$avatar-size-sm} - 8px);
      }
    }
  }

  /* more 按钮 */
  .msg__more {
    margin: 0;
    padding: 8px;
    color: var(--content-active-color, #539df3);
    background-color: transparent;
    font-size: 13px;
    cursor: pointer;
    display: flex;
    border: none;
    /* 去掉边框 */
    outline: none;
    /* 去掉轮廓 */
    user-select: none;
    transition: color 0.2s;
    transition:
      transform $transition-fast ease,
      box-shadow $transition-fast ease;

    // &:hover {
    //   color: #1890ff;
    //   background-color: rgba(64, 158, 255, 0.12);
    //   transform: translateY(-1px);
    //   box-shadow: 0 2px 8px rgba(64, 158, 255, 0.12);
    // }

    &:active {
      transform: translateY(0);
    }

    &:disabled {
      cursor: default;
      opacity: 0.62;
      transform: none;
    }
  }

  .msg__time {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    color: var(--content-message-font-color);
    opacity: 0.8;
    white-space: nowrap;
  }

  // 加载占位
  .msg__loading {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
    color: var(--content-message-font-color);
    opacity: 0.6;
    font-size: 12px;
    animation: pulse 1.5s ease-in-out infinite;
  }

  .msg__popover {
    // 用于 el-popover 的自定义类，按需调整
    border-radius: 8px;
  }
}

// pulse 动画
@keyframes pulse {
  0% {
    opacity: 0.6;
    transform: translateY(0);
  }

  50% {
    opacity: 0.9;
    transform: translateY(-2px);
  }

  100% {
    opacity: 0.6;
    transform: translateY(0);
  }
}
</style>
