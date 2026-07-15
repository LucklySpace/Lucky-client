<template>
  <div
    :class="['tile', { 'tile--speaking': speaking && !screenShare, 'tile--pinned': pinned, 'tile--spotlight': spotlight }]"
    :aria-label="`${displayName}${participant.isLocal ? '（我）' : ''}`" role="listitem"
    @dblclick="$emit('togglePin', participant.userId)">
    <!-- 视频：摄像头关闭时仍保留元素（避免重挂流），只是用占位层盖住。
         ref 用模板 ref + 生命周期登记，**不能用内联函数 ref**：内联箭头每次 patch 都是新函数，
         Vue 会 old(null) → new(el) 重跑一遍；而音量条每 120ms 就会让本组件重渲染，
         于是 srcObject 每 120ms 被重设一次，画面持续闪烁。 -->
    <video
      ref="videoEl" :muted="participant.isLocal"
      :class="[
        'tile__video',
        { 'tile__video--mirrored': mirrored, 'tile__video--contain': fitContain }
      ]" autoplay playsinline controlslist="nodownload noremoteplayback"></video>

    <!-- 摄像头关闭：头像占位（主流会议的做法，避免一片黑/灰）。
         用 SVG 而不是定宽头像组件：viewBox 让它随画面等比缩放，大画面/缩略格都不用单独调尺寸。 -->
    <div v-if="!hasVideo" class="tile__placeholder">
      <svg class="tile__avatar" viewBox="0 0 100 100" role="img" :aria-label="`${displayName} 的头像`">
        <defs>
          <clipPath :id="clipId">
            <circle cx="50" cy="50" r="50" />
          </clipPath>
        </defs>
        <circle cx="50" cy="50" r="50" :fill="avatarColor" />
        <image v-if="avatarSrc" :href="avatarSrc" x="0" y="0" width="100" height="100"
          preserveAspectRatio="xMidYMid slice" :clip-path="`url(#${clipId})`" />
        <text v-else x="50" y="50" text-anchor="middle" dominant-baseline="central" font-size="40" fill="#fff">
          {{ initial }}
        </text>
      </svg>
    </div>

    <!-- 顶部右侧：置顶按钮（hover 出现） -->
    <button class="tile__pin" type="button" :aria-label="pinned ? '取消置顶' : '置顶'" :title="pinned ? '取消置顶' : '置顶'"
      @click.stop="$emit('togglePin', participant.userId)">
      <el-icon>
        <component :is="pinned ? 'Close' : 'Paperclip'" />
      </el-icon>
    </button>

    <!-- 底部信息条：名字 + 状态 -->
    <div class="tile__bar">
      <span class="tile__badges">
        <span v-if="participant.muted" class="tile__icon tile__icon--muted" title="已静音" aria-label="已静音">
          <el-icon>
            <Mute />
          </el-icon>
        </span>
        <!-- 未静音时用音量条表达"在说话"，比一个静态图标信息量大 -->
        <span v-else class="tile__meter" aria-hidden="true">
          <i :style="{ transform: `scaleY(${meterScale(0)})` }"></i>
          <i :style="{ transform: `scaleY(${meterScale(1)})` }"></i>
          <i :style="{ transform: `scaleY(${meterScale(2)})` }"></i>
        </span>
        <span v-if="participant.screenShareOn" class="tile__icon" title="正在共享屏幕" aria-label="正在共享屏幕">
          <el-icon>
            <Monitor />
          </el-icon>
        </span>
      </span>

      <span class="tile__name" :title="displayName">
        {{ displayName }}<span v-if="participant.isLocal" class="tile__you">（我）</span>
      </span>

      <span v-if="participant.role === 'host'" class="tile__host">主持人</span>
    </div>

    <!-- 连接异常：不遮挡画面，只给一个轻提示 -->
    <div v-if="participant.connectionState === 'reconnecting'" class="tile__state" role="status">
      <el-icon class="is-loading">
        <Loading />
      </el-icon>
      重连中…
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import type { Participant } from "@/types/env";
import { useAvatar } from "@/hooks/useImageCache";

const props = withDefaults(
  defineProps<{
    participant: Participant;
    /** 该参与者的音量 0~1，用于底部音量条 */
    level?: number;
    /** 是否正在说话（外框高亮） */
    speaking?: boolean;
    pinned?: boolean;
    /** 是否为主讲人大画面（尺寸更大，头像也更大） */
    spotlight?: boolean;
    /** 本格显示的是该成员的屏幕共享（而不是他的摄像头）：走屏幕流，且不镜像、不裁剪 */
    screenShare?: boolean;
    setRef?: (el: HTMLVideoElement | null, id: string, kind: "camera" | "screen") => void;
  }>(),
  { level: 0, speaking: false, pinned: false, spotlight: false, screenShare: false }
);

defineEmits<{ (e: "togglePin", userId: string): void }>();

const videoEl = ref<HTMLVideoElement | null>(null);

/** 本格取哪一路画面：屏幕共享格取屏幕流，其余取摄像头流。 */
const kind = computed<"camera" | "screen">(() => (props.screenShare ? "screen" : "camera"));

