<template>
  <div class="media-preview-page">
    <div class="media-previewer-head" data-tauri-drag-region></div>
    <div class="media-previewer" @mousemove="resetControls" @mousedown="resetControls">
      <div ref="mediaContainer" class="media-container" @wheel.prevent="handleWheel">
        <video v-if="isVideo" ref="videoRef" :src="mediaUrl" controls />
        <img
          v-else
          ref="imageRef"
          :src="mediaUrl"
          :style="transformStyle"
          class="lazy-img preview-image"
          draggable="false"
          @load="resetImageState"
          @mousedown="startDrag"
        />
        <!-- 缩放倍率指示器 -->
        <div v-if="showZoomIndicator" class="zoom-indicator">{{ (scale * 100).toFixed(0) }}%</div>
      </div>

      <!-- 会话图片前后翻阅 -->
      <button
        v-show="showNav"
        type="button"
        class="nav-btn nav-prev"
        :disabled="!hasPrev"
        aria-label="上一张"
        @mousedown.stop
        @click.stop="prev"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
      <button
        v-show="showNav"
        type="button"
        class="nav-btn nav-next"
        :disabled="!hasNext"
        aria-label="下一张"
        @mousedown.stop
        @click.stop="next"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
      <div v-show="showNav" class="media-counter">{{ index + 1 }} / {{ total }}</div>

      <div v-show="!isVideo && isControlVisible" class="media-controls">
        <button type="button" class="control-btn" :disabled="isMaxScale" aria-label="放大" @mousedown.stop @click.stop="zoomIn">
          <i class="iconfont icon-fangda1"></i>
        </button>
        <button type="button" class="control-btn" :disabled="isMinScale" aria-label="缩小" @mousedown.stop @click.stop="zoomOut">
          <i class="iconfont icon-suoxiao"></i>
        </button>
        <button type="button" class="control-btn" aria-label="复位" @mousedown.stop @click.stop="resetImageState">
          <i class="iconfont icon-juzhong"></i>
        </button>
        <button type="button" class="control-btn" aria-label="向左旋转" @mousedown.stop @click.stop="rotateLeft">
          <i class="iconfont icon-zuoxuanzhuan"></i>
        </button>
        <button type="button" class="control-btn" aria-label="向右旋转" @mousedown.stop @click.stop="rotateRight">
          <i class="iconfont icon-youxuanzhuan"></i>
        </button>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { useGlobalShortcut } from "@/hooks/useGlobalShortcut";
import type { MediaPreviewItem, MediaPreviewPayload } from "@/windows/preview";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { useImagePreviewControls } from "./useImagePreviewControls";

const { addShortcut } = useGlobalShortcut();
const log = useLogger();
//import { StoresEnum } from "@/constants";

const videoRef = ref();
const imageRef = ref();
const mediaContainer = ref();

// 画廊状态：整组媒体 + 当前索引，支持会话图片前后翻阅
const items = ref<MediaPreviewItem[]>([]);
const index = ref(0);
const current = computed(() => items.value[index.value] ?? null);
const mediaUrl = computed(() => current.value?.url ?? "");
const isVideo = computed(() => current.value?.type === "video");
const total = computed(() => items.value.length);
const hasPrev = computed(() => index.value > 0);
const hasNext = computed(() => index.value < total.value - 1);
const showNav = computed(() => total.value > 1);

const isControlVisible = ref(true);
let hideControlsTimer: ReturnType<typeof setTimeout> | null = null;

// ZOOMIN = 放大上限（maxScale），ZOOMOUT = 缩小下限（minScale）。
// 切勿写反：若 minScale >= maxScale，scale=1 会同时命中 isMin/isMaxScale 使放大缩小按钮双双禁用。
const maxScale = ref<number>(Number(import.meta.env.VITE_APP_PREVIEW_IMAGE_ZOOMIN) || 5);
const minScale = ref<number>(Number(import.meta.env.VITE_APP_PREVIEW_IMAGE_ZOOMOUT) || 0.5);
// 步进
const zoomStep = ref<number>(Number(import.meta.env.VITE_APP_PREVIEW_IMAGE_STEP) || 0.1);

const {
  scale,
  isMinScale,
  isMaxScale,
  transformStyle,
  zoomIn: applyZoomIn,
  zoomOut: applyZoomOut,
  rotateLeft,
  rotateRight,
  startDrag: beginImageDrag,
  moveDrag,
  endDrag,
  reset: resetPreviewImage
} = useImagePreviewControls({
  minScale: minScale.value,
  maxScale: maxScale.value,
  zoomStep: zoomStep.value
});

