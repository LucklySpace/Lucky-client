<template>
  <el-dialog
    :closeOnClickModal="false"
    :modelValue="visible"
    :title="title"
    class="setting-dialog no-select"
    destroyOnClose
    style="height: 70%"
    width="65%"
    @close="emitClose"
  >
    <el-tabs class="tabs" tabPosition="left">
      <el-tab-pane v-for="tab in tabs" :key="tab.name" :label="tab.label" lazy>
        <Suspense>
          <template #default>
            <component :is="tab.component" />
          </template>
          <template #fallback>
            <el-empty description="description" />
          </template>
        </Suspense>
      </el-tab-pane>
    </el-tabs>
  </el-dialog>
</template>

<script lang="ts" setup>
  import Profile from "@/components/Setting/Profile.vue";
  import { defineAsyncComponent } from "vue";
  import { useI18n } from "vue-i18n";

  const emit = defineEmits(["handleClose"]);
  const { t } = useI18n();

  // Props & Emits
  defineProps<{
    visible: boolean;
    title: string;
  }>();

  // 关闭时向外发出 close 事件，并同步 v-model
  function emitClose() {
    emit("handleClose");
  }

  // 异步面板：组件定义提到模块级（稳定引用），避免在 computed 里重建导致重挂载。
  // 配合 el-tab-pane 的 lazy：仅当前激活 tab 渲染，其余 tab 的 chunk 点到才加载 → 打开无一次性 7 个 import 的闪烁。
  const Notification = defineAsyncComponent(() => import("@/components/Setting/Notification.vue"));
  const Theme = defineAsyncComponent(() => import("@/components/Setting/Theme.vue"));
  const General = defineAsyncComponent(() => import("@/components/Setting/General.vue"));
  const FileManagement = defineAsyncComponent(() => import("@/components/Setting/FileManagement.vue"));
  const Shortcut = defineAsyncComponent(() => import("@/components/Setting/Shortcut.vue"));
  const Plugins = defineAsyncComponent(() => import("@/components/Setting/Plugins.vue"));
  const About = defineAsyncComponent(() => import("@/components/Setting/About.vue"));

  // Tab 配置：name 用作 key，label 随 i18n 语言响应，component 为稳定的面板引用。
  const tabs = computed(() => [
    { name: "profile", label: t("pages.settings.tabs.profile"), component: Profile },
    { name: "notification", label: t("pages.settings.tabs.notification"), component: Notification },
    { name: "theme", label: t("pages.settings.tabs.theme"), component: Theme },
    { name: "general", label: t("pages.settings.tabs.general"), component: General },
    { name: "fileManagement", label: t("pages.settings.tabs.file"), component: FileManagement },
    { name: "shortcut", label: t("pages.settings.tabs.shortcut"), component: Shortcut },
    { name: "plugins", label: t("pages.settings.tabs.plugins"), component: Plugins },
    { name: "about", label: t("pages.settings.tabs.about"), component: About }
  ]);
</script>

<style lang="scss" scoped>
</style>
