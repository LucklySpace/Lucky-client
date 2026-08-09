<template>
  <div class="setting-container">
    <!-- 版本号 -->
    <div class="form-row">
      <div :title="$t('pages.settings.about.version')" class="row-label">
        {{ $t("pages.settings.about.version") }}
      </div>
      <div class="row-control">{{ version }}</div>
    </div>

    <!-- 检查更新按钮 -->
    <div class="form-row">
      <div class="row-label">&nbsp;</div>
      <div class="row-control">
        <el-button type="primary" :loading="checking" :disabled="checking || installing" @click="handleCheckUpdate">
          {{ $t("pages.settings.about.checkUpdate") }}
        </el-button>
      </div>
    </div>

    <!-- 查看帮助按钮 -->
    <div class="form-row">
      <div :title="$t('pages.settings.about.help')" class="row-label">
        {{ $t("pages.settings.about.help") }}
      </div>
      <div class="row-control">
        <el-button @click="handleViewHelp">
          {{ $t("pages.settings.about.viewHelp") }}
        </el-button>
      </div>
    </div>

    <!-- 更新信息弹窗 -->
    <el-dialog
      :modelValue="showUpdateDialog"
      :title="$t('pages.settings.about.update.title')"
      width="450px"
      @close="showUpdateDialog = false"
    >
      <div v-if="updateInfo">
        <p>
          <strong>{{ $t("pages.settings.about.update.newVersion") }}:</strong> {{ updateInfo.version }}
        </p>
        <p>
          <strong>{{ $t("pages.settings.about.update.releaseDate") }}:</strong> {{ updateInfo.date ? formatDate(new Date(updateInfo.date), "yyyy-MM-dd") : "--" }}
        </p>
        <p>
          <strong>{{ $t("pages.settings.about.update.releaseNotes") }}:</strong>
        </p>
        <p class="update-notes">{{ updateInfo.body }}</p>
      </div>
      <template #footer>
<span  class="dialog-footer">
        <el-button @click="showUpdateDialog = false">
          {{ $t("common.actions.cancel") }}
        </el-button>
        <el-button type="primary" :loading="installing" :disabled="installing" @click="handleDownloadUpdate">
          {{ $t("pages.settings.about.update.download") }}
        </el-button>
      </span>
</template>
    </el-dialog>
  </div>
</template>

<script lang="ts" setup>
  import { useUpdate } from "@/hooks/useUpdate";
import { useLogger } from "@/hooks/useLogger";
import { formatDate } from "@/utils/Date";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ElMessage } from "element-plus";
import { ref } from "vue";
import { useI18n } from "vue-i18n";

  const { t } = useI18n();
  const logger = useLogger();
  const appVersion = await getVersion();

  // 当前应用版本
  const version = ref(appVersion);
  // 从 hook 中获取检查、下载和更新信息
  const { checkForUpdates, downloadAndInstall, updateInfo, checking, installing } = useUpdate();

  // 控制弹窗显示
  const showUpdateDialog = ref(false);

  /**
   * 处理检查更新按钮点击
   */
  const handleCheckUpdate = async () => {
    ElMessage.info(t("pages.settings.about.update.checking"));
    const result = await checkForUpdates();
    if (result === "available" && updateInfo.value) {
      // 有可用更新，打开弹窗
      showUpdateDialog.value = true;
    } else if (result === "latest") {
      ElMessage.success(t("pages.settings.about.update.noUpdate"));
    } else {
      ElMessage.error(t("pages.settings.about.update.checkFailed"));
    }
  };

  /**
   * 处理下载更新并重启
   */
  const handleDownloadUpdate = async () => {
    if (!updateInfo.value) return;
    ElMessage.info(t("pages.settings.about.update.downloading"));
    try {
      await downloadAndInstall(true);
    } catch {
      ElMessage.error(t("pages.settings.about.update.installFailed"));
    }
  };

  /**
   * 查看帮助：使用系统默认浏览器打开帮助页（Tauri webview 内 window.open 无效）。
   */
  const handleViewHelp = async () => {
    try {
      await openUrl(t("pages.settings.about.helpUrl"));
    } catch (err) {
      logger.error("plugin", "打开帮助页失败", err);
    }
  };
</script>

<style lang="scss" scoped>
  .setting-container {
    border-radius: 8px;
    padding: 8px 20px;
    max-width: 400px;
    margin: 20px auto;
  }
  .form-row {
    display: flex;
    justify-content: space-between;
    align-items: center;

    &.footer-row {
      border-bottom: none;
      justify-content: space-between;
      padding-bottom: 8px;
    }
  }
  .update-notes {
    white-space: pre-wrap;
    line-height: 1.6;
  }
</style>
