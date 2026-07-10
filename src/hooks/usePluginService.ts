/**
 * 插件服务 Composable（单例）
 *
 * 职责：
 * 1. 初始化 Rust 插件服务并注册内置插件清单
 * 2. 维护插件状态并提供 install / uninstall / isReady 等 API
 * 3. 监听 `plugin-status-change` 事件自动刷新 UI
 *
 * 设计参考 snow-shot: PluginServiceContextProvider
 */

import { appDataDir, join } from "@tauri-apps/api/path";
import { listen } from "@tauri-apps/api/event";
import { platform } from "@tauri-apps/plugin-os";
import { useThrottleFn } from "@vueuse/core";
import { computed, readonly, ref, shallowRef } from "vue";
import {
  pluginGetPluginsStatus,
  pluginInit,
  pluginInstallPlugin,
  pluginRegisterPlugin,
  pluginUninstallPlugin
} from "@/commands/plugin";
import {
  PLUGIN_BUNDLE_VERSION,
  PLUGIN_DOWNLOAD_SERVICE_URL,
  PLUGIN_EVENT_STATUS_CHANGE,
  PLUGIN_ID_FFMPEG,
  PLUGIN_ID_RAPID_OCR,
  PLUGIN_ID_SCREENSHOT_EXT,
  PLUGIN_ID_TRANSLATE
} from "@/constants/plugin";
import { PluginConfig } from "@/services/PluginConfig";
import type { PluginItem, PluginStatusRecord } from "@/types/plugin";
import { PluginStatus } from "@/types/plugin";
import { logger } from "@/hooks/useLogger";

/** 根据当前 OS 返回 FFmpeg 可执行文件名 */
async function getFfmpegFileList(): Promise<string[]> {
  const os = await platform();
  return os === "windows" ? ["ffmpeg.exe"] : ["ffmpeg"];
}

/** 内置插件清单（可按业务扩展） */
async function buildDefaultPluginList(): Promise<PluginItem[]> {
  return [
    {
      id: PLUGIN_ID_FFMPEG,
      file_list: await getFfmpegFileList()
    },
    {
      id: PLUGIN_ID_RAPID_OCR,
      file_list: [
        "ch_ppocr_mobile_v2.0_cls_infer.onnx",
        "ch_PP-OCRv4_det_infer.onnx",
        "ch_PP-OCRv4_rec_infer.onnx"
      ]
    },
    {
      id: PLUGIN_ID_SCREENSHOT_EXT,
      file_list: []
    },
    {
      id: PLUGIN_ID_TRANSLATE,
      file_list: []
    }
  ];
}

// —— 模块级单例状态 ——
const pluginConfig = shallowRef<PluginConfig>();
const pluginStatus = ref<PluginStatusRecord>({});
const pluginReadyMap = ref<Record<string, boolean>>({});
const initialized = ref(false);
const initializing = ref(false);

let initPromise: Promise<void> | null = null;
let eventBound = false;

/** 将后端状态数组转为 Record，便于 O(1) 查询 */
function normalizeStatus(list: Awaited<ReturnType<typeof pluginGetPluginsStatus>>): PluginStatusRecord {
  return list.reduce<PluginStatusRecord>((acc, item) => {
    acc[item.name] = item;
    return acc;
  }, {});
}

/** 根据状态表更新 ready 映射 */
function syncReadyMap(statusRecord: PluginStatusRecord): void {
  pluginReadyMap.value = Object.fromEntries(
    Object.entries(statusRecord).map(([id, item]) => [id, item.status === PluginStatus.Installed])
  );
}

/** 刷新所有插件状态（供 UI 与业务调用） */
async function refreshPluginStatus(): Promise<void> {
  const list = await pluginGetPluginsStatus();
  pluginStatus.value = normalizeStatus(list);
  syncReadyMap(pluginStatus.value);
}

const refreshPluginStatusThrottled = useThrottleFn(refreshPluginStatus, 1000);

/** 绑定 Tauri 状态变更事件（仅一次） */
async function bindPluginEvents(): Promise<void> {
  if (eventBound) return;
  eventBound = true;

  await listen(PLUGIN_EVENT_STATUS_CHANGE, () => {
    void refreshPluginStatusThrottled();
  });
}

/**
 * 初始化插件服务（幂等）
 * 建议在应用启动时调用一次
 */
export async function initPluginService(): Promise<void> {
  if (initialized.value) return;
  if (initPromise) return initPromise;

  initializing.value = true;
  initPromise = (async () => {
    try {
      const pluginList = await buildDefaultPluginList();
      const baseDir = await appDataDir();
      const installDir = await join(baseDir, "plugins");
      const downloadDir = await join(baseDir, "pluginsDownloads");

      const config = new PluginConfig(
        pluginList,
        PLUGIN_BUNDLE_VERSION,
        installDir,
        downloadDir,
        PLUGIN_DOWNLOAD_SERVICE_URL
      );
      pluginConfig.value = config;

      await pluginInit(
        config.version,
        config.pluginInstallDir,
        config.pluginDownloadDir,
        config.pluginDownloadServiceUrl
      );

      await Promise.all(
        pluginList.map(item => pluginRegisterPlugin(item.id, item.file_list))
      );

      await bindPluginEvents();
      await refreshPluginStatus();
      initialized.value = true;
    } catch (error) {
      logger.error("plugin", "初始化失败", error);
      throw error;
    } finally {
      initializing.value = false;
    }
  })();

  return initPromise;
}

/**
 * 插件服务 Composable
 * 在设置页或业务模块中按需引入
 */
export function usePluginService() {
  const pluginList = computed(() => {
    const config = pluginConfig.value;
    if (!config) return [] as PluginItem[];
    return Array.from(config.plugins.values());
  });

  /** 判断插件是否已安装并就绪 */
  function isReady(pluginId: string): boolean {
    return pluginReadyMap.value[pluginId] ?? false;
  }

  /** 获取单个插件状态 */
  function getStatus(pluginId: string): PluginStatus {
    return pluginStatus.value[pluginId]?.status ?? PluginStatus.NotInstalled;
  }

  async function installPlugin(pluginId: string, force = false): Promise<void> {
    await pluginInstallPlugin(pluginId, force);
    await refreshPluginStatusThrottled();
  }

  async function uninstallPlugin(pluginId: string): Promise<void> {
    await pluginUninstallPlugin(pluginId);
    await refreshPluginStatusThrottled();
  }

  return {
    pluginConfig: readonly(pluginConfig),
    pluginStatus: readonly(pluginStatus),
    pluginList,
    initialized: readonly(initialized),
    initializing: readonly(initializing),
    initPluginService,
    refreshPluginStatus,
    refreshPluginStatusThrottled,
    installPlugin,
    uninstallPlugin,
    isReady,
    getStatus
  };
}
