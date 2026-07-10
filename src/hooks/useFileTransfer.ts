import { ref } from "vue";
import { upload } from "@tauri-apps/plugin-upload";
import { stat } from "@tauri-apps/plugin-fs";
import { Channel, invoke } from "@tauri-apps/api/core";
import { logger } from "@/hooks/useLogger";


interface ProgressPayload {
  progress: number;
  progressTotal: number;
  total: number;
  transferSpeed: number; // 每秒字节数
}

type ProgressHandler = (progress: ProgressPayload) => void;

// 支持断点续传
async function download(url: string, filePath: string, progressHandler?: ProgressHandler, headers?: Map<string, string>, body?: string): Promise<void> {
  const ids = new Uint32Array(1);
  window.crypto.getRandomValues(ids);
  const id = ids[0];
  const onProgress: any = new Channel();
  if (progressHandler) {
    onProgress.onmessage = progressHandler;
  }
  await invoke("plugin:upload|download", {
    id,
    url,
    filePath,
    headers: headers ?? {},
    onProgress,
    body
  });
}

/**
 * 格式化字节为可读单位
 */
function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(2)} ${units[i]}`;
}

/**
 * 格式化速度为 MB/s 等
 */
function formatSpeed(bytesPerSec: number): string {
  return `${(bytesPerSec / 1024 / 1024).toFixed(2)} MB/s`;
}

/**
 * 文件传输 Hook（上传 + 下载），支持断点续传
 */
export function useFileTransfer() {
  const isDownloading = ref(false);
  const isUploading = ref(false);
  const progress = ref(0);
  const progressText = ref("");
  const speedText = ref("");
  const duration = ref(0);

  let startTime = 0;

  /**
   * 下载文件（支持断点续传）
   */
  async function startDownload(
    url: string,
    savePath: string,
    headers?: Map<string, string>
  ) {
    isDownloading.value = true;
    progress.value = 0;
    progressText.value = "0 B / 0 B";
    speedText.value = "0 MB/s";
    duration.value = 0;
    startTime = Date.now();

    try {
      // 检查本地是否已有文件，用于断点续传
      let resumeOffset = 0;
      try {
        const fileInfo = await stat(savePath);
        resumeOffset = fileInfo.size ?? 0;
        logger.debug("file-transfer", `已存在文件大小：${resumeOffset}`);
      } catch (err) {
        logger.debug("file-transfer", "断点续传检查", err);
      }

      const customHeaders = headers || new Map<string, string>();
      if (resumeOffset > 0) {
        // 添加 Range 头部实现断点续传
        customHeaders.set("Range", `bytes=${resumeOffset}-`);
      }

      await download(
        url,
        savePath,
        (payload: ProgressPayload) => {
          const total = resumeOffset + payload.total;
          const loaded = resumeOffset + payload.progressTotal;

          // 百分比
          progress.value = parseFloat(((loaded / total) * 100).toFixed(2));

          // 进度文本
          progressText.value = `${formatBytes(loaded)} / ${formatBytes(total)}`;

          // 速度文本
          speedText.value = formatSpeed(payload.transferSpeed);

          // 耗时
          duration.value = parseFloat(((Date.now() - startTime) / 1000).toFixed(1));
        },
        customHeaders
      );

      progress.value = 100;
      progressText.value = "下载完成！";
    } catch (err: any) {
      logger.error("file-transfer", "下载失败", err);
      progressText.value = `下载失败: ${err.message || err}`;
    } finally {
      isDownloading.value = false;
    }
  }

  /**
   * 上传文件
   */
  async function startUpload(
    url: string,
    filePath: string,
    headers?: Map<string, string>
  ) {
    isUploading.value = true;
    progress.value = 0;
    progressText.value = "0 B / 0 B";
    speedText.value = "0 MB/s";
    duration.value = 0;
    startTime = Date.now();

    try {
      await upload(
        url,
        filePath,
        (payload: ProgressPayload) => {
          const pct = (payload.progressTotal / payload.total) * 100;
          progress.value = parseFloat(pct.toFixed(2));
          progressText.value = `${formatBytes(payload.progressTotal)} / ${formatBytes(payload.total)}`;
          speedText.value = formatSpeed(payload.transferSpeed);
          duration.value = parseFloat(((Date.now() - startTime) / 1000).toFixed(1));
        },
        headers
      );

      progress.value = 100;
      progressText.value = "上传完成！";
    } catch (err: any) {
      logger.error("file-transfer", "上传失败", err);
      progressText.value = `上传失败: ${err.message || err}`;
    } finally {
      isUploading.value = false;
    }
  }

  return {
    // 状态
    isDownloading,
    isUploading,
    progress,
    progressText,
    speedText,
    duration,

    // 方法
    startDownload,
    startUpload
  };
}
