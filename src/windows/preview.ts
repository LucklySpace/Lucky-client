import { emitTo, listen } from "@tauri-apps/api/event";
import { StoresEnum } from "@/constants/index";
import { createWebviewWindow, destroyWindow, getWindow, hideWindow, showAndFocus } from "@/windows/utils";
import { platform as appPlatform } from "@tauri-apps/plugin-os";

const logger = useLogger();
const isMacPlatform = () => appPlatform() === "macos";

/** 预览媒体项。 */
export interface MediaPreviewItem {
  url: string;
  name?: string;
  type: "image" | "video";
  /** 关联的消息 ID，用于定位当前项（可选）。 */
  id?: string;
}

/** 预览负载：整组媒体 + 当前索引，支持会话图片前后翻阅。 */
export interface MediaPreviewPayload {
  items: MediaPreviewItem[];
  index: number;
}

/** 便捷构造单项负载（视频、或不需要成组浏览的场景）。 */
export const singleMediaPayload = (
  url: string,
  type: MediaPreviewItem["type"] = "image",
  name = ""
): MediaPreviewPayload => ({ items: [{ url, type, name }], index: 0 });

const normalizePayload = (payload: MediaPreviewPayload): MediaPreviewPayload => {
  const items = Array.isArray(payload?.items) ? payload.items.filter(it => it && it.url) : [];
  const index = items.length ? Math.min(Math.max(0, Math.trunc(payload.index) || 0), items.length - 1) : 0;
  return { items, index };
};

/**
 * 竞态消除的关键：始终保存「当前最新」的预览负载，子窗口挂载后主动 `ready` 拉取。
 * 无论快速连续打开多少次，子窗口拿到的永远是最后一次负载；持久监听只注册一次，杜绝旧监听泄漏。
 */
let pendingMediaPayload: MediaPreviewPayload | null = null;
let mediaReadyBound = false;

const ensureMediaReadyListener = async () => {
  if (mediaReadyBound) return;
  mediaReadyBound = true;
  await listen("preview-media-ready", async () => {
    if (pendingMediaPayload) {
      await emitTo(StoresEnum.PREVIEW_MEDIA, "preview-media-load", pendingMediaPayload);
    }
  });
};

/**
 * 显示图片/视频预览窗口。
 * @param payload 整组媒体与起始索引；单项可用 {@link singleMediaPayload}
 */
export const ShowPreviewWindow = async (payload: MediaPreviewPayload) => {
  const normalized = normalizePayload(payload);
  if (!normalized.items.length) {
    logger.warn("preview", "空的图片预览负载，忽略打开");
    return;
  }
  pendingMediaPayload = normalized;
  await ensureMediaReadyListener();

  // 复用已存在窗口（含 esc 隐藏后的实例）：直接推最新负载并前置，避免销毁重建的闪烁与竞态
  const existing = await getWindow(StoresEnum.PREVIEW_MEDIA);
  if (existing) {
    await emitTo(StoresEnum.PREVIEW_MEDIA, "preview-media-load", pendingMediaPayload);
    await showAndFocus(StoresEnum.PREVIEW_MEDIA);
    return;
  }

  try {
    const isMac = isMacPlatform();
    // 首次创建：不在此直接 emit（可能早于子窗口监听就绪），交由子窗口 mount 后的 ready 回拉
    await createWebviewWindow(StoresEnum.PREVIEW_MEDIA, {
      url: "/preview/media",
      width: 900,
      height: 650,
      center: true,
      decorations: true,
      titleBarStyle: isMac ? "overlay" : undefined,
      hiddenTitle: isMac ? true : undefined,
      resizable: false,
      focus: true
    }, { focus: true, show: true });
  } catch (error) {
    logger.warn("preview", "创建图片预览窗口失败", error);
  }
};

/**
 * 隐藏图片预览窗口
 */
export const HidePreviewWindow = async () => {
  await hideWindow(StoresEnum.PREVIEW_MEDIA);
};

/**
 * 创建内置文件预览窗口
 * @param name 文件名
 * @param url 可被 WebView 访问的文件地址
 */
export const CreatePreviewFileWindow = async (name: string, url: string) => {
  const route = `/preview/file?name=${encodeURIComponent(name)}&url=${encodeURIComponent(url)}`;

  try {
    const isMac = isMacPlatform();
    await createWebviewWindow(StoresEnum.PREVIEW_FILE, {
      url: route,
      width: 900,
      height: 650,
      center: true,
      decorations: true,
      titleBarStyle: isMac ? "overlay" : undefined,
      hiddenTitle: isMac ? true : undefined,
      resizable: true,
      focus: true,
      title: name
    }, { focus: true, show: true });
    logger.prettySuccess("preview", "文件预览窗口创建完成");
  } catch (error) {
    logger.warn("preview", "创建文件预览窗口失败", error);
  }
};

/**
 * 显示内置文件预览窗口
 * @param name 文件名
 * @param url 可被 WebView 访问的文件地址
 */
export const ShowPreviewFileWindow = async (name: string, url: string) => {
  await destroyWindow(StoresEnum.PREVIEW_FILE);
  await CreatePreviewFileWindow(name, url);
};

/**
 * 隐藏内置文件预览窗口
 */
export const HidePreviewFileWindow = async () => {
  await hideWindow(StoresEnum.PREVIEW_FILE);
};

export default { ShowPreviewWindow, HidePreviewWindow, ShowPreviewFileWindow };