// 是否显示缩放指示器及其定时器
const showZoomIndicator = ref(false);
let zoomIndicatorTimer: ReturnType<typeof setTimeout> | null = null;

// 移动图片的函数
const moveImg = (event: MouseEvent) => {
  moveDrag(event.clientX, event.clientY);
};

// 开始拖动的函数
const startDrag = (event: MouseEvent) => {
  event.preventDefault();
  event.stopPropagation();
  if (event.button !== 0) return; // 鼠标左键
  beginImageDrag(event.clientX, event.clientY);
  window.addEventListener("mousemove", moveImg);
  window.addEventListener("mouseup", finishDrag, { once: true });
};

// 结束拖动的函数
const finishDrag = () => {
  endDrag();
  window.removeEventListener("mousemove", moveImg);
};

// 放大
const zoomIn = () => {
  if (applyZoomIn()) showZoomOverlay();
};

// 缩小
const zoomOut = () => {
  if (applyZoomOut()) showZoomOverlay();
};

// 显示指示器并在 800ms 后隐藏
function showZoomOverlay() {
  showZoomIndicator.value = true;
  if (zoomIndicatorTimer) clearTimeout(zoomIndicatorTimer);
  zoomIndicatorTimer = setTimeout(() => {
    showZoomIndicator.value = false;
    zoomIndicatorTimer = null;
  }, 800);
}

// 居中图片并恢复到原始状态
const resetImageState = () => {
  resetPreviewImage();
  window.removeEventListener("mousemove", moveImg);
};

// 切换到指定索引：暂停旧视频、复位图片变换、必要时播放新视频
const goTo = (target: number) => {
  if (total.value <= 1) return;
  const clamped = Math.min(Math.max(0, target), total.value - 1);
  if (clamped === index.value) return;
  if (isVideo.value) videoRef.value?.pause?.();
  index.value = clamped;
  resetImageState();
  resetControls();
  nextTick(() => {
    if (isVideo.value) videoRef.value?.play?.();
  });
};
const prev = () => goTo(index.value - 1);
const next = () => goTo(index.value + 1);

const onNavKeydown = (e: KeyboardEvent) => {
  if (total.value <= 1) return;
  if (e.key === "ArrowLeft") {
    e.preventDefault();
    prev();
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    next();
  }
};

// 滚轮缩放
const handleWheel = (event: WheelEvent) => {
  resetControls();
  if (event.deltaY < 0) {
    zoomIn();
  } else {
    zoomOut();
  }
};

const resetControls = () => {
  isControlVisible.value = true;
  if (hideControlsTimer) clearTimeout(hideControlsTimer);
  hideControlsTimer = setTimeout(() => {
    isControlVisible.value = false;
    hideControlsTimer = null;
  }, 3000);
};

// 更新媒体容器尺寸
const updateMediaContainerSize = () => {
  if (mediaContainer.value) {
    mediaContainer.value.style.width = window.innerWidth + "px";
    mediaContainer.value.style.height = window.innerHeight - 40 + "px";
  }
};

const applyPayload = (payload?: MediaPreviewPayload) => {
  const list = Array.isArray(payload?.items) ? payload.items.filter(it => it && it.url) : [];
  items.value = list;
  index.value = list.length ? Math.min(Math.max(0, Math.trunc(payload!.index) || 0), list.length - 1) : 0;
  log.info("preview", "加载预览媒体", { total: list.length, index: index.value });
  resetImageState();
  resetControls();
  nextTick(() => {
    if (isVideo.value) videoRef.value?.play?.();
  });
};

const init = async () => {
  const unlisten = await listen("preview-media-load", (event: any) => {
    applyPayload(event.payload as MediaPreviewPayload);
  });

  onBeforeUnmount(() => unlisten());
  // 页面挂载完成后主动拉取：父窗口的持久监听会回发「当前最新」负载（消除竞态）
  emit("preview-media-ready", {});
};

const handleClose = () => {
  if (isVideo.value) {
    videoRef.value?.pause?.();
  }
};

const closePreview = async () => {
  handleClose();
  await getCurrentWebviewWindow().hide();
};

let closeUnlisten: (() => void) | undefined;

onMounted(() => {
  init();
  updateMediaContainerSize();
  window.addEventListener("resize", updateMediaContainerSize);
  window.addEventListener("keydown", onNavKeydown);
  resetControls();

  addShortcut({
    name: "esc",
    combination: "Esc",
    handler: () => {
      if (useWindowFocus()) {
        closePreview();
        log.debug("preview", "关闭预览弹窗");
      }
    }
  });

  // 原生装饰后由系统关闭按钮触发：关闭前暂停视频（替代原自定义 System @handleClose）
  getCurrentWebviewWindow()
    .onCloseRequested(() => handleClose())
    .then(un => (closeUnlisten = un));
});

