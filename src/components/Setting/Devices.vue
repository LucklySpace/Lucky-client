<template>
  <div class="devices">
    <header class="devices__head">
      <span class="devices__title">{{ $t("pages.settings.devices.title") }}</span>
      <el-button link :loading="loading" @click="load">
        {{ $t("pages.settings.devices.refresh") }}
      </el-button>
    </header>

    <p class="devices__hint">{{ $t("pages.settings.devices.hint") }}</p>

    <el-empty v-if="!loading && !devices.length" :description="$t('pages.settings.devices.empty')" />

    <ul v-else class="devices__list">
      <li v-for="device in devices" :key="device.deviceGroup" class="device">
        <i :class="['iconfont', iconOf(device.deviceGroup)]" />
        <div class="device__main">
          <div class="device__name">
            {{ $t(deviceTypeLabelKey(device.deviceType)) }}
            <el-tag v-if="device.current" size="small" type="success">
              {{ $t("pages.settings.devices.current") }}
            </el-tag>
          </div>
          <div class="device__meta">
            {{ $t(deviceGroupLabelKey(device.deviceGroup)) }}
            <span v-if="loginAt(device.loginTime)"> · {{ loginAt(device.loginTime) }}</span>
          </div>
        </div>
        <!-- 本机不给踢：要退出本机用「退出登录」，避免在这里把自己踢下线 -->
        <el-button
          v-if="!device.current"
          link
          type="danger"
          :loading="kicking === device.deviceType"
          @click="confirmKick(device)"
        >
          {{ $t("pages.settings.devices.logout") }}
        </el-button>
      </li>
    </ul>
  </div>
</template>

<script lang="ts" setup>
  import { storeToRefs } from "pinia";
  import { type OnlineDevice, useDeviceStore } from "@/store/modules/device";
  import { deviceGroupLabelKey, deviceTypeLabelKey } from "@/utils/deviceType";
  import { ElMessage, ElMessageBox } from "element-plus";
  import { onMounted, ref } from "vue";
  import { useI18n } from "vue-i18n";
import { logger } from "@/hooks/useLogger";

  const { t } = useI18n();

  // 与会话列表横幅共用同一份 store：踢下线/实时刷新后两处一起更新，不会各显各的。
  // store 的 bindRealtime 已订阅 DEVICE_LIST_CHANGED（幂等，单例只绑一次），故此处不再重复监听。
  const deviceStore = useDeviceStore();
  const { devices, loading } = storeToRefs(deviceStore);
  const kicking = ref<string | null>(null);

  const iconOf = (group?: string) => {
    switch (String(group ?? "").toUpperCase()) {
      case "MOBILE":
        return "icon-shouji";
      case "DESKTOP":
        return "icon-diannao";
      default:
        return "icon-liulanqi";
    }
  };

  // loginTime 可能是数字或数字字符串（服务端为兼容 Redis 双读用 String 承载 epoch 毫秒）：
  // new Date("1752...") 会得到 Invalid Date，必须先 Number 化；非法值返回空串，模板据此不显示时间。
  const loginAt = (ts: number | string | null | undefined): string => {
    const ms = Number(ts);
    if (!ms || Number.isNaN(ms)) return "";
    return t("pages.settings.devices.loginAt", {
      time: new Date(ms).toLocaleString(undefined, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }),
    });
  };

  /** 拉在线设备并把失败反馈给用户（横幅静默失败，面板则明确提示）。 */
  const load = async () => {
    await deviceStore.load();
  };

  const confirmKick = async (device: OnlineDevice) => {
    try {
      await ElMessageBox.confirm(
        t("pages.settings.devices.confirmMessage", { name: t(deviceTypeLabelKey(device.deviceType)) }),
        t("pages.settings.devices.confirmTitle"),
        { type: "warning" }
      );
    } catch {
      return; // 用户取消
    }

    kicking.value = device.deviceType;
    try {
      await deviceStore.kick(device.deviceType);
      logger.info(`已踢下线设备 ${device.deviceType}`);
      // ElMessage.success(t("pages.settings.devices.logoutOk"));
    } catch {
      ElMessage.error(t("pages.settings.devices.logoutFailed"));
    } finally {
      kicking.value = null;
    }
  };

  // store 是单例，实时刷新由 bindRealtime 统一订阅；面板打开时补拉一次即可。
  onMounted(() => {
    deviceStore.bindRealtime();
    load();
  });
</script>

<style lang="scss" scoped>
  .devices {
    padding: 8px 4px;
  }

  .devices__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .devices__title {
    font-size: 16px;
    font-weight: 600;
  }

  .devices__hint {
    margin: 4px 0 16px;
    font-size: 12px;
    color: var(--content-message-font-color);
  }

  .devices__list {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .device {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 8px;
    border-bottom: 1px solid var(--border-color, #eee);

    .iconfont {
      font-size: 24px;
      color: #07c160;
    }
  }

  .device__main {
    flex: 1;
    min-width: 0;
  }

  .device__name {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 14px;
  }

  .device__meta {
    margin-top: 2px;
    font-size: 12px;
    color: var(--content-message-font-color);
  }
</style>
