import api from "@/api/index";
import { Events, StoresEnum } from "@/constants";
import { globalEventBus } from "@/hooks/useEventBus";
import { resolveDeviceType } from "@/utils/deviceType";
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { useUserStore } from "./user";

export interface OnlineDevice {
  deviceGroup: string;
  deviceType: string;
  loginTime?: number | null;
  current?: boolean;
}

/**
 * 「已登录设备」的单一数据源，供会话列表顶部横幅与设置面板共用。
 *
 * 列的是**此刻还连着的端**（服务端读在线注册表），不是历史登录记录——对端断网/杀进程后即消失。
 * 故不落本地库，每次登录 / 收到 device.online.changed 时重拉。
 */
export const useDeviceStore = defineStore(StoresEnum.DEVICE, () => {
  const userStore = useUserStore();

  const devices = ref<OnlineDevice[]>([]);
  const loading = ref(false);
  let bound = false;

  /** 除本机外还在线的设备数——横幅「已登录 N 台其他设备」用它，>0 才显示。 */
  const otherDeviceCount = computed(() => devices.value.filter(d => !d.current).length);

  const load = async () => {
    const userId = userStore.userId;
    if (!userId) return;
    loading.value = true;
    try {
      const res = await api.GetDeviceList({ userId, deviceType: resolveDeviceType() });
      devices.value = (res as any)?.devices ?? [];
    } catch {
      // 失败保留上次结果，不清空——空列表会被横幅/面板误读成「没有其他设备在线」
    } finally {
      loading.value = false;
    }
  };

  /**
   * 绑定实时刷新：某端登录/断开时服务端下发 903 device.online.changed，
   * core 转成 DEVICE_LIST_CHANGED 事件。幂等——store 是单例，只绑一次。
   */
  const bindRealtime = () => {
    if (bound) return;
    bound = true;
    globalEventBus.on(Events.DEVICE_LIST_CHANGED as any, load as any);
  };

  const kick = async (deviceType: string) => {
    await api.LogoutDevice({ userId: userStore.userId, deviceType });
    // 踢出经 MQ 投到该端所在 connect 节点后才断开，注册表清理有延迟；略等一拍再刷新。
    await new Promise(resolve => setTimeout(resolve, 600));
    await load();
  };

  return { devices, loading, otherDeviceCount, load, bindRealtime, kick };
});
