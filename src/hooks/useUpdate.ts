import { ref } from "vue";
import type { DownloadEvent, Update } from "@tauri-apps/plugin-updater";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getVersion } from "@tauri-apps/api/app";
import { logger } from "./useLogger";
import { getDeviceFingerprint } from "@/utils/deviceProfile";
import { compareReleaseVersion } from "@/utils/releaseVersion";

export type UpdateCheckResult = "available" | "latest" | "error";

/** Tauri 桌面更新：渠道与安装 ID 和移动端、云端使用同一套 Release 契约。 */
export function useUpdate() {
  const updateInfo = ref<Update | null>(null);
  const checkError = ref<unknown>(null);
  const checking = ref(false);
  const installing = ref(false);

  const requestHeaders = () => ({
    "X-Release-Channel": import.meta.env.VITE_RELEASE_CHANNEL?.trim() || "stable",
    "X-Release-Device-Id": getDeviceFingerprint()
  });

  async function checkForUpdates(): Promise<UpdateCheckResult> {
    checking.value = true;
    checkError.value = null;
    try {
      const result = await check({ headers: requestHeaders() });
      updateInfo.value = result;
      logger.info("update", "检查更新结果", result);
      if (!result) return "latest";

      // 服务端已经做版本决策；客户端再校验一次，防止错误配置触发降级。
      const current = await getVersion();
      if (!shouldUpdate(current, { version: result.version })) {
        updateInfo.value = null;
        return "latest";
      }
      return "available";
    } catch (error) {
      updateInfo.value = null;
      checkError.value = error;
      logger.error("update", "检查更新失败", error);
      return "error";
    } finally {
      checking.value = false;
    }
  }

  /** 下载、验签、安装；失败向上传递，避免界面误报成功。 */
  async function downloadAndInstall(autoRelaunch = false): Promise<boolean> {
    installing.value = true;
    try {
      const result = updateInfo.value ?? await check({ headers: requestHeaders() });
      updateInfo.value = result;
      if (!result) {
        logger.info("update", "当前已是最新版本");
        return false;
      }
      await result.downloadAndInstall((event: DownloadEvent) => {
        if (event.event === "Started") {
          logger.info("update", `开始下载，总大小: ${event.data.contentLength ?? "unknown"}`);
        } else if (event.event === "Progress") {
          logger.info("update", `本次下载: ${event.data.chunkLength}`);
        } else if (event.event === "Finished") {
          logger.info("update", "下载完成");
        }
      });
      logger.info("update", "更新安装完成");
      if (autoRelaunch) await relaunch();
      return true;
    } catch (error) {
      logger.error("update", "下载或安装更新失败", error);
      throw error;
    } finally {
      installing.value = false;
    }
  }

  return { checkForUpdates, downloadAndInstall, updateInfo, checkError, checking, installing };
}

export function shouldUpdate(current: string, update: { version: string }): boolean {
  return compareReleaseVersion(update.version, current) > 0;
}
