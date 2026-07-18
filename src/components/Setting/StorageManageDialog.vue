<template>
  <el-dialog
    v-model="dialogVisible"
    :closeOnClickModal="false"
    style="height: 480px"
    title="存储空间"
    width="500px"
    @close="handleClose"
  >
    <div class="storage-container no-select">
      <!-- 存储空间概览 -->
      <div class="storage-overview">
        <div class="storage-title">{{ $t("pages.settings.general.storage.used") }}</div>
        <div class="storage-size">{{ formatBytes(info.used) }}</div>
        <div class="storage-desc">
          {{ $t("pages.settings.general.storage.description", { percent: info.usedPercent.toFixed(1) }) }}
        </div>

        <!-- 存储空间进度条（展示整块磁盘的已用 / 可用比例） -->
        <div class="storage-progress">
          <div class="progress-bar">
            <div :style="`width: ${info.diskUsedPercent.toFixed(1)}%`" class="used-space"></div>
            <div class="free-space"></div>
          </div>
          <div class="progress-legend">
            <div class="legend-item">
              <span class="legend-color used"></span>
              <span>{{ $t("pages.settings.general.storage.diskUsed") }}：{{ formatBytes(info.diskUsed) }}</span>
            </div>
            <div class="legend-item">
              <span class="legend-color free"></span>
              <span>{{ $t("pages.settings.general.storage.diskFree") }}：{{ formatBytes(info.diskFree) }}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- 存储明细 -->
      <div class="storage-details">
        <div class="details-title">{{ $t("pages.settings.general.storage.details") }}</div>

        <!-- 聊天数据 -->
        <div class="detail-item">
          <div class="item-header">
            <div class="item-info">
              <div class="item-title">{{ $t("pages.settings.general.storage.chat.title") }}</div>
              <div class="item-size">{{ info.details.data.formatted }}</div>
            </div>
            <el-button size="small" type="primary" :loading="chatClearing" @click="handleManageChat"
            >{{ $t("pages.settings.general.storage.chat.manage") }}
            </el-button>
          </div>
          <div class="item-desc">{{ $t("pages.settings.general.storage.chat.description") }}</div>
        </div>

        <!-- 缓存 -->
        <div class="detail-item">
          <div class="item-header">
            <div class="item-info">
              <div class="item-title">{{ $t("pages.settings.general.storage.cache.title") }}</div>
              <div class="item-size">{{ info.details.cache.formatted }}</div>
            </div>
            <el-button size="small" :loading="cacheClearing" @click="handleClearCache"> {{ $t("pages.settings.general.storage.cache.clean") }}</el-button>
          </div>
          <div class="item-desc">{{ $t("pages.settings.general.storage.cache.description") }}</div>
          <!-- 缓存上限（LRU 配额） -->
          <div class="cache-quota">
            <span class="quota-label">{{ $t("pages.settings.general.storage.cache.quotaLabel") }}</span>
            <el-input-number
              v-model="quotaGB"
              :min="0.1"
              :max="50"
              :step="0.5"
              :precision="1"
              size="small"
              controls-position="right"
              @change="applyQuota"
            />
            <span class="quota-unit">{{ $t("pages.settings.general.storage.cache.quotaUnit") }}</span>
          </div>
          <div class="item-desc quota-hint">{{ $t("pages.settings.general.storage.cache.quotaHint") }}</div>
        </div>

        <!-- 其他 -->
        <div class="detail-item">
          <div class="item-header">
            <div class="item-info">
              <div class="item-title">{{ $t("pages.settings.general.storage.other.title") }}</div>
              <div class="item-size">{{ info.details.other.formatted }}</div>
            </div>
          </div>
          <div class="item-desc">{{ $t("pages.settings.general.storage.other.description") }}</div>
        </div>
      </div>
    </div>
  </el-dialog>
</template>

