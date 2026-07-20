import { logger } from "@/hooks/useLogger";
import { StoresEnum } from "@/constants/index";
import { listen } from "@tauri-apps/api/event";
import type { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createWebviewWindow, destroyWindow, showAndFocus } from "@/windows/utils";

type MaybeWebview = WebviewWindow | null;

/** 配置常量集中管理 */
const ACCEPT_WINDOW_SIZE = { width: 280, height: 120 };
const CALL_WINDOW_SIZE = { width: 720, height: 480 };

/** 创建通话接受窗口，返回 WebviewWindow（或 null） */
export async function CreateCallAcceptWindow(): Promise<MaybeWebview> {
  try {
    const position = calculatePopupPosition(ACCEPT_WINDOW_SIZE.width, ACCEPT_WINDOW_SIZE.height);
    return await createWebviewWindow(StoresEnum.CALLACCEPT, {
      url: "/accept",
      width: ACCEPT_WINDOW_SIZE.width,
      height: ACCEPT_WINDOW_SIZE.height,
      x: position.x,
      y: position.y,
      resizable: false,
      decorations: false,
      skipTaskbar: false,
      transparent: true,
      visible: true,
      shadow: false
    }, { focus: true, show: true });
  } catch (err) {
    logger.error("call", "创建接听窗口失败", err);
    return null;
  }
}

/**
 * 关闭接听窗口。直接 destroy（强杀）：close() 是请求式（走 close-requested 协商），
 * 页面 JS 挂掉时窗口收不掉，会留下透明的幽灵窗口拦住后续拨号。接听窗没有需要
 * 协商的收尾（音频随 webview 一起消亡），没有理由不用 destroy。
 */
export async function CloseCallAcceptWindow(): Promise<void> {
  try {
    await destroyWindow(StoresEnum.CALLACCEPT);
  } catch (err) {
    logger.warn("call", "关闭接听窗口失败", err);
  }
}

/** 创建通话主窗口，可控制是否可见 & 是否最大化（全屏） */
export async function CreateCallWindow(
  title: string,
  url: string,
  visible = true,
  isFullScreen = false
): Promise<MaybeWebview> {
  try {
    const os = detectOS();
    const isMac = os === "macOS";
    const webview = await createWebviewWindow(StoresEnum.CALL, {
      title,
      url,
      width: CALL_WINDOW_SIZE.width,
      height: CALL_WINDOW_SIZE.height,
      center: true,
      decorations: isMac,
      titleBarStyle: isMac ? "overlay" : undefined,
      hiddenTitle: isMac ? true : undefined,
      visible,
      shadow: false
    }, { focus: visible, show: visible });

    if (isFullScreen) {
      await webview.setFullscreen(true);
    }

    return webview;
  } catch (err) {
    logger.error("call", "创建通话窗口失败", err);
    return null;
  }
}

/** 关闭主通话窗口（destroy 强杀，理由同上；信令/媒体收尾由通话窗口自己在销毁前完成） */
export async function CloseCallWindow(): Promise<void> {
  try {
    await destroyWindow(StoresEnum.CALL);
  } catch (err) {
    logger.warn("call", "关闭通话窗口失败", err);
  }
}

/** 显示主通话窗口（安全） */
export async function ShowCallWindow(): Promise<void> {
  try {
    await showAndFocus(StoresEnum.CALL);
  } catch (err) {
    logger.warn("call", "显示通话窗口失败", err);
  }
}

/** ------- 辅助函数 ------- */

/** 更稳健的 detectOS（结合 navigator.platform/userAgent） */
function detectOS(): "Windows" | "macOS" | "Linux" | "iOS" | "Android" | "Unknown" {
  const ua = navigator.userAgent || "";
  const p = navigator.platform || "";

  if (/Windows/i.test(ua) || /Win/i.test(p)) return "Windows";
  if (/Mac/i.test(ua) || /Macintosh/i.test(ua)) return "macOS";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iOS";
  if (/Android/i.test(ua)) return "Android";
  if (/Linux/i.test(ua)) return "Linux";
  return "Unknown";
}

/** 计算弹窗位置 - 支持 Windows（右下角）和默认居中 */
function calculatePopupPosition(popupWidth = 250, popupHeight = 80) {
  const os = detectOS();
  if (os === "Windows") {
    const screenWidth = window.screen?.availWidth ?? 0;
    const screenHeight = window.screen?.availHeight ?? 0;
    const x = Math.max(0, screenWidth - popupWidth - 30);
    const y = Math.max(0, screenHeight - popupHeight - 40);
    return { x, y };
  }

  // macOS / Linux / mobile: 在屏幕右下可能被系统菜单遮挡 -> 返回居中或 (0,0) 由调用方决定
  const cx = Math.max(0, Math.floor((window.screen?.availWidth ?? popupWidth) / 2 - popupWidth / 2));
  const cy = Math.max(0, Math.floor((window.screen?.availHeight ?? popupHeight) / 2 - popupHeight / 2));
  return { x: cx, y: cy };
}

/**
 * 等待某个窗口发来 ready 事件（使用全局事件 'call-ready'）
 * @param childLabel 子窗口 label
 * @param timeout 毫秒
 */
export async function waitForWindowReady(childLabel: string, timeout = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const unlistenP = listen("call-ready", e => {
      const payload = e.payload as { label?: string } | null;
      if (payload && payload.label === childLabel) {
        unlistenP.then(un => un());
        if (timeoutId) clearTimeout(timeoutId);
        resolve();
      }
    });

    timeoutId = setTimeout(async () => {
      const un = await unlistenP;
      un();
      reject(new Error("timeout waiting for window ready"));
    }, timeout);
  });
}
