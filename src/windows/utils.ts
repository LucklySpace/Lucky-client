import { logger } from "@/hooks/useLogger";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Window } from "@tauri-apps/api/window";

type MaybeWindow = Window | null;
type WebviewWindowOptions = NonNullable<ConstructorParameters<typeof WebviewWindow>[1]>;

interface CreateWebviewWindowOptions {
  focus?: boolean;
  recreate?: boolean;
  show?: boolean;
  timeoutMs?: number;
  waitForCreated?: boolean;
}

const windowCache = new Map<string, Window>();
const creatingWindows = new Map<string, Promise<WebviewWindow>>();

async function isLiveWindow(win: Window): Promise<boolean> {
  try {
    await win.isVisible();
    return true;
  } catch {
    return false;
  }
}

function rememberWindow(win: Window): Window {
  windowCache.set(win.label, win);
  return win;
}

export async function getWindow(label: string, useCache = true): Promise<MaybeWindow> {
  if (useCache) {
    const cached = windowCache.get(label);
    if (cached) {
      if (await isLiveWindow(cached)) return cached;
      windowCache.delete(label);
    }
  }

  try {
    const win = await Window.getByLabel(label);
    if (win) {
      return rememberWindow(win);
    }
  } catch {
    // ignore: window may not exist yet
  }

  return null;
}

export function clearWindowCache(label: string): void {
  windowCache.delete(label);
}

export async function waitForWebviewReady(
  webview: WebviewWindow,
  timeoutMs = 8000
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const settle = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (timeoutId) clearTimeout(timeoutId);
      callback();
    };

    timeoutId = setTimeout(() => {
      settle(() => reject(new Error(`等待窗口创建超时: ${webview.label}`)));
    }, timeoutMs);

    void webview.once("tauri://created", () => {
      settle(resolve);
    });

    // 兼容旧代码路径；官方 Tauri 2 WebviewWindow 使用 tauri://created。
    void webview.once("tauri://webview-created", () => {
      settle(resolve);
    });

    void webview.once("tauri://error", error => {
      settle(() => reject(error));
    });
  });
}

export async function createWebviewWindow(
  label: string,
  options: WebviewWindowOptions,
  createOptions: CreateWebviewWindowOptions = {}
): Promise<WebviewWindow> {
  const {
    focus = false,
    recreate = false,
    show = false,
    timeoutMs = 8000,
    waitForCreated = true,
  } = createOptions;

  if (recreate) {
    await destroyWindow(label);
  }

  const inFlight = creatingWindows.get(label);
  if (inFlight) return inFlight;

  const createTask = (async () => {
    const existingWindow = await getWindow(label, false);
    if (existingWindow) {
      if (show) await existingWindow.show();
      if (focus) {
        await existingWindow.unminimize();
        await existingWindow.setFocus();
      }
      return existingWindow as WebviewWindow;
    }

    const webview = new WebviewWindow(label, options);
    rememberWindow(webview);

    try {
      if (waitForCreated) await waitForWebviewReady(webview, timeoutMs);
      if (show) await webview.show();
      if (focus) {
        await webview.unminimize();
        await webview.setFocus();
      }
      return webview;
    } catch (error) {
      clearWindowCache(label);
      throw error;
    }
  })();

  creatingWindows.set(label, createTask);

  try {
    return await createTask;
  } finally {
    creatingWindows.delete(label);
  }
}

export async function withWindow(
  label: string,
  action: (win: Window) => Promise<void>,
  warnMessage?: string
): Promise<boolean> {
  const win = await getWindow(label);
  if (!win) {
    if (warnMessage) logger.warn("main", warnMessage);
    return false;
  }

  try {
    await action(win);
    return true;
  } catch (error) {
    if (warnMessage) logger.warn("main", warnMessage, error);
    return false;
  }
}

export async function showAndFocus(label: string): Promise<boolean> {
  return withWindow(label, async win => {
    await win.show();
    await win.unminimize();
    await win.setFocus();
  });
}

export async function hideWindow(label: string): Promise<boolean> {
  return withWindow(label, win => win.hide());
}

export async function closeWindow(label: string): Promise<boolean> {
  const closed = await withWindow(label, win => win.close());
  if (closed) clearWindowCache(label);
  return closed;
}

export async function destroyWindow(label: string): Promise<boolean> {
  const win = await getWindow(label, false);
  if (!win) return false;

  try {
    await win.destroy();
    return true;
  } catch (error) {
    logger.warn("main", `销毁窗口失败，尝试关闭: ${label}`, error);
    try {
      await win.close();
      return true;
    } catch (closeError) {
      logger.warn("main", `关闭窗口失败: ${label}`, closeError);
      return false;
    }
  } finally {
    clearWindowCache(label);
  }
}