<script lang="ts" setup>
  import { ref } from "vue";
  import { useStorageSpace } from "@/hooks/useStorageSpace";
  import { useLogger } from "@/hooks/useLogger";
  import { useMessageStore } from "@/store/modules/message";
  import { mediaCache } from "@/utils/mediaCache";
  import { ElMessage, ElMessageBox } from "element-plus";
  import { useI18n } from "vue-i18n";

  const { info, refresh, formatBytes } = useStorageSpace();
  const { t } = useI18n();
  const logger = useLogger();
  const messageStore = useMessageStore();

  const dialogVisible = ref(false);
  const cacheClearing = ref(false);
  const chatClearing = ref(false);
  // 缓存上限（GB），映射到引擎的 MB 配额
  const quotaGB = ref(1.5);

  /** 应用缓存上限：写入引擎（会触发一次 LRU 校验）。 */
  const applyQuota = () => {
    mediaCache.setQuotaMB(Math.round(quotaGB.value * 1024));
    ElMessage.success(t("pages.settings.general.storage.cache.quotaSaved"));
  };

  const handleClose = () => {
    dialogVisible.value = false;
  };

  /**
   * 管理（清空）聊天数据：清空本地全部聊天记录后刷新统计。
   */
  const handleManageChat = async () => {
    if (chatClearing.value) return;
    try {
      await ElMessageBox.confirm(
        t("pages.settings.general.storage.chat.confirm"),
        t("components.dialog.title.warning"),
        {
          confirmButtonText: t("components.dialog.buttons.confirm"),
          cancelButtonText: t("components.dialog.buttons.cancel"),
          type: "warning"
        }
      );
    } catch {
      return; // 用户取消
    }

    chatClearing.value = true;
    try {
      const ok = await messageStore.handleClearAllMessage();
      if (ok) {
        ElMessage.success(t("components.dialog.clearChat.success"));
        await refresh();
      } else {
        ElMessage.error(t("components.dialog.clearChat.failed"));
      }
    } catch (err) {
      logger.error("plugin", "清空聊天数据失败", err);
      ElMessage.error(t("components.dialog.clearChat.failed"));
    } finally {
      chatClearing.value = false;
    }
  };

  /**
   * 清理缓存：删除应用缓存目录下的全部条目（不影响数据库与聊天记录），随后刷新统计。
   */
  const handleClearCache = async () => {
    if (cacheClearing.value) return;
    try {
      await ElMessageBox.confirm(
        t("pages.settings.general.storage.cache.confirm"),
        t("components.dialog.title.warning"),
        {
          confirmButtonText: t("components.dialog.buttons.confirm"),
          cancelButtonText: t("components.dialog.buttons.cancel"),
          type: "warning"
        }
      );
    } catch {
      return; // 用户取消
    }

    cacheClearing.value = true;
    const loading = ElMessage({
      message: t("pages.settings.general.storage.cache.cleaning"),
      type: "info",
      duration: 0
    });
    try {
      // 只清当前登录用户的媒体缓存（文件 + 索引），不再全量爆破 appCacheDir、也不触及他人缓存
      await mediaCache.clear();
      ElMessage.success(t("pages.settings.general.storage.cache.cleanSuccess"));
      await refresh();
    } catch (err) {
      logger.error("plugin", "清理缓存失败", err);
      ElMessage.error(t("pages.settings.general.storage.cache.cleanFailed"));
    } finally {
      loading.close();
      cacheClearing.value = false;
    }
  };

  // 打开对话框的方法
  const showDialog = () => {
    dialogVisible.value = true;
    // 载入当前缓存上限（MB→GB，保留一位）
    quotaGB.value = Math.round((mediaCache.getQuotaMB() / 1024) * 10) / 10;
    // 每次打开时刷新，保证统计数据最新
    void refresh();
  };

  // 暴露方法给父组件
  defineExpose({
    showDialog
  });
</script>

<style lang="scss" scoped>
  ::v-deep(.el-dialog__body) {
    flex: 1;
    overflow-y: hidden !important;
    padding: 20px 0;
  }

  .storage-container {
    padding: 0px;
    padding-left: 20px;
    padding-right: 20px;
    

    .storage-overview {
      margin-bottom: 30px;

      .storage-title {
        font-size: 14px;
        color: var(--ui-text-regular);
        margin-bottom: 10px;
      }

      .storage-size {
        font-size: 24px;
        color: var(--ui-text-primary);
        margin-bottom: 5px;
      }

      .storage-desc {
        font-size: 12px;
        color: var(--ui-text-secondary);
        margin-bottom: 15px;
      }

      .storage-progress {
        .progress-bar {
          height: 20px;
          background-color: var(--ui-bg-muted);
          border-radius: 10px;
          overflow: hidden;
          display: flex;

          .used-space {
            background-color: var(--ui-color-primary);
            height: 100%;
          }

          .free-space {
            flex: 1;
            background-color: var(--ui-border-light);
          }
        }

        .progress-legend {
          display: flex;
          margin-top: 10px;
          font-size: 12px;
          color: var(--ui-text-secondary);

          .legend-item {
            display: flex;
            align-items: center;
            margin-right: 20px;

            .legend-color {
              width: 12px;
              height: 12px;
              margin-right: 5px;
              border-radius: 2px;

              &.used {
                background-color: var(--ui-color-primary);
              }

              &.free {
                background-color: var(--ui-border-light);
              }
            }
          }
        }
      }
    }

    .storage-details {
      .details-title {
        font-size: 14px;
        color: var(--ui-text-regular);
        margin-bottom: 15px;
        padding-bottom: 10px;
        border-bottom: 1px solid var(--ui-border-light);
      }

      .detail-item {
        margin-bottom: 20px;

        .item-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 5px;

          .item-info {
            display: flex;
            align-items: center;
            gap: 10px;

            .item-title {
              font-size: 14px;
              color: var(--ui-text-primary);
            }

            .item-size {
              font-size: 14px;
              color: var(--ui-text-regular);
            }
          }
        }

        .item-desc {
          font-size: 12px;
          color: var(--ui-text-secondary);
          line-height: 1.4;
        }
      }
    }
  }

  .cache-quota {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 10px;

    .quota-label {
      font-size: 13px;
      color: var(--ui-text-regular);
    }

    .quota-unit {
      font-size: 13px;
      color: var(--ui-text-secondary);
    }
  }

  .quota-hint {
    margin-top: 6px;
  }
</style>
