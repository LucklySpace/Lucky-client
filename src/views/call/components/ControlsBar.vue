<template>
  <div class="controls" role="toolbar" aria-label="通话控制" @mouseenter="$emit('mouseenter')"
    @mouseleave="$emit('mouseleave')">
    <!-- 主开关：麦克风 / 摄像头 / 共享屏幕。关闭态用红色，与主流会议一致（一眼看出"我关了"） -->
    <el-tooltip :content="`${isMuted ? '打开麦克风' : '静音'}（${modKey} + D）`" placement="top" :show-after="300">
      <button :class="['btn', { 'btn--off': isMuted }]" type="button" :aria-pressed="isMuted"
        :aria-label="isMuted ? '打开麦克风' : '静音'" @click="$emit('toggleMute')">
        <el-icon>
          <component :is="isMuted ? 'Mute' : 'Microphone'" />
        </el-icon>
      </button>
    </el-tooltip>

    <!-- 摄像头与屏幕共享互斥：共享期间禁用，避免两路视频同时推 -->
    <el-tooltip :content="cameraTip" placement="top" :show-after="300">
      <button :class="['btn', { 'btn--off': isVideoOff, 'btn--disabled': isScreenSharing }]" type="button"
        :aria-pressed="isVideoOff" :disabled="isScreenSharing" :aria-label="isVideoOff ? '开启摄像头' : '关闭摄像头'"
        @click="$emit('toggleVideo')">
        <el-icon>
          <component :is="isVideoOff ? 'VideoPause' : 'VideoCamera'" />
        </el-icon>
      </button>
    </el-tooltip>

    <el-tooltip :content="`${isScreenSharing ? '停止共享' : '共享屏幕'}（${modKey} + Shift + S）`" placement="top"
      :show-after="300">
      <button :class="['btn', { 'btn--on': isScreenSharing }]" type="button" :aria-pressed="isScreenSharing"
        :aria-label="isScreenSharing ? '停止共享' : '共享屏幕'" @click="$emit('toggleScreen')">
        <el-icon>
          <Monitor />
        </el-icon>
      </button>
    </el-tooltip>

    <span class="controls__sep" aria-hidden="true"></span>

    <!-- 面板：聊天（带未读）/ 成员 -->
    <el-tooltip content="聊天" placement="top" :show-after="300">
      <button :class="['btn', 'btn--ghost', { 'btn--active': activePanel === 'chat' }]" type="button" aria-label="聊天"
        :aria-pressed="activePanel === 'chat'" @click="$emit('openPanel', 'chat')">
        <el-icon>
          <ChatDotRound />
        </el-icon>
        <span v-if="unreadCount > 0" class="btn__badge">{{ unreadCount > 99 ? "99+" : unreadCount }}</span>
      </button>
    </el-tooltip>

    <el-tooltip content="参会成员" placement="top" :show-after="300">
      <button :class="['btn', 'btn--ghost', { 'btn--active': activePanel === 'people' }]" type="button"
        aria-label="参会成员" :aria-pressed="activePanel === 'people'" @click="$emit('openPanel', 'people')">
        <el-icon>
          <User />
        </el-icon>
      </button>
    </el-tooltip>

    <el-tooltip :content="isFullscreen ? '退出全屏' : '全屏'" placement="top" :show-after="300">
      <button class="btn btn--ghost" type="button" :aria-label="isFullscreen ? '退出全屏' : '全屏'"
        @click="$emit('toggleFullscreen')">
        <el-icon>
          <component :is="isFullscreen ? 'Aim' : 'FullScreen'" />
        </el-icon>
      </button>
    </el-tooltip>

    <span class="controls__sep" aria-hidden="true"></span>

    <el-tooltip content="离开会议" placement="top" :show-after="300">
      <button class="btn btn--hangup" type="button" aria-label="离开会议" @click="$emit('hangUp')">
        <el-icon>
          <PhoneFilled />
        </el-icon>
      </button>
    </el-tooltip>
  </div>
</template>

<script lang="ts" setup>
import { computed } from "vue";
import type { MeetingPanel } from "@/views/call/services/useMeeting";

const props = defineProps<{
  isMuted: boolean;
  isVideoOff: boolean;
  isScreenSharing: boolean;
  isFullscreen: boolean;
  activePanel: MeetingPanel;
  unreadCount: number;
}>();

defineEmits<{
  (e: "mouseenter"): void;
  (e: "mouseleave"): void;
  (e: "toggleMute"): void;
  (e: "toggleVideo"): void;
  (e: "toggleScreen"): void;
  (e: "toggleFullscreen"): void;
  (e: "openPanel", panel: Exclude<MeetingPanel, null>): void;
  (e: "hangUp"): void;
}>();

/** 快捷键提示按平台显示，免得 Mac 用户看到 Ctrl。 */
const modKey = computed(() => (navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl"));

const cameraTip = computed(() => {
  if (props.isScreenSharing) return "共享屏幕时无法开启摄像头";
  return `${props.isVideoOff ? "开启摄像头" : "关闭摄像头"}（${modKey.value} + E）`;
});
</script>

<style lang="scss" scoped>
.controls {
  position: absolute;
  left: 50%;
  bottom: 20px;
  transform: translateX(-50%);
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 999px;
  background: rgba(28, 30, 35, 0.86);
  border: 1px solid rgba(255, 255, 255, 0.08);
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
}

.controls__sep {
  width: 1px;
  height: 24px;
  background: rgba(255, 255, 255, 0.1);
}

.btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 46px;
  border: none;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.1);
  color: #e8eaed;
  font-size: 20px;
  cursor: pointer;
  transition: background 140ms ease, transform 140ms ease, color 140ms ease;

  &:hover {
    background: rgba(255, 255, 255, 0.18);
  }

  &:active {
    transform: scale(0.96);
  }

  &:focus-visible {
    outline: 2px solid #8ab4f8;
    outline-offset: 2px;
  }

  &--disabled,
  &:disabled {
    opacity: 0.4;
    cursor: not-allowed;

    &:hover {
      background: rgba(255, 255, 255, 0.1);
    }
  }

  /* 关闭态（静音 / 摄像头关）——红底，最醒目 */
  &--off {
    background: #ef4444;
    color: #fff;

    &:hover {
      background: #f05252;
    }
  }

  /* 启用态（正在共享） */
  &--on {
    background: #3b82f6;
    color: #fff;

    &:hover {
      background: #4b8df8;
    }
  }

  /* 次级按钮（面板/全屏）：弱化，避免和主开关抢视觉 */
  &--ghost {
    background: transparent;
    color: #cfd3d8;

    &:hover {
      background: rgba(255, 255, 255, 0.1);
    }
  }

  &--active {
    background: rgba(138, 180, 248, 0.18);
    color: #8ab4f8;
  }

  &--hangup {
    width: 60px;
    border-radius: 999px;
    background: #ef4444;
    color: #fff;

    &:hover {
      background: #f05252;
    }
  }
}

.btn__badge {
  position: absolute;
  top: -2px;
  right: -2px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: #ef4444;
  color: #fff;
  font-size: 11px;
  line-height: 18px;
  text-align: center;
  box-sizing: border-box;
}

@media (max-width: 640px) {
  .controls {
    gap: 6px;
    padding: 8px 10px;
  }

  .btn {
    width: 40px;
    height: 40px;
    font-size: 18px;
  }

  .btn--hangup {
    width: 52px;
  }
}
</style>
