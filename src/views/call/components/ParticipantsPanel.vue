<template>
  <div class="people">
    <!--
      原生 input + 内联 SVG 图标：
      - el-input 的前缀槽在这个深色浮层里会被全局样式带歪（渲染成白色方块）
      - type="search" 会被 WKWebView 强制套上系统外观（白底 + 清除按钮），所以用 type="text"
    -->
    <div class="people__search">
      <svg class="people__search-icon" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M7 1a6 6 0 104.47 10.03l3.25 3.25a.75.75 0 101.06-1.06l-3.25-3.25A6 6 0 007 1zM2.5 7a4.5 4.5 0 119 0 4.5 4.5 0 01-9 0z"
          fill="currentColor" />
      </svg>
      <input v-model="keyword" class="people__search-input" type="text" placeholder="搜索成员" aria-label="搜索成员" />
    </div>

    <ul class="people__list" role="list">
      <li v-for="p in filtered" :key="p.userId" class="person" role="listitem">
        <Avatar :avatar="p.avatar || ''" :name="p.name" :width="36" :borderRadius="8" class="person__avatar" />

        <div class="person__meta">
          <div class="person__name">
            <span class="person__text" :title="p.name">{{ p.name }}</span>
            <span v-if="p.isLocal" class="person__you">（我）</span>
            <span v-if="p.role === 'host'" class="person__tag">主持人</span>
          </div>
          <div class="person__sub">
            <span v-if="p.screenShareOn" class="person__sharing">正在共享屏幕</span>
            <span v-else-if="speaking.get(p.userId)" class="person__speaking">正在讲话</span>
            <span v-else-if="p.connectionState === 'reconnecting'" class="person__warn">重连中…</span>
            <span v-else class="person__idle">{{ p.cameraOn ? "摄像头已开" : "摄像头已关" }}</span>
          </div>
        </div>

        <div class="person__icons" aria-hidden="false">
          <el-icon :class="['person__icon', { 'person__icon--off': p.muted }]" :title="p.muted ? '已静音' : '麦克风已开'">
            <component :is="p.muted ? 'Mute' : 'Microphone'" />
          </el-icon>
          <el-icon :class="['person__icon', { 'person__icon--off': !p.cameraOn }]"
            :title="p.cameraOn ? '摄像头已开' : '摄像头已关'">
            <component :is="p.cameraOn ? 'VideoCamera' : 'VideoPause'" />
          </el-icon>
        </div>
      </li>

      <li v-if="filtered.length === 0" class="people__empty">没有匹配的成员</li>
    </ul>
  </div>
</template>

<script lang="ts" setup>
import { computed, ref } from "vue";
import type { Participant } from "@/types/env";
import Avatar from "@/components/Avatar/index.vue";

const props = defineProps<{
  participants: Participant[];
  speaking: Map<string, boolean>;
}>();

const keyword = ref("");

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) return props.participants;
  return props.participants.filter(p => p.name?.toLowerCase().includes(kw) || p.userId.includes(kw));
});
</script>

<style lang="scss" scoped>
.people {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.people__search {
  position: relative;
  display: flex;
  align-items: center;
  margin: 12px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.05);
  transition: border-color 140ms ease;

  &:focus-within {
    border-color: rgba(138, 180, 248, 0.6);
  }
}

.people__search-icon {
  flex: 0 0 auto;
  width: 15px;
  height: 15px;
  margin-left: 10px;
  color: #7c828a;
}

.people__search-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 36px;
  padding: 0 10px;
  /* 彻底关掉系统外观，否则 WKWebView 会画成白色输入框 */
  appearance: none;
  -webkit-appearance: none;
  border: none;
  outline: none;
  background: transparent;
  color: #e8eaed;
  font-family: inherit;
  font-size: 13px;

  &::placeholder {
    color: #7c828a;
  }
}

.people__list {
  flex: 1 1 auto;
  min-height: 0;
  margin: 0;
  padding: 6px;
  list-style: none;
  overflow-y: auto;

  &::-webkit-scrollbar {
    width: 6px;
  }

  &::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.14);
    border-radius: 3px;
  }
}

.person {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 10px;

  &:hover {
    background: rgba(255, 255, 255, 0.05);
  }
}

.person__meta {
  flex: 1 1 auto;
  min-width: 0;
}

.person__name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  color: #e8eaed;
}

.person__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.person__you {
  color: #9aa0a6;
  font-size: 12px;
}

.person__tag {
  flex: 0 0 auto;
  font-size: 11px;
  color: #cfe0ff;
  background: rgba(59, 130, 246, 0.2);
  border-radius: 999px;
  padding: 1px 7px;
}

.person__sub {
  margin-top: 2px;
  font-size: 12px;
  color: #7c828a;
}

.person__speaking {
  color: #34d399;
}

.person__sharing {
  color: #8ab4f8;
}

.person__warn {
  color: #fbbf24;
}

.person__icons {
  display: inline-flex;
  gap: 8px;
  color: #cfd3d8;
}

.person__icon {
  font-size: 15px;

  &--off {
    color: #ef4444;
  }
}

.people__empty {
  padding: 24px 12px;
  text-align: center;
  color: #7c828a;
  font-size: 13px;
}
</style>
