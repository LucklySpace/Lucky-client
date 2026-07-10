/**
 * 插件系统常量
 * 参考 snow-shot: src/constants/pluginService.ts
 */

/** Tauri 事件：Rust 端安装/卸载状态变更时广播 */
export const PLUGIN_EVENT_STATUS_CHANGE = "plugin-status-change";

/** 插件资源包版本号（与 CDN 目录 `{version}/{platform}/{id}.zip` 对应） */
export const PLUGIN_BUNDLE_VERSION = "20250523";

/**
 * 插件下载服务根 URL（末尾需带 `/`）
 * 部署时可替换为实际 CDN 地址
 */
export const PLUGIN_DOWNLOAD_SERVICE_URL = "https://plugins.lucky-im.local/";

/** 插件 ID：FFmpeg 录屏 */
export const PLUGIN_ID_FFMPEG = "ffmpeg";

/** 插件 ID：RapidOCR 文本识别 */
export const PLUGIN_ID_RAPID_OCR = "rapid_ocr";

/** 插件 ID：截图增强（扩展标注能力，无额外二进制） */
export const PLUGIN_ID_SCREENSHOT_EXT = "screenshot_ext";

/** 插件 ID：翻译（预留，无额外二进制） */
export const PLUGIN_ID_TRANSLATE = "translate";

/** 插件外链映射 */
export const PLUGIN_LINKS: Record<string, string> = {
  [PLUGIN_ID_FFMPEG]: "https://ffmpeg.org/",
  [PLUGIN_ID_RAPID_OCR]: "https://github.com/RapidAI/RapidOCR",
  [PLUGIN_ID_TRANSLATE]: "https://github.com/mg-chao/snow-shot"
};
