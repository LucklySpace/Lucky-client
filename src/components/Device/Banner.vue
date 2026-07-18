<template>
  <!-- 常驻会话列表上方、不随列表滚动：它是账号级状态，滚走了反而不易察觉。
       仅当本机之外还有端在线时出现（对齐微信）。 -->
  <div v-if="deviceStore.otherDeviceCount > 0" class="device-banner" @click="openDevices">
    <i class="iconfont icon-diannao device-banner__icon" />
    <span class="device-banner__text">
      {{ $t("pages.settings.devices.bannerOthers", { count: deviceStore.otherDeviceCount }) }}
    </span>
    <i class="iconfont icon-right device-banner__arrow" />
  </div>
</template>

<script lang="ts" setup>
  import { Events } from "@/constants";
  import { globalEventBus } from "@/hooks/useEventBus";
  import { useDeviceStore } from "@/store/modules/device";
  import { onMounted } from "vue";

  const deviceStore = useDeviceStore();

  // 会话页在登录后挂载，故这里首拉即覆盖「启动时已登录」；后续某端上/下线由 bindRealtime 实时刷新。
  onMounted(() => {
    deviceStore.bindRealtime();
    deviceStore.load();
  });

  const openDevices = () => {
    globalEventBus.emit(Events.OPEN_SETTINGS, "devices");
  };
</script>

<style lang="scss" scoped>
  .device-banner {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 16px;
    cursor: pointer;
    border-bottom: 1px solid var(--border-color, #ececec);
    background: var(--left-list-bg, transparent);

    &:hover {
      background: var(--left-list-item-hover-bg, rgba(0, 0, 0, 0.03));
    }
  }

  .device-banner__icon {
    font-size: 18px;
    color: var(--content-message-font-color);
  }

  .device-banner__text {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    color: var(--content-message-font-color);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .device-banner__arrow {
    font-size: 12px;
    color: var(--content-message-font-color);
    opacity: 0.6;
  }
</style>
