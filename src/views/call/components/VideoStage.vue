<template>
  <div class="stage" role="list" aria-label="视频画面">
    <!-- 只有自己：画面居中 + 一句等待提示（群通话靠群内呼叫加入，没有"复制房间号邀请"这回事） -->
    <div v-if="participants.length <= 1" class="stage__solo">
      <VideoTile v-if="self" :participant="self" :level="levelOf(self.userId)" :speaking="speakingOf(self.userId)"
        :screenShare="self.screenShareOn" :setRef="setRef" spotlight class="stage__solo-tile"
        @togglePin="onTogglePin" />
      <p class="stage__hint">等待其他人加入…</p>
    </div>

    <!--
      主讲人布局：大画面 + 缩略条。
      有人共享时，大画面放的是"他的屏幕"（screenShare），而他在缩略条里仍然是摄像头画面
      ——这是主流会议的做法，也避免摄像头和屏幕抢同一个 <video>。
    -->
    <div v-else-if="layout === 'speaker'" class="stage__speaker">
      <div class="stage__main">
        <VideoTile v-if="spotlight" :key="`main-${spotlight.userId}`" :participant="spotlight"
          :level="levelOf(spotlight.userId)" :speaking="speakingOf(spotlight.userId)"
          :pinned="pinnedId === spotlight.userId" :screenShare="spotlight.screenShareOn" spotlight :setRef="setRef"
          class="stage__main-tile" @togglePin="onTogglePin" />
      </div>
      <div class="stage__strip" role="list">
        <!-- 共享者本人也回到缩略条里（显示摄像头），否则共享时他的人就"消失"了 -->
        <VideoTile v-for="p in stripParticipants" :key="p.userId" :participant="p" :level="levelOf(p.userId)"
          :speaking="speakingOf(p.userId)" :pinned="pinnedId === p.userId" :setRef="setRef" class="stage__strip-tile"
          @togglePin="onTogglePin" />
      </div>
    </div>

    <!-- 网格布局：等分，自动按人数决定列数；共享者的格子显示共享内容 -->
    <div v-else class="stage__grid" :style="gridStyle">
      <VideoTile v-for="p in participants" :key="p.userId" :participant="p" :level="levelOf(p.userId)"
        :speaking="speakingOf(p.userId)" :pinned="pinnedId === p.userId" :screenShare="p.screenShareOn"
        :setRef="setRef" class="stage__grid-tile" @togglePin="onTogglePin" />
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed } from "vue";
import type { Participant } from "@/types/env";
import VideoTile from "./VideoTile.vue";
import type { MeetingLayout } from "@/views/call/services/useMeeting";

const props = defineProps<{
  participants: Participant[];
  currUserId: string;
  layout: MeetingLayout;
  pinnedId: string | null;
  spotlightId: string;
  levels: Map<string, number>;
  speaking: Map<string, boolean>;
  setRef?: (el: HTMLVideoElement | null, id: string, kind: "camera" | "screen") => void;
}>();

const emit = defineEmits<{ (e: "togglePin", userId: string): void }>();

const self = computed(() => props.participants.find(p => p.userId === props.currUserId) ?? null);
const spotlight = computed(
  () => props.participants.find(p => p.userId === props.spotlightId) ?? props.participants[0] ?? null
);
/**
 * 缩略条成员：除主画面之外的所有人。
 * 但主画面若放的是"某人的屏幕"，这个人自己要留在缩略条里（显示摄像头）——否则一开共享，
 * 共享者的人像就整个消失了。
 */
const stripParticipants = computed(() => {
  const main = spotlight.value;
  if (!main) return props.participants;
  if (main.screenShareOn) return props.participants;
  return props.participants.filter(p => p.userId !== main.userId);
});

/**
 * 网格列数：让画面尽量接近 16:9 且铺满，人数与列数的对应关系与主流会议一致
 * （1→1，2→2，3~4→2，5~9→3，10~16→4，更多→5）。
 */
const gridStyle = computed(() => {
  const n = props.participants.length;
  const columns = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : n <= 16 ? 4 : 5;
  const rows = Math.ceil(n / columns);
  return {
    gridTemplateColumns: `repeat(${columns}, 1fr)`,
    gridTemplateRows: `repeat(${rows}, 1fr)`
  };
});

function levelOf(userId: string) {
  return props.levels.get(userId) ?? 0;
}

function speakingOf(userId: string) {
  return props.speaking.get(userId) ?? false;
}

function onTogglePin(userId: string) {
  emit("togglePin", userId);
}
</script>

<style lang="scss" scoped>
.stage {
  height: 100%;
  min-height: 0;
  /* 底部留出控制栏的安全区，否则最后一排画面的名字条会被浮层压住 */
  padding: 12px 12px 92px;
  box-sizing: border-box;
}

/* ---------- 只有自己 ---------- */
.stage__solo {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
}

.stage__solo-tile {
  width: min(78%, 1000px);
  max-height: 100%;
  aspect-ratio: 16 / 9;
}

.stage__hint {
  margin: 0;
  color: #9aa0a6;
  font-size: 14px;
}

/* ---------- 网格 ---------- */
.stage__grid {
  height: 100%;
  display: grid;
  gap: 12px;
  place-content: center;
  place-items: center;
}

.stage__grid-tile {
  width: 100%;
  height: 100%;
  max-height: 100%;
  aspect-ratio: 16 / 9;
  /* 单元格窄时以宽度为准，高时以高度为准，保持画面不变形 */
  max-width: 100%;
  justify-self: center;
}

/* ---------- 主讲人 ---------- */
.stage__speaker {
  height: 100%;
  display: flex;
  gap: 12px;
  min-height: 0;
}

.stage__main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.stage__main-tile {
  width: 100%;
  height: 100%;
  max-height: 100%;
}

.stage__strip {
  flex: 0 0 208px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  padding-right: 2px;

  &::-webkit-scrollbar {
    width: 6px;
  }

  &::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.14);
    border-radius: 3px;
  }
}

.stage__strip-tile {
  flex: 0 0 auto;
  width: 100%;
  aspect-ratio: 16 / 9;
}

/* 窄屏：缩略条移到底部横向排列 */
@media (max-width: 900px) {
  .stage__speaker {
    flex-direction: column;
  }

  .stage__strip {
    flex: 0 0 108px;
    flex-direction: row;
    overflow-x: auto;
    overflow-y: hidden;
  }

  .stage__strip-tile {
    width: auto;
    height: 100%;
  }

  .stage__solo-tile {
    width: 100%;
  }
}
</style>