onBeforeUnmount(() => {
  window.removeEventListener("resize", updateMediaContainerSize);
  window.removeEventListener("keydown", onNavKeydown);
  window.removeEventListener("mousemove", moveImg);
  if (hideControlsTimer) clearTimeout(hideControlsTimer);
  if (zoomIndicatorTimer) clearTimeout(zoomIndicatorTimer);
  closeUnlisten?.();
});
</script>

<style lang="scss" scoped>
:global(html),
:global(body),
:global(#app) {
  background: var(--ui-bg-surface, #fff) !important;
}

.media-preview-page {
  width: 100vw;
  height: 100vh;
  box-sizing: border-box;
  overflow: hidden;
  border: none;
  border-radius: 0;
  background: var(--ui-bg-surface, #fff);
}

.media-previewer-head {
  height: 40px;
  position: relative;
  display: flex;
  align-items: center;
  padding: 0 16px 0 76px;
  border-bottom: 1px solid var(--ui-border-light, #edf0f3);
  border-radius: 0;
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(16px);
}

.media-previewer {
  width: 100%;
  height: calc(100vh - 40px);
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.98), rgba(248, 250, 252, 0.96)),
    var(--ui-bg-surface, #fff);
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  overflow: hidden;
}

.media-container {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.media-container video,
.media-container img {
  position: absolute;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

.preview-image {
  left: 50%;
  top: 50%;
  cursor: grab;
  user-select: none;
  transition: transform 0.12s ease;

  &:active {
    cursor: grabbing;
  }
}

// 两侧翻页按钮
.nav-btn {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 44px;
  height: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--ui-border-light, #edf0f3);
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(16px);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16);
  color: var(--ui-text-regular, #4e5969);
  cursor: pointer;
  transition: color 0.15s ease, background-color 0.15s ease, opacity 0.15s ease;
  z-index: 2;

  svg {
    width: 22px;
    height: 22px;
  }

  &:hover {
    color: var(--content-active-color, #409eff);
    background: rgba(255, 255, 255, 1);
  }

  &:disabled {
    opacity: 0.35;
    cursor: default;
    color: var(--ui-text-placeholder, #c4cad3);
    background: rgba(255, 255, 255, 0.7);
  }
}

.nav-prev {
  left: 20px;
}

.nav-next {
  right: 20px;
}

// 当前序号指示
.media-counter {
  position: absolute;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  padding: 4px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid var(--ui-border-light, #edf0f3);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.1);
  color: var(--ui-text-regular, #4e5969);
  font-size: 13px;
  font-weight: 500;
  pointer-events: none;
  user-select: none;
  z-index: 2;
}

.media-controls {
  position: absolute;
  bottom: 22px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  gap: 6px;
  padding: 8px;
  border-radius: var(--ui-radius-md, 8px);
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(16px);
  border: 1px solid var(--ui-border-light, #edf0f3);
  box-shadow: 0 16px 40px rgba(15, 23, 42, 0.16);
}

.control-btn {
  width: 34px;
  height: 34px;
  border-radius: var(--ui-radius-sm, 6px);
  border: none;
  background: transparent;
  color: var(--ui-text-secondary, #7a828e);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: color 0.15s ease, background-color 0.15s ease;
}

.control-btn:hover {
  color: var(--content-active-color, #409eff);
  background: rgba(64, 158, 255, 0.1);
}

.control-btn:active {
  background: rgba(64, 158, 255, 0.16);
}

.control-btn:disabled {
  color: var(--ui-text-placeholder, #c4cad3);
  background: transparent;
  cursor: default;
}

.control-btn:disabled:hover,
.control-btn:disabled:active {
  color: var(--ui-text-placeholder, #c4cad3);
  background: transparent;
}

.control-btn .iconfont {
  font-size: 19px;
  font-weight: 400;
}

.el-button {
  margin: 0 5px;
}

//全屏按钮
video::-webkit-media-controls-fullscreen-button {
  display: none;
}

/* 缩放倍率指示器 */
.zoom-indicator {
  position: absolute;
  top: 18px;
  left: 18px;
  background: rgba(255, 255, 255, 0.92);
  color: var(--ui-text-regular, #4e5969);
  padding: 5px 10px;
  border: 1px solid var(--ui-border-light, #edf0f3);
  border-radius: var(--ui-radius-sm, 6px);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.1);
  font-size: 13px;
  font-weight: 500;
  pointer-events: none;
  transition: opacity 0.2s;
  user-select: none;
}
</style>
