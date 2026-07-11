import { StoresEnum } from "@/constants/index";
import { logger } from "@/hooks/useLogger";
import { closeWindow, createWebviewWindow, getWindow, showAndFocus } from "@/windows/utils";
import { platform as appPlatform } from "@tauri-apps/plugin-os";
import type { Window } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/window";

const MAIN_WINDOW_LOGIN = {
  title: "Login",
  url: "/login",
  width: 280,
  height: 400,
  resizable: false,
};

const MAIN_WINDOW_MESSAGE = {
  title: "Lucky",
  url: "/message",
  width: 950,
  height: 650,
  resizable: true,
};

type MainWindowMode = "login" | "message";

const getMainWindow = async (): Promise<Window | null> => getWindow(StoresEnum.MAIN);

const getModeConfig = (mode: MainWindowMode) => {
  return mode === "login" ? MAIN_WINDOW_LOGIN : MAIN_WINDOW_MESSAGE;
};

const isMacPlatform = () => appPlatform() === "macos";

const applyMode = async (mainWindow: Window, mode: MainWindowMode) => {
  const config = getModeConfig(mode);
  const isMac = isMacPlatform();
  await mainWindow.setTitle(config.title);
  await mainWindow.setResizable(config.resizable);
  await mainWindow.setDecorations(isMac);
  await mainWindow.setMinSize(new LogicalSize(config.width, config.height));
  await mainWindow.setSize(new LogicalSize(config.width, config.height));
  await mainWindow.center();
  await mainWindow.show();
  await mainWindow.unminimize();
  await mainWindow.setFocus();
};

export async function CreateMainWindow(mode: MainWindowMode = "message") {
  const existingWindow = await getMainWindow();
  if (existingWindow) {
    await applyMode(existingWindow, mode);
    return;
  }

  const config = getModeConfig(mode);

  try {
    const isMac = isMacPlatform();
    await createWebviewWindow(StoresEnum.MAIN, {
      title: config.title,
      url: config.url,
      width: config.width,
      height: config.height,
      minWidth: config.width,
      minHeight: config.height,
      center: true,
      resizable: config.resizable,
      // macOS 原生交通灯；Windows/Linux 无边框并交给前端 System 控制
      decorations: isMac,
      titleBarStyle: isMac ? "overlay" : undefined,
      hiddenTitle: isMac ? true : undefined,
      alwaysOnTop: false,
      visible: true
    }, { focus: true, show: true });
  } catch (error) {
    logger.warn("main", "创建主窗口失败", error);
  }
}

export const SwitchMainWindowToLogin = async () => {
  const mainWindow = await getMainWindow();
  if (!mainWindow) return;
  await applyMode(mainWindow, "login");
};

export const SwitchMainWindowToMessage = async () => {
  const mainWindow = await getMainWindow();
  if (!mainWindow) return;
  await applyMode(mainWindow, "message");
};

export const CloseMainWindow = async () => {
  await closeWindow(StoresEnum.MAIN);
};

export const ShowMainWindow = async () => {
  await showAndFocus(StoresEnum.MAIN);
};

export const antiScreenshot = async () => {
  const mainWindow = await getMainWindow();
  if (mainWindow) {
    try {
      await mainWindow.setContentProtected(true);
    } catch (e) {
      logger.warn("main", "setContentProtected 可能在某些平台不可用", e);
    }
  }
};

export const appIsMinimizedOrHidden = async (): Promise<boolean> => {
  try {
    const mainWindow = await getMainWindow();
    if (!mainWindow) return false;
    const isMinimized = await mainWindow.isMinimized();
    const isVisible = await mainWindow.isVisible();
    return isMinimized || !isVisible;
  } catch (error) {
    logger.error("main", "检查窗口最小化或隐藏状态失败", error);
    return false;
  }
};

export default { CreateMainWindow, CloseMainWindow };