/** 只在挂载/卸载、以及所属参与者/画面用途变化时登记 video 元素——不随每次重渲染反复登记。 */
onMounted(() => props.setRef?.(videoEl.value, props.participant.userId, kind.value));
onBeforeUnmount(() => props.setRef?.(null, props.participant.userId, kind.value));
watch(
  () => [props.participant.userId, kind.value] as const,
  ([nextId, nextKind], [prevId, prevKind]) => {
    if (prevId) props.setRef?.(null, prevId, prevKind);
    props.setRef?.(videoEl.value, nextId, nextKind);
  }
);

const displayName = computed(() => props.participant.name || `用户-${props.participant.userId}`);

/** 有画面：屏幕格看屏幕流（SRS 没有独立屏幕流，回退看主流），摄像头格看摄像头开没开且拿到流。 */
const hasVideo = computed(() => {
  if (props.screenShare) {
    return !!(props.participant.screenStream ?? props.participant.stream);
  }
  return props.participant.cameraOn && !!props.participant.stream;
});

/** 本地摄像头预览镜像（"照镜子"直觉）；屏幕共享绝不能镜像，否则上面的字全是反的。 */
const mirrored = computed(() => props.participant.isLocal && !props.screenShare);

/**
 * 主画面与屏幕共享必须完整显示（contain），否则 16:9 的画面被塞进任意比例的容器里会被裁掉边缘
 * ——共享屏幕时甚至会裁掉半个屏幕。网格里的小格子才用 cover 填满，避免出现大片黑边。
 */
const fitContain = computed(() => props.spotlight || props.screenShare);

/** SVG clipPath 的 id 必须全局唯一，否则多个 tile 会互相顶掉裁剪。 */
const clipId = `tile-clip-${useId()}`;

/** 头像地址走统一的媒体缓存解析（与 Avatar 组件同一口径），而不是直接用裸 URL。 */
const { avatarSrc } = useAvatar(() => props.participant.avatar);

const initial = computed(() => displayName.value.trim().charAt(0).toUpperCase() || "?");

/** 头像底色按 userId 稳定生成：同一个人每次进会都是同一个颜色。 */
const AVATAR_COLORS = ["#3b82f6", "#8b5cf6", "#ec4899", "#f59e0b", "#10b981", "#06b6d4", "#ef4444"];
const avatarColor = computed(() => {
  const id = props.participant.userId ?? "";
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
});

/** 三格音量条：按音量依次点亮，中间那格最灵敏。 */
function meterScale(index: number) {
  const level = props.level ?? 0;
  const thresholds = [0.12, 0.3, 0.55];
  const filled = Math.max(0, Math.min(1, (level - thresholds[index]) / 0.25));
  return 0.25 + filled * 0.75;
}
</script>

<style lang="scss" scoped>
.tile {
  position: relative;
  overflow: hidden;
  border-radius: 12px;
  background: #22242a;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.4);
  outline: 2px solid transparent;
  transition: outline-color 140ms ease, box-shadow 140ms ease;

  &--speaking {
    outline-color: #3b82f6;
    box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.35), 0 8px 24px rgba(59, 130, 246, 0.18);
  }

  &--pinned .tile__pin {
    opacity: 1;
  }

  &:hover .tile__pin {
    opacity: 1;
  }
}

.tile__video {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
  background: #16171a;

  /* 主画面/共享屏幕：完整显示不裁剪 */
  &--contain {
    object-fit: contain;
  }

  /* 本地预览镜像，符合用户对"照镜子"的直觉；共享屏幕不镜像 */
  &--mirrored {
    transform: scaleX(-1);
  }
}

.tile__placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: radial-gradient(circle at 50% 40%, #32353d 0%, #24262c 70%);
}

/* 相对画面等比：小格子里是小头像，大画面里是大头像，永不溢出 */
.tile__avatar {
  width: min(30%, 132px);
  height: auto;
  aspect-ratio: 1;
  font-weight: 600;
  font-family: inherit;
}

.tile__pin {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 8px;
  background: rgba(16, 17, 20, 0.66);
  color: #e8eaed;
  cursor: pointer;
  opacity: 0;
  backdrop-filter: blur(6px);
  transition: opacity 140ms ease, background 140ms ease;

  &:hover {
    background: rgba(16, 17, 20, 0.88);
  }
}

.tile__bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 20px 12px 10px;
  background: linear-gradient(180deg, transparent, rgba(0, 0, 0, 0.62));
  pointer-events: none;
}

.tile__badges {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}

.tile__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.45);
  color: #e8eaed;
  font-size: 13px;

  &--muted {
    background: rgba(239, 68, 68, 0.9);
    color: #fff;
  }
}

/* 三格音量条 */
.tile__meter {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 22px;
  padding: 0 5px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.45);

  i {
    width: 3px;
    height: 12px;
    border-radius: 2px;
    background: #34d399;
    transform-origin: center;
    transition: transform 110ms linear;
  }
}

.tile__name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  color: #f1f3f4;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tile__you {
  color: #9aa0a6;
}

.tile__host {
  flex: 0 0 auto;
  font-size: 11px;
  color: #cfe0ff;
  background: rgba(59, 130, 246, 0.22);
  border: 1px solid rgba(59, 130, 246, 0.4);
  border-radius: 999px;
  padding: 1px 8px;
}

.tile__state {
  position: absolute;
  top: 8px;
  left: 8px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  color: #fde68a;
  background: rgba(16, 17, 20, 0.72);
  backdrop-filter: blur(6px);
}
</style>
