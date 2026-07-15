<template>
  <header class="header" data-tauri-drag-region>
    <!-- 左：连接状态（房间号=群 ID，对用户没有意义，不展示） -->
    <div class="header__left" data-tauri-drag-region>
      <span class="header__dot" :class="`header__dot--${state}`" :title="stateText" aria-hidden="true"></span>
      <span class="header__state">{{ stateText }}</span>
    </div>

    <!-- 中：通话时长 -->
    <div class="header__center" data-tauri-drag-region>
      <el-icon class="header__clock">
        <Timer />
      </el-icon>
      <time class="header__elapsed">{{ elapsedLabel }}</time>
    </div>

    <!-- 右：布局切换 + 人数 + 窗口按钮 -->
    <div class="header__right">
      <el-tooltip :content="layout === 'grid' ? '切换为主讲人视图' : '切换为网格视图'" placement="bottom" :show-after="400">
        <button class="header__btn" type="button" :aria-label="layout === 'grid' ? '主讲人视图' : '网格视图'"
          @click="$emit('toggleLayout')">
          <el-icon>
            <component :is="layout === 'grid' ? 'Platform' : 'Grid'" />
          </el-icon>
        </button>
      </el-tooltip>

      <el-tooltip content="参会成员" placement="bottom" :show-after="400">
        <button class="header__btn header__btn--count" type="button" :aria-label="`参会成员 ${count} 人`"
          @click="$emit('openPeople')">
          <el-icon>
            <User />
          </el-icon>
          <span>{{ count }}</span>
        </button>
      </el-tooltip>

      <System v-if="!isMac" class="header__system" @handleClose="$emit('hangUp')" />
    </div>
  </header>
</template>

<script lang="ts" setup>
import { computed } from "vue";
import System from "@/components/System/index.vue";
import type { MeetingLayout } from "@/views/call/services/useMeeting";

const props = defineProps<{
  elapsedLabel: string;
  count: number;
  layout: MeetingLayout;
  connectionState: "connecting" | "connected" | "reconnecting" | "disconnected";
  isMac: boolean;
}>();

defineEmits<{
  (e: "toggleLayout"): void;
  (e: "openPeople"): void;
  (e: "hangUp"): void;
}>();

const state = computed(() => props.connectionState);
const stateText = computed(
  () =>
    ({
      connecting: "连接中",
      connected: "已连接",
      reconnecting: "重连中",
      disconnected: "已断开"
    })[props.connectionState]
);
</script>

<style lang="scss" scoped>
.header {
  position: relative;
  z-index: 20;
  height: 52px;
  flex: 0 0 52px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 12px;
  background: rgba(16, 17, 20, 0.92);
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  color: #e8eaed;
  user-select: none;
}

.header__left,
.header__right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 0;
}

.header__right {
  justify-content: flex-end;
}

.header__center {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #9aa0a6;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.header__clock {
  font-size: 14px;
}

.header__elapsed {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.header__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #9aa0a6;
  flex: 0 0 auto;

  &--connected {
    background: #34d399;
  }

  &--connecting,
  &--reconnecting {
    background: #fbbf24;
    animation: pulse 1.4s ease-in-out infinite;
  }

  &--disconnected {
    background: #ef4444;
  }
}

@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }

  50% {
    opacity: 0.35;
  }
}

.header__state {
  font-size: 12px;
  color: #9aa0a6;
}

.header__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 32px;
  height: 32px;
  padding: 0 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #cfd3d8;
  font-size: 13px;
  cursor: pointer;
  transition: background 140ms ease;

  &:hover {
    background: rgba(255, 255, 255, 0.09);
  }

  &--count {
    font-variant-numeric: tabular-nums;
  }
}

.header__system {
  margin-left: 4px;
}
</style>
