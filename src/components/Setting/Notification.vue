<template>
  <div class="notification-container">
    <el-form labelWidth="0">
      <!-- 通知声音提示 -->
      <el-form-item class="label-item">
        <span class="notification-label">{{ $t("pages.settings.notification.title") }}</span>
      </el-form-item>

      <!-- 新消息通知声音 -->
      <el-form-item class="switch-item">
        <div class="switch-label">{{ $t("pages.settings.notification.newMessage") }}</div>
        <el-switch v-model="message" />
      </el-form-item>

      <!-- 语音/视频通话通知声音 -->
      <el-form-item class="switch-item">
        <div class="switch-label">{{ $t("pages.settings.notification.call") }}</div>
        <el-switch v-model="media" />
      </el-form-item>

      <!-- 桌面通知弹窗 -->
      <el-form-item class="switch-item">
        <div class="switch-label">{{ $t("pages.settings.notification.popup") }}</div>
        <el-switch v-model="popup" />
      </el-form-item>
    </el-form>
  </div>
</template>

<script lang="ts" setup>
  import { useSettingStore } from "@/store/modules/setting";

  const { notification } = useSettingStore();

  // 直接映射到 Store 的 notification 段
  const message = computed({
    get: () => notification.message,
    set: v => (notification.message = v)
  });
  const media = computed({
    get: () => notification.media,
    set: v => (notification.media = v)
  });
  const popup = computed({
    // 老用户持久化里可能无该字段(undefined)，默认视为开启
    get: () => notification.popup !== false,
    set: v => (notification.popup = v)
  });

</script>

<style lang="scss" scoped>
  .notification-container {
    border-radius: 8px;
    padding: 8px 20px;
    max-width: 400px;
    margin: 20px auto;

    .notification-label {
      color: var(--ui-text-secondary);
      font-size: 13px;
      display: inline-block;
      margin-bottom: 8px;
    }

    .label-item {
      margin-left: 0 !important;

      :deep(.el-form-item__content) {
        margin-left: 0 !important;
      }
    }

    .switch-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 0;

      .switch-label {
        flex: 1;
        font-size: 14px;
        color: var(--ui-text-regular);
      }
    }

    :deep(.el-form-item) {
      margin-bottom: 5px;
    }
  }
</style>
