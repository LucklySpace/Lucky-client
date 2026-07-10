import { onMounted, ref } from "vue";
import { size } from "@tauri-apps/plugin-fs";
import { appCacheDir, appDataDir, appLogDir } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import { logger } from "@/hooks/useLogger";

/**
 * 单项存储明细
 */
export interface StorageDetail {
  /** 分类标识（data / cache / other） */
  title: string;
  /** 字节数 */
  bytes: number;
  /** 人类可读的格式化文本 */
  formatted: string;
}

/**
 * 存储总览信息
 */
export interface StorageInfo {
  /** 应用已用总字节 */
  used: number;
  /** 应用占据整个磁盘的百分比（0-100） */
  usedPercent: number;
  /** 磁盘总容量（字节），无法获取时为 0 */
  diskTotal: number;
  /** 磁盘已用（字节） */
  diskUsed: number;
  /** 磁盘可用（字节） */
  diskFree: number;
  /** 磁盘已用百分比（0-100），用于进度条展示 */
  diskUsedPercent: number;
  /** 分类明细：data=聊天数据，cache=缓存，other=其他 */
  details: Record<"data" | "cache" | "other", StorageDetail>;
}

/**
 * 生成空的明细占位，避免模板访问 undefined。
 */
function emptyDetails(): StorageInfo["details"] {
  const zero = (title: string): StorageDetail => ({ title, bytes: 0, formatted: formatBytes(0) });
  return { data: zero("data"), cache: zero("cache"), other: zero("other") };
}

/**
 * useStorageSpace - 管理应用存储空间统计
 *
 * 自动统计：
 *   - 聊天数据(data)：存于 AppData 目录
 *   - 缓存(cache)：存于 Cache 目录
 *   - 其他(other)：存于 Log 目录
 *
 * 磁盘总量/可用量通过原生命令 `get_drive_size` 获取（跨平台）。
 */
export function useStorageSpace() {
  const info = ref<StorageInfo>({
    used: 0,
    usedPercent: 0,
    diskTotal: 0,
    diskUsed: 0,
    diskFree: 0,
    diskUsedPercent: 0,
    details: emptyDetails()
  });
  const loading = ref(false);

  /**
   * 安全地读取目录大小；目录不存在或无权限时回退为 0，避免整体统计失败。
   */
  async function safeSize(path: string): Promise<number> {
    try {
      return await size(path);
    } catch (err) {
      logger.warn?.("plugin", `统计目录大小失败：${path}`, err);
      return 0;
    }
  }

  /**
   * 读取磁盘总量与可用量（字节）。失败时返回 [0, 0]。
   */
  async function readDriveSize(anchorPath: string): Promise<[number, number]> {
    try {
      const [total, available] = await invoke<[number, number]>("get_drive_size", { path: anchorPath });
      return [Number(total) || 0, Number(available) || 0];
    } catch (err) {
      logger.warn?.("plugin", "获取磁盘容量失败", err);
      return [0, 0];
    }
  }

  async function refresh() {
    if (loading.value) return;
    loading.value = true;
    try {
      const [appDataPath, appCachePath, logPath] = await Promise.all([
        appDataDir(),
        appCacheDir(),
        appLogDir()
      ]);

      // 分类映射
      const categories: { key: "data" | "cache" | "other"; path: string }[] = [
        { key: "data", path: appDataPath },
        { key: "cache", path: appCachePath },
        { key: "other", path: logPath }
      ];

      const sizes = await Promise.all(categories.map(c => safeSize(c.path)));
      const details = emptyDetails();
      let usedSum = 0;
      categories.forEach((c, i) => {
        usedSum += sizes[i];
        details[c.key] = { title: c.key, bytes: sizes[i], formatted: formatBytes(sizes[i]) };
      });

      const [diskTotal, diskFree] = await readDriveSize(appDataPath);
      const diskUsed = diskTotal > 0 ? Math.max(0, diskTotal - diskFree) : 0;
      const usedPercent = diskTotal > 0 ? (usedSum / diskTotal) * 100 : 0;
      const diskUsedPercent = diskTotal > 0 ? (diskUsed / diskTotal) * 100 : 0;

      info.value = {
        used: usedSum,
        usedPercent,
        diskTotal,
        diskUsed,
        diskFree,
        diskUsedPercent,
        details
      };
    } catch (err) {
      logger.error?.("plugin", "统计存储空间失败", err);
    } finally {
      loading.value = false;
    }
  }

  onMounted(refresh);

  return { info, loading, refresh, formatBytes };
}

/**
 * 格式化字节数
 */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let num = bytes;
  let i = 0;
  while (num >= 1024 && i < units.length - 1) {
    num /= 1024;
    i++;
  }
  return `${num.toFixed(1)} ${units[i]}`;
}
