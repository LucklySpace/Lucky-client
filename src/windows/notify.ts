// notifyWindow.ts
import type { PhysicalSize, Window } from "@tauri-apps/api/window";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { StoresEnum } from "@/constants/index";
import { closeWindow, createWebviewWindow, getWindow, hideWindow } from "@/windows/utils";

const log = useLogger();

// --- Types ---

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface WatcherState {
  intervalId: number;
  hideTimerId?: number | null;
  busy: boolean;
  lastKnownWindowRect?: Rect | null;
}

type PartialRect = Partial<Rect> & Pick<Rect, "x" | "y">;

interface NotifyOptions {
  rect?: {
    position?: Partial<Rect>;
    size?: Partial<Pick<Rect, "width" | "height">>;
  };
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

// --- State ---

/** key = window label, value = watcher state */
const hideWatchers = new Map<string, WatcherState>();

// --- Helpers ---

/** Get device pixel ratio (fallback to 1) */
const getDpr = () => window.devicePixelRatio || 1;

/** Convert physical pixel value to CSS/Logical pixel value */
const toCss = (val: number) => val / getDpr();

/** Normalize possibly mixed/raw tray rect to CSS Rect */
function normalizeTrayRect(rect: Partial<Rect> | null | undefined): Rect | null {
  if (!rect || typeof rect.x !== "number" || typeof rect.y !== "number") return null;

  // Default width/height to 24 (assumed physical if number, so convert to CSS? 
  // Original logic returned 24 literals. If those were CSS, we keep them. 
  // If they were physical, we should divide. 
  // Assuming 24 is a reasonable CSS size for a tray icon if missing.)
  const w = typeof rect.width === "number" ? rect.width : 24 * getDpr();
  const h = typeof rect.height === "number" ? rect.height : 24 * getDpr();

  return {
    x: toCss(rect.x),
    y: toCss(rect.y),
    width: toCss(w),
    height: toCss(h),
  };
}

/** Robustly detect if tray is at top or bottom */
function detectTrayAnchor(trayRectCss: Rect | null): "top" | "bottom" {
  if (!trayRectCss) return "bottom";
  const trayCenterY = trayRectCss.y + trayRectCss.height / 2;
  // Threshold 0.6 to avoid false positives near middle
  return trayCenterY > window.screen.availHeight * 0.6 ? "bottom" : "top";
}

/** 
 * Calculate interaction bounds (Union of Window + Tray + Padding) 
 * Optimized to handle missing tray, padding, and min-width.
 */
function calculateInteractionBounds(
  trayRectCss: Rect | null,
  winRectCss: Rect,
  padding = 12
) {
  // If no tray, return window + padding
  if (!trayRectCss) {
    return {
      left: Math.floor(winRectCss.x - padding),
      right: Math.ceil(winRectCss.x + winRectCss.width + padding),
      top: Math.floor(winRectCss.y - padding),
      bottom: Math.ceil(winRectCss.y + winRectCss.height + padding),
    };
  }

  // Union
  let left = Math.min(trayRectCss.x, winRectCss.x);
  let right = Math.max(trayRectCss.x + trayRectCss.width, winRectCss.x + winRectCss.width);
  const top = Math.min(trayRectCss.y, winRectCss.y);
  const bottom = Math.max(trayRectCss.y + trayRectCss.height, winRectCss.y + winRectCss.height);

  // Enforce min interactive width (prevent narrow path between tray and window)
  const minInteractiveWidth = Math.max(winRectCss.width, trayRectCss.width, 100);
  const unionWidth = right - left;
  if (unionWidth < minInteractiveWidth) {
    const expand = Math.ceil((minInteractiveWidth - unionWidth) / 2) + padding;
    left -= expand;
    right += expand;
  }

  // Apply padding
  return {
    left: Math.floor(left - padding),
    right: Math.ceil(right + padding),
    top: Math.floor(top - padding),
    bottom: Math.ceil(bottom + padding),
  };
}

/** Get current window CSS Rect with fallbacks */
async function getWindowCssRect(win: Window, lastKnown?: Rect | null): Promise<Rect> {
  let pos: { x: number; y: number } | null = null;
  let size: PhysicalSize | null = null;

  try {
    const outer = typeof win.outerPosition === "function" ? await win.outerPosition() : null;
    const inner = typeof win.innerPosition === "function" ? await win.innerPosition() : null;
    pos = outer ?? inner;
    size = await win.innerSize();
  } catch (e) {
    // ignore
  }

  // Convert size (Physical) to CSS
  const widthCss = size ? toCss(size.width) : (lastKnown?.width ?? 0);
  const heightCss = size ? toCss(size.height) : (lastKnown?.height ?? 0);

  // Fallback position calculation
  let x: number, y: number;
  
  if (pos) {
    x = toCss(pos.x);
    y = toCss(pos.y);
  } else if (lastKnown) {
    x = lastKnown.x;
    y = lastKnown.y;
  } else {
    // Ultimate fallback: Bottom Right
    x = Math.max(0, window.screen.width - widthCss);
    y = Math.max(0, window.screen.height - heightCss);
  }

  return { x, y, width: widthCss, height: heightCss };
}

/** Check if mouse is outside bounds */
async function isMouseOutside(bounds: { left: number, right: number, top: number, bottom: number }): Promise<{ isOutside: boolean; mouse: { x: number; y: number } | null }> {
  const pos = await invoke<unknown>("get_mouse_position");
  if (!pos || !Array.isArray(pos) || pos.length < 2) return { isOutside: false, mouse: null };
  
  const x = Number(pos[0]);
  const y = Number(pos[1]);
  
  const isOutside = x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom;
  return { isOutside, mouse: { x, y } };
}

function sleep(time: number) {
  return new Promise(resolve => setTimeout(resolve, time));
}

// --- Exported Functions ---

/**
 * Start auto-hide watcher
 */
export async function startAutoHideWatcher(
  label: string,
  trayRectRaw: Partial<Rect> | null = null,
  pollIntervalMs = 200,
  hideDebounceMs = 500
) {
  stopAutoHideWatcher(label);

  const trayRectCss = normalizeTrayRect(trayRectRaw);
  const trayAnchor = detectTrayAnchor(trayRectCss);

  const intervalId = window.setInterval(async () => {
    let state = hideWatchers.get(label);
    
    // Initialize or check busy
    if (!state) {
      state = { intervalId, busy: true, lastKnownWindowRect: null };
      hideWatchers.set(label, state);
    } else if (state.busy) {
      log.debug?.("notify", "自动隐藏监听器忙碌，跳过", { label });
      return; 
    }
    
    state.busy = true;
    hideWatchers.set(label, state);

    try {
      const win = await getWindow(label);
      if (!win || !(await win.isVisible())) {
        log.debug("notify", "窗口不存在或已隐藏，停止监听", { label });
        stopAutoHideWatcher(label);
        return;
      }

      // Get Window Rect (update lastKnown)
      const winRectCss = await getWindowCssRect(win, state.lastKnownWindowRect);
      state.lastKnownWindowRect = winRectCss;

      // Calculate Bounds
      const bounds = calculateInteractionBounds(trayRectCss, winRectCss);

      // Check Mouse
      const { isOutside, mouse } = await isMouseOutside(bounds);

      if (isOutside && mouse) {
        log.debug("notify", "鼠标在外部，准备隐藏", { mouse, bounds, label });

        if (!state.hideTimerId) {
            const hideTimerId = window.setTimeout(async () => {
                try {
                    log.info("notify", "隐藏定时器触发", { label });
                    await hideNotifyWindow(label);
                } catch (err) {
                    log.warn("notify", "隐藏通知窗口失败", err);
                } finally {
                    const s = hideWatchers.get(label);
                    if (s) s.hideTimerId = null;
                }
            }, hideDebounceMs);
            
            const updatedState = hideWatchers.get(label);
            if (updatedState) {
                updatedState.hideTimerId = hideTimerId;
                // Keep busy until next poll? No, release busy in finally block, but timer runs async.
                hideWatchers.set(label, updatedState);
            }
        }
      } else {
        // Inside: cancel timer if exists
        if (state.hideTimerId) {
            window.clearTimeout(state.hideTimerId);
            state.hideTimerId = null;
            log.debug("notify", "鼠标在内部，取消隐藏定时器", { label });
            hideWatchers.set(label, state);
        }
      }

    } catch (e) {
      log.warn("notify", "监听器异常", e);
      stopAutoHideWatcher(label);
    } finally {
        const s = hideWatchers.get(label);
        if (s) s.busy = false;
    }

  }, pollIntervalMs);

  hideWatchers.set(label, { intervalId, busy: false, lastKnownWindowRect: null } as WatcherState);
  log.info("notify", "自动隐藏监听器已启动", { label, intervalId, pollIntervalMs, trayAnchor });
}

/**
 * Stop auto-hide watcher
 */
export function stopAutoHideWatcher(label: string) {
  const state = hideWatchers.get(label);
  if (state) {
    clearInterval(state.intervalId);
    if (state.hideTimerId) clearTimeout(state.hideTimerId);
    hideWatchers.delete(label);
  }
}

/**
 * Show or Create Notify Window
 */
export const showOrCreateNotifyWindow = async (chatCount: number, options: NotifyOptions) => {
  if (chatCount <= 0) {
    log.warn("notify", "消息数为 0，忽略");
    return;
  }

  const width = 220;
  const height = 70 + Math.min(chatCount, 6) * 48;
  const label = StoresEnum.NOTIFY;

  // Calculate Position
  const rawPos = options?.rect?.position ?? { x: options?.x, y: options?.y };
  const rawSize = options?.rect?.size ?? { width: options?.width, height: options?.height };
  
  // Tray Center X or Screen Right (fallback)
  let targetX: number;
  if (rawPos && typeof rawPos.x === "number") {
      const trayX = toCss(rawPos.x);
      targetX = Math.round(trayX - width / 2);
  } else {
      targetX = window.screen.width - width / 2;
  }
  // Clamp X
  targetX = Math.max(0, Math.min(window.screen.width - width, targetX));
  
  // Y is always bottom - height
  const targetY = screen.availHeight - height;

  try {
    let win = await getWindow(label);

    if (!win) {
        const config = {
            title: "消息通知",
            url: "/notify",
            width, height, x: targetX, y: targetY,
            resizable: false, decorations: false, alwaysOnTop: true, transparent: false, shadow: false
        };
        win = await createWebviewWindow(label, config, { focus: true, show: true });
        log.info("notify", "通知窗口已创建", label);
    } else {
        await Promise.all([
            win.setAlwaysOnTop(true),
            win.setSize(new LogicalSize(width, height)),
            win.setPosition(new LogicalPosition(targetX, targetY)),
            win.show(),
            win.setFocus()
        ]);
        win.setContentProtected(true).catch(e => log.warn("notify", "设置内容保护失败", e));
        log.info("notify", "通知窗口已更新", { x: targetX, y: targetY, width, height });
    }

    // Start Watcher after delay
    setTimeout(() => {
        const trayRectRaw: PartialRect | null = (rawPos && typeof rawPos.x === "number" && typeof rawPos.y === "number")
            ? { x: rawPos.x, y: rawPos.y, width: rawSize?.width, height: rawSize?.height }
            : null;
        startAutoHideWatcher(label, trayRectRaw);
    }, 300);

  } catch (e) {
      log.error("notify", "显示通知窗口失败", e);
  }
};

/**
 * Close Notify Window
 */
export const CloseNotifyWindow = async () => {
    const label = StoresEnum.NOTIFY;
    try {
        const closed = await closeWindow(label);
        if (closed) {
            stopAutoHideWatcher(label);
            log.info("notify", "通知窗口已关闭");
        }
    } catch (e) { log.warn("notify", "关闭通知窗口失败", e); }
};

/**
 * Hide Notify Window
 */
export const hideNotifyWindow = async (label: string = StoresEnum.NOTIFY) => {
    try {
        const hidden = await hideWindow(label);
        if (hidden) {
            stopAutoHideWatcher(label);
            log.info("notify", "通知窗口已隐藏");
        }
    } catch (e) { log.warn("notify", "隐藏通知窗口失败", e); }
};

/**
 * Immediate hide check (e.g. on blur)
 */
export const calculateHideNotifyWindow = async (event: NotifyOptions) => {
    try {
        // Extract tray info
        const rawPos = event?.rect?.position ?? { x: event?.x, y: event?.y };
        const rawSize = event?.rect?.size ?? { width: event?.width, height: event?.height };
        
        // If basic pos missing, ignore
        if (!rawPos || typeof rawPos.x !== "number" || typeof rawPos.y !== "number") {
             log.warn("notify", "缺少托盘位置");
             return;
        }

        const trayRectCss = normalizeTrayRect({ ...rawPos, ...rawSize });
        if (!trayRectCss) return;

        const label = StoresEnum.NOTIFY;
        const win = await getWindow(label);
        if (!win || !(await win.isVisible())) return;

        // Get window rect with fallback to watcher's last known
        const watcherState = hideWatchers.get(label);
        const winRectCss = await getWindowCssRect(win, watcherState?.lastKnownWindowRect);

        // Bounds
        const bounds = calculateInteractionBounds(trayRectCss, winRectCss);

        await sleep(180);

        const { isOutside, mouse } = await isMouseOutside(bounds);
        if (isOutside && mouse) {
            log.info("notify", "检查后鼠标在外部，隐藏", { mouse, bounds });
            await hideNotifyWindow(label);
        } else {
            log.debug("notify", "鼠标在内部，保持打开");
        }

    } catch (e) {
        log.warn("notify", "计算隐藏通知窗口失败", e);
    }
};

/** Detect OS */
export const detectOS = (): string => {
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua)) return "iOS";
  if (/Macintosh|Mac OS X/.test(ua)) return "macOS";
  if (/Windows/.test(ua)) return "Windows";
  if (/Linux/.test(ua)) return "Linux";
  return "Unknown OS";
};

export default {
  showOrCreateNotifyWindow,
  CloseNotifyWindow,
  hideNotifyWindow,
  calculateHideNotifyWindow,
  detectOS
};
