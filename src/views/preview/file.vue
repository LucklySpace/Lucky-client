<template>
  <div class="file-preview-page">
    <div class="preview-head" data-tauri-drag-region>
      <div class="file-name no-select" data-tauri-drag-region>{{ previewName }}</div>
    </div>
    <div class="preview-container" @wheel="onWheel">
      <div class="preview-zoom" :style="{ zoom }">
        <component
          :is="currentComponent"
          v-if="currentComponent && previewUrl"
          :src="previewUrl"
          class="preview-viewer"
          :class="{ 'is-markdown': ext === 'md' }"
          v-bind="componentProps"
          @error="errorHandler"
          @rendered="renderedHandler"
        />
        <div v-else class="preview-placeholder">
          {{ previewUrl ? `暂不支持预览 .${ext || "unknown"} 文件` : "正在准备文件预览" }}
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import MarkdownPreviw from "@/components/Markdown/index.vue";
import { useGlobalShortcut } from "@/hooks/useGlobalShortcut";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import VueOfficeDocx from "@vue-office/docx/lib/v3";
import "@vue-office/docx/lib/v3/index.css";
import VueOfficeExcel from "@vue-office/excel/lib/v3";
import "@vue-office/excel/lib/v3/index.css";
import VueOfficePdf from "@vue-office/pdf/lib/v3";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { Component } from "vue";
import { useRoute } from "vue-router";

const { addShortcut } = useGlobalShortcut();
const log = useLogger();
const route = useRoute();

const previewUrl = ref("");
const previewName = ref("");

// 缩放：Ctrl/Command + 滚轮，或 Ctrl/Command + 加/减/0（0 复位）
const zoom = ref(1);
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
const ZOOM_STEP = 0.1;
const setZoom = (value: number) => {
  zoom.value = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(value.toFixed(2))));
};
const onWheel = (e: WheelEvent) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  setZoom(zoom.value + (e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
};
const onZoomKeydown = (e: KeyboardEvent) => {
  if (!e.ctrlKey && !e.metaKey) return;
  if (e.key === "0") {
    e.preventDefault();
    setZoom(1);
  } else if (e.key === "=" || e.key === "+") {
    e.preventDefault();
    setZoom(zoom.value + ZOOM_STEP);
  } else if (e.key === "-" || e.key === "_") {
    e.preventDefault();
    setZoom(zoom.value - ZOOM_STEP);
  }
};

const ext = computed(() => {
  const source = previewName.value || previewUrl.value;
  const match = source.match(/\.([^.?#]+)(?:[?#]|$)/);
  return match ? match[1].toLowerCase() : "";
});

const componentMap: Record<string, Component> = {
  pdf: VueOfficePdf,
  docx: VueOfficeDocx,
  doc: VueOfficeDocx,
  xlsx: VueOfficeExcel,
  xls: VueOfficeExcel,
  md: MarkdownPreviw,
};

const currentComponent = computed(() => componentMap[ext.value]);

const componentProps = computed(() => {
  const baseStyle = { height: "100%", width: "100%" };
  if (ext.value === "xlsx" || ext.value === "xls") {
    return {
      options: {
        xls: ext.value === "xls",
        minColLength: 0,
        minRowLength: 0,
        widthOffset: 10,
        heightOffset: 10,
        beforeTransformData: (data: unknown) => data,
        transformData: (data: unknown) => data,
      },
      style: baseStyle,
      class: "excel-scrollable",
    };
  }
  return { style: baseStyle };
});

const renderedHandler = () => log.debug("preview", "文件渲染完成");
const errorHandler = () => log.warn("preview", "文件渲染失败");

const closePreview = async () => {
  await getCurrentWebviewWindow().hide();
};

const setPreviewPayload = (payload: { name?: string; url?: string } = {}) => {
  previewName.value = payload.name || "";
  previewUrl.value = payload.url || "";
  log.info("preview", "加载内置文件预览", { name: previewName.value, url: previewUrl.value });
};

const loadFromRoute = () => {
  const name = Array.isArray(route.query.name) ? route.query.name[0] : route.query.name;
  const url = Array.isArray(route.query.url) ? route.query.url[0] : route.query.url;
  setPreviewPayload({ name: name || "", url: url || "" });
};

const init = async () => {
  const unlisten = await listen("preview-file-load", (event: any) => {
    setPreviewPayload(event.payload || {});
  });

  onBeforeUnmount(() => unlisten());
  loadFromRoute();

  addShortcut({
    name: "esc",
    combination: "Esc",
    handler: () => {
      if (useWindowFocus()) {
        closePreview();
        log.debug("preview", "关闭文件预览窗口");
      }
    },
  });
};

onMounted(() => {
  init();
  window.addEventListener("keydown", onZoomKeydown);
});
onBeforeUnmount(() => window.removeEventListener("keydown", onZoomKeydown));
</script>

<style lang="scss" scoped>
:global(html),
:global(body),
:global(#app) {
  background: var(--ui-bg-surface, #fff) !important;
}

@mixin scroll-bar($width: 5px) {
  &::-webkit-scrollbar-track {
    border-radius: 10px;
    background-color: transparent;
  }

  &::-webkit-scrollbar {
    width: $width;
    height: 10px;
    background-color: transparent;
  }

  &::-webkit-scrollbar-thumb {
    border-radius: 10px;
    background-color: rgba(15, 23, 42, 0.18);
  }
}

.file-preview-page {
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: var(--ui-bg-surface, #fff);
}

.preview-head {
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 120px;
  border-bottom: 1px solid var(--ui-border-light, #edf0f3);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(16px);
  box-sizing: border-box;
}

.file-name {
  width: 100%;
  min-width: 0;
  max-width: 560px;
  overflow: hidden;
  color: var(--ui-text-secondary, #7a828e);
  font-size: 13px;
  line-height: 40px;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview-container {
  width: 100%;
  height: calc(100vh - 40px);
  box-sizing: border-box;
  overflow: auto;
  padding: 16px;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.98), rgba(248, 250, 252, 0.96)),
    var(--ui-bg-surface, #fff);
  @include scroll-bar();
}

// 缩放容器：以左上为原点整体缩放，配合父级 overflow:auto 自然产生滚动条
.preview-zoom {
  width: 100%;
  transform-origin: top left;
}

.preview-viewer {
  width: 100%;
  height: 100%;
}

// Markdown 收敛为居中的正常阅读宽度（Office 类预览仍保持全宽）
.preview-viewer.is-markdown {
  height: auto;
  max-width: 860px;
  margin: 0 auto;
}

.excel-scrollable {
  overflow: auto;
}

.preview-placeholder {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ui-text-secondary, #7a828e);
  font-size: 14px;
}
</style>
