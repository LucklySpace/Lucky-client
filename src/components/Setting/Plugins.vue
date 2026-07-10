<template>
  <div class="plugins-container">
    <!-- 顶部说明 -->
    <p class="plugins-hint">{{ $t("pages.settings.plugins.hint") }}</p>

    <!-- 插件列表 -->
    <div v-loading="loading" class="plugin-list">
      <el-empty v-if="!loading && displayPlugins.length === 0" :description="$t('pages.settings.plugins.empty')" />

      <article v-for="item in displayPlugins" :key="item.id" class="plugin-card">
        <header class="plugin-card__header">
          <div class="plugin-card__title-row">
            <a
v-if="item.link" class="plugin-card__title plugin-card__title--link" href="#"
              @click.prevent="openLink(item.link)">
              {{ item.title }}
            </a>
            <h3 v-else class="plugin-card__title">{{ item.title }}</h3>

            <el-tag :type="statusTagType(item.status)" effect="plain" size="small">
              {{ $t(`pages.settings.plugins.status.${item.status}`) }}
            </el-tag>
          </div>
        </header>

        <p class="plugin-card__desc">{{ item.description }}</p>
        <p v-if="item.functionDescription" class="plugin-card__func">
          {{ $t("pages.settings.plugins.extensionFunction") }}：{{ item.functionDescription }}
        </p>

        <footer class="plugin-card__actions">
          <template v-if="isInstalledLike(item.status)">
            <el-button
:loading="item.status === PluginStatus.Uninstalling" size="small" type="danger"
              @click="handleUninstall(item.id)">
              {{ $t("pages.settings.plugins.uninstall") }}
            </el-button>
            <el-button
:disabled="item.status === PluginStatus.Uninstalling" size="small"
              @click="handleForceInstall(item.id)">
              {{ $t("pages.settings.plugins.forceInstall") }}
            </el-button>
          </template>
          <el-button
v-else :loading="isBusyStatus(item.status)" size="small" type="primary"
            @click="handleInstall(item.id)">
            {{ $t("pages.settings.plugins.install") }}
          </el-button>
        </footer>
      </article>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { PLUGIN_LINKS } from "@/constants/plugin";
import { useLogger } from "@/hooks/useLogger";
import { initPluginService, usePluginService } from "@/hooks/usePluginService";
import { PluginStatus } from "@/types/plugin";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ElMessage } from "element-plus";
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";

const { t } = useI18n();
const logger = useLogger();
const {
  pluginList,
  pluginStatus,
  initializing,
  initialized,
  installPlugin,
  uninstallPlugin,
  refreshPluginStatus
} = usePluginService();

const loading = computed(() => initializing.value || !initialized.value);

/** 组装展示数据：合并静态元信息与运行时状态 */
const displayPlugins = computed(() =>
  pluginList.value.map(plugin => {
    const status = pluginStatus.value[plugin.id]?.status ?? PluginStatus.NotInstalled;
    const functionKey = `pages.settings.plugins.items.${plugin.id}.functionDescription`;
    const functionDescription = t(functionKey);
    return {
      id: plugin.id,
      link: PLUGIN_LINKS[plugin.id],
      title: t(`pages.settings.plugins.items.${plugin.id}.name`),
      description: t(`pages.settings.plugins.items.${plugin.id}.description`),
      functionDescription: functionDescription === functionKey ? "" : functionDescription,
      status
    };
  })
);

function statusTagType(status: PluginStatus): "success" | "info" | "warning" | "danger" {
  switch (status) {
    case PluginStatus.Installed:
      return "success";
    case PluginStatus.Downloading:
    case PluginStatus.Unzipping:
      return "warning";
    case PluginStatus.Uninstalling:
      return "danger";
    default:
      return "info";
  }
}

function isInstalledLike(status: PluginStatus): boolean {
  return status === PluginStatus.Installed || status === PluginStatus.Uninstalling;
}

function isBusyStatus(status: PluginStatus): boolean {
  return status === PluginStatus.Downloading || status === PluginStatus.Unzipping;
}

async function openLink(url: string): Promise<void> {
  await openUrl(url);
}

async function handleInstall(pluginId: string): Promise<void> {
  try {
    await installPlugin(pluginId);
    ElMessage.success(t("pages.settings.plugins.messages.installSuccess"));
  } catch (error) {
    ElMessage.error(t("pages.settings.plugins.messages.installFailed"));
    logger.error("plugin", "安装插件失败", error);
  }
}

async function handleForceInstall(pluginId: string): Promise<void> {
  try {
    await installPlugin(pluginId, true);
    ElMessage.success(t("pages.settings.plugins.messages.reinstallSuccess"));
  } catch (error) {
    ElMessage.error(t("pages.settings.plugins.messages.installFailed"));
    logger.error("plugin", "强制安装插件失败", error);
  }
}

async function handleUninstall(pluginId: string): Promise<void> {
  try {
    await uninstallPlugin(pluginId);
    ElMessage.success(t("pages.settings.plugins.messages.uninstallSuccess"));
  } catch (error) {
    ElMessage.error(t("pages.settings.plugins.messages.uninstallFailed"));
    logger.error("plugin", "卸载插件失败", error);
  }
}

onMounted(async () => {
  try {
    await initPluginService();
    await refreshPluginStatus();
  } catch {
    ElMessage.warning(t("pages.settings.plugins.messages.initFailed"));
  }
});
</script>

<style lang="scss" scoped>
.plugins-container {
  padding: 12px 20px 24px;
  max-width: 560px;
  margin: 0 auto;
}

.plugins-hint {
  margin: 0 0 16px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.plugin-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 120px;
}

.plugin-card {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  padding: 14px 16px;
  background: var(--el-fill-color-blank);
  transition: box-shadow 0.2s ease;

  &:hover {
    box-shadow: 0 2px 12px rgb(0 0 0 / 6%);
  }

  &__header {
    margin-bottom: 8px;
  }

  &__title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  &__title {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    color: var(--el-text-color-primary);

    &--link {
      color: var(--el-color-primary);
      text-decoration: none;

      &:hover {
        text-decoration: underline;
      }
    }
  }

  &__desc {
    margin: 0 0 6px;
    font-size: 13px;
    line-height: 1.55;
    color: var(--el-text-color-regular);
  }

  &__func {
    margin: 0 0 12px;
    font-size: 12px;
    color: var(--el-text-color-secondary);
  }

  &__actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
}
</style>
