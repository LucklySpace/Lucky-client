<template>
  <div class="setting-container">
    <!-- 语言选择行 -->
    <div class="form-row">
      <div :title="$t('pages.settings.general.language.title')" class="row-label">{{ $t("pages.settings.general.language.title") }}</div>
      <div class="row-control">
        <el-select 
          v-model="locale" 
          :placeholder="$t('pages.settings.general.language.select')" 
          @change="onChangeLocale(locale)"
        >
          <el-option 
            v-for="item in languageOptions" 
            :key="item.locale" 
            :label="item.name" 
            :value="item.locale" 
          />
        </el-select>
        <!-- <el-button 
          type="primary" 
          :icon="Download" 
          circle 
          :title="$t('pages.settings.general.language.downloadMore')"
          @click="handleOpenLanguageDownload"
        /> -->
      </div>
    </div>

    <!-- 关闭主窗口行为行 -->
    <div class="form-row">
      <div :title="$t('pages.settings.general.closeAction.title')" class="row-label">
        {{ $t("pages.settings.general.closeAction.title") }}
      </div>
      <div class="row-control">
        <el-select v-model="closeAction">
          <el-option :label="$t('pages.settings.general.closeAction.options.ask')" value="ask" />
          <el-option :label="$t('pages.settings.general.closeAction.options.minimize')" value="minimize" />
          <el-option :label="$t('pages.settings.general.closeAction.options.exit')" value="exit" />
        </el-select>
      </div>
    </div>

    <!-- 清空聊天记录行 -->
    <div class="form-row">
      <div :title="$t('pages.settings.general.chatLog.title')" class="row-label">{{ $t("pages.settings.general.chatLog.title") }}</div>
      <div class="row-control">
        <el-button type="danger" :loading="clearing" @click="handleClearChat">
          <el-icon v-if="!clearing">
            <Delete />
          </el-icon>
          {{ $t("pages.settings.general.chatLog.clear") }}
        </el-button>
      </div>
    </div>

    <!-- 存储管理行 -->
    <div class="form-row">
      <!-- 如果这一行 label 需要留空，也可直接用 &nbsp; 占位 -->
      <div class="row-label">{{ $t("pages.settings.general.storage.details") }}</div>
      <div class="row-control">
        <el-button type="primary" @click="handleStorageManage">
          <el-icon>
            <Folder />
          </el-icon>
          {{ $t("pages.settings.general.storage.title") }}
        </el-button>
      </div>
    </div>

    <StorageManageDialog ref="storageDialogRef" />
    <LanguageDownload ref="languageDownloadRef" />
  </div>
</template>

<script lang="ts" setup>
  import { ref, onMounted } from "vue";
  import { Delete, Folder } from "@element-plus/icons-vue";
  import { ElMessage, ElMessageBox } from "element-plus";
  import { useLogger } from "@/hooks/useLogger";
  import { useI18n } from "@/i18n";
  import { useI18n as vueI18n } from "vue-i18n";
  import { useMessageStore } from "@/store/modules/message";
  import { useSettingStore } from "@/store/modules/setting";
  import StorageManageDialog from "./StorageManageDialog.vue";
  import LanguageDownload from "./LanguageDownload.vue";

  // 引入 Hook
  const { locale, languageOptions, setLocale, loadLocaleOptions } = useI18n();
  const { t } = vueI18n();
  const logger = useLogger();
  const messageStore = useMessageStore();
  const settingStore = useSettingStore();

  /**
   * 关闭主窗口的行为：询问 / 最小化到托盘 / 退出。
   *
   * 这个偏好一直有实现（`useSystem.handleMainClose`），但只在**首次关窗的弹框**里被写死一次
   * ——用户当时点了「退出程序」，之后就再也不问、也没有任何地方能改回来。这里把它暴露出来。
   *
   * 不用解构 store：`close` 是基本类型，`const { close } = useSettingStore()` 会拿到快照、
   * 丢掉响应性，改了不会写回 store。
   */
  const closeAction = computed({
    get: () => settingStore.close,
    set: v => (settingStore.close = v)
  });

  /** 清空聊天记录进行中标志，避免重复触发 */
  const clearing = ref(false);

  const storageDialogRef = ref();
  const languageDownloadRef = ref();

  /**
   * 切换语言
   */
  async function onChangeLocale(lang: string) {
    await setLocale(lang);
  }

  /**
   * 清空聊天记录：清空本地全部单聊/群聊消息（含全文索引）并重置会话预览。
   */
  const handleClearChat = async () => {
    if (clearing.value) return;
    try {
      await ElMessageBox.confirm(t("components.dialog.clearChat.confirm"), t("components.dialog.title.warning"), {
        confirmButtonText: t("components.dialog.buttons.confirm"),
        cancelButtonText: t("components.dialog.buttons.cancel"),
        type: "warning"
      });
    } catch {
      // 用户取消
      return;
    }

    clearing.value = true;
    const loading = ElMessage({ message: t("components.dialog.clearChat.clearing"), type: "info", duration: 0 });
    try {
      const ok = await messageStore.handleClearAllMessage();
      if (ok) {
        ElMessage.success(t("components.dialog.clearChat.success"));
      } else {
        ElMessage.error(t("components.dialog.clearChat.failed"));
      }
    } catch (err) {
      logger.error("plugin", "清空聊天记录失败", err);
      ElMessage.error(t("components.dialog.clearChat.failed"));
    } finally {
      loading.close();
      clearing.value = false;
    }
  };

  /**
   * 存储空间管理
   */
  const handleStorageManage = () => {
    storageDialogRef.value?.showDialog();
  };

  onMounted(() => {
    loadLocaleOptions();
  });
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
    align-items: center;
    justify-content: space-between;

    &.footer-row {
      border-bottom: none;
      padding-bottom: 8px;
    }
  }
  .row-label {
    font-size: 14px;
    color: var(--ui-text-primary);
    font-weight: 500;
  }

  .row-control {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    flex-grow: 1;
  }

  .row-control ::v-deep(.el-select) {
    width: 200px;
  }

  .row-control .el-button.is-circle {
    width: 32px;
    height: 32px;
    padding: 0;
  }
</style>
