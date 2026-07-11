<template>
  <div :style="containerStyle" aria-label="window controls" class="control-button" role="toolbar">
    <el-button
      v-for="(btn, index) in windowsButtons"
      :key="index"
      :class="`${btn.css} btn-w-${index}`"
      :disabled="btn.disabled"
      :style="btn.style"
      :title="btn.title"
      @click="btn.handle"
    >
      <i :class="btn.icon" class="iconfont"></i>
    </el-button>
  </div>
</template>

<script lang="ts" setup>
import { useSystemClose } from "@/hooks/useSystem";
import { getCurrentWindow } from "@tauri-apps/api/window";

const emit = defineEmits(["handleClose"]);
const appWindow = getCurrentWindow();
const { close } = useSystemClose(() => emit("handleClose"));

const props = defineProps({
  aboutVisible: { type: Boolean, default: true },
  maxVisible: { type: Boolean, default: true },
  minVisible: { type: Boolean, default: true },
  closeVisible: { type: Boolean, default: true }
});

const { maxVisible, minVisible, closeVisible } = toRefs(props);
const isMaximized = ref(false);

const windowsButtons = computed(() => [
  {
    title: "最小化",
    icon: "icon-zuixiaohua",
    style: { opacity: minVisible.value ? 1 : 0.5 },
    disabled: !minVisible.value,
    css: "control-el-button",
    handle: minHandle
  },
  {
    title: isMaximized.value ? "还原" : "最大化",
    icon: "icon-zuidahua-da",
    style: { opacity: maxVisible.value ? 1 : 0.5 },
    disabled: !maxVisible.value,
    css: "control-el-button",
    handle: maxHandle
  },
  {
    title: "关闭",
    icon: "icon-guanbi",
    style: { opacity: closeVisible.value ? 1 : 0.5 },
    disabled: !closeVisible.value,
    css: "control-el-button close",
    handle: closeHandle
  }
]);

async function minHandle() {
  await appWindow.minimize();
}

async function maxHandle() {
  await appWindow.toggleMaximize();
  isMaximized.value = await appWindow.isMaximized();
}

async function closeHandle() {
  await close();
}

onMounted(async () => {
  isMaximized.value = await appWindow.isMaximized();
});

const containerStyle = computed(() => ({
  position: "absolute",
  right: "-1px",
  zIndex: 2,
  pointerEvents: "auto"
})) as any;
</script>

<style lang="scss" scoped>
.control-button {
  position: absolute;
  width: 110px;
  height: 32px;
  z-index: 2;
  pointer-events: auto;
  box-sizing: border-box;

  .control-el-button {
    position: absolute;
    top: -1px;
    margin: 0;
    padding: 0;
    background: transparent;
    border: none;
    cursor: pointer;
    text-align: center;
    transition: background-color 0.2s ease, color 0.2s ease;

    &:hover {
      background-color: rgba(130, 129, 129, 0.12);
    }

    &.close:hover {
      background-color: #e8595b;
      color: #ffffff;
    }
  }

  .btn-w-0 {
    right: 72px;
    width: 35px;
    height: 35px;
  }

  .btn-w-1 {
    right: 36px;
    width: 35px;
    height: 35px;
  }

  .btn-w-2 {
    right: 0;
    width: 35px;
    height: 35px;
  }
}
</style>
