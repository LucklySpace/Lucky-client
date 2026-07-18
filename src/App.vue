<template>
  <el-config-provider :locale="locale">
    <router-view />
  </el-config-provider>
</template>

<script lang="ts" setup>
import { useSettingStore } from "@/store/modules/setting";
import { onBeforeUnmount, onMounted } from "vue";
// @ts-expect-error 第三方库缺少类型声明
import zhCn from "element-plus/dist/locale/zh-cn.mjs";
// @ts-expect-error 第三方库缺少类型声明
import en from "element-plus/dist/locale/en.mjs";

const settingStore = useSettingStore();

const locale = computed(() => (settingStore.language === "en-US" ? en : zhCn));
const selectableSelector = 'input, textarea, [contenteditable="true"], .allow-select';

//import zhCN from "element-plus/dist/locale/zh-cn";
// const locale = ref(zhCN);
// const transitionName = ref("fade"); // 默认动画效果

function Observer() {
  const images = document.querySelectorAll(".lazy-img");
  const observer = new IntersectionObserver(entries => {
    entries.forEach((item: any) => {
      if (item.isIntersecting) {
        item.target.src = item.target.dataset.origin; // 开始加载图片,把data-origin的值放到src
        observer.unobserve(item.target); // 停止监听已开始加载的图片
      }
    });
  });
  images.forEach(img => observer.observe(img));
}

function isSelectableElement(target: EventTarget | Node | null) {
  if (!target) return false;
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  return Boolean(element?.closest(selectableSelector));
}

function clearPageSelection() {
  const selection = window.getSelection?.();
  if (selection && selection.rangeCount > 0) {
    selection.removeAllRanges();
  }
}

function preventPageSelection(event: Event) {
  if (isSelectableElement(event.target)) return;
  event.preventDefault();
  clearPageSelection();
}

function clearSelectionOnPointerDown(event: Event) {
  if (isSelectableElement(event.target)) return;
  clearPageSelection();
}

function clearSelectionOutsideEditable() {
  const selection = window.getSelection?.();
  if (!selection || selection.rangeCount === 0) return;
  if (isSelectableElement(document.activeElement) || isSelectableElement(selection.anchorNode)) return;
  selection.removeAllRanges();
}

onMounted(async () => {
  useLogger().prettySuccess("app", "界面已挂载");
  Observer();
  document.addEventListener("selectstart", preventPageSelection, true);
  document.addEventListener("dragstart", preventPageSelection, true);
  document.addEventListener("pointerdown", clearSelectionOnPointerDown, true);
  document.addEventListener("selectionchange", clearSelectionOutsideEditable, true);

  //禁用页面右键菜单
  //document.addEventListener("contextmenu", e => e.preventDefault());
});

onBeforeUnmount(() => {
  document.removeEventListener("selectstart", preventPageSelection, true);
  document.removeEventListener("dragstart", preventPageSelection, true);
  document.removeEventListener("pointerdown", clearSelectionOnPointerDown, true);
  document.removeEventListener("selectionchange", clearSelectionOutsideEditable, true);
});
</script>

<style lang="scss">

// #app {
//   background-repeat: no-repeat;
//   background-size: 100% 100%;
//   position: fixed;
//   height: calc(100% - 2px);
//   width: calc(100% - 2px);
//   top: 0;
//   left: 0;
//   transition: all 0.9s ease;
//   border-radius: 8px;
//   background-color: var(--main-bg-color);
//   // box-shadow: 0px 0px 10px #172533 inset;
// }
html,
body,
#app {
  font-family: var(--font-family);
  height: 100%;
  width: 100%;
  max-width: 100vw;
  padding: 0;
  margin: 0;
  border-radius: var(--main-border-radius);
  background-repeat: no-repeat;
  background-color: var(--main-bg-color);

  // 锁死根容器双向滚动 + 禁止滚动链：消息列表未撑满时，滚轮不再把整页带跑
  overflow: hidden;
  overscroll-behavior: none;
}

// .el-header {
//   padding: 0px !important
// }
#app {
  font-family: Avenir, Helvetica, Arial, sans-serif;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  //color: #172533;
  overflow: hidden;
}

.el-main {
  flex: 1;
  width: auto;
  height: 100%;
  min-width: 0;
  min-height: 0;
  padding: 0px !important;
  overflow: hidden;
}

.el-container,
.el-header,
.el-main,
.el-aside,
.el-footer,
.el-row,
.el-col {
  min-width: 0;
  box-sizing: border-box;
}

button {
  cursor: pointer;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.5s;
}

.fade-enter,
.fade-leave-to {
  opacity: 0;
}
</style>
