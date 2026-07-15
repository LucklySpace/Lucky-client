import { StoresEnum } from "@/constants";
import { setNativeNotifyEnabled } from "@/netcore/useNativeWs";
import { tauriStorage } from "@/store/plugins/TauriStorage";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";

/**
 * 单个快捷键配置接口
 */
interface Shortcut {
  /** 唯一标识名称，用于在 Store 中查找 */
  name: string;
  /** 快捷键组合，例如 'Ctrl+S' */
  combination: string;
}

/**
 * 水印
 */
interface Watermark {
  /** 是否开启 */
  enable: boolean;
  /** 水印文本 */
  text: string;
}

/**
 * 应用更新
 */
interface Update {
  /** 是否开启自动更新 */
  enable: boolean;
}

/**
 * 文件下载
 */
interface File {
  /** 是否开启200m自动下载 */
  enable: boolean;
  readonly: boolean;
  /** 下载地址 */
  path: string;
}

// 使用 setup 语法重构 Pinia store
export const useSettingStore = defineStore(StoresEnum.SETTING, () => {
  /** 语言 */
  const language = ref<string>("en-US");
  /** 主题模式 */
  const theme = ref<"light" | "dark" | "auto">("auto");
  /** 快捷键列表 */
  const shortcuts = ref<Shortcut[]>([]);

  /** 通知开关 */
  const notification = ref({
    message: true,
    media: true,
    // 桌面通知弹窗（原生系统通知，后台/最小化时也能提醒）
    popup: true
  });

  // 后台通知由 Rust 独家发出；把全局开关同步给 Rust（含持久化恢复后的值）。
  watch(
    () => notification.value.popup,
    (v) => {
      setNativeNotifyEnabled(v !== false).catch(() => {});
    },
    { immediate: true }
  );

  /** 水印设置 */
  const watermark = ref<Watermark>({
    enable: false,
    text: ""
  });

  /** 文件下载设置 */
  const file = ref<File>({
    enable: false,
    readonly: false,
    path: ""
  });

  /** 应用更新设置 */
  const update = ref<Update>({
    enable: false
  });

  /** 主窗口关闭偏好：询问 / 最小化 / 退出 */
  const close = ref<"ask" | "minimize" | "exit">("ask");

  // Getters
  /**
   * 判断是否暗黑模式
   */
  const getIsDark = computed((): boolean => theme.value === "dark");

  /**
   * 根据名称获取快捷键
   */
  const getShortcut = computed(() => (name: string): string | undefined =>
    shortcuts.value.find(s => s.name === name)?.combination
  );

  // 导出状态和方法
  return {
    // 状态
    language,
    theme,
    shortcuts,
    notification,
    watermark,
    file,
    update,
    close,

    // Getters
    getIsDark,
    getShortcut
  };
}, {
  persist: [
    {
      key: `${StoresEnum.SETTING}_store`,
      paths: ["language", "theme", "notification", "shortcuts", "file", "close"],
      storage: tauriStorage
    }
  ]
});
