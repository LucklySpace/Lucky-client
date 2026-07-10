import { StoresEnum } from "@/constants/index";
import { logger } from "@/hooks/useLogger";
import { closeWindow, createWebviewWindow, getWindow, showAndFocus } from "@/windows/utils";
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

const applyMode = async (mainWindow: Window, mode: MainWindowMode) => {
  const config = getModeConfig(mode);
  await mainWindow.setTitle(config.title);
  await mainWindow.setResizable(config.resizable);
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
    await createWebviewWindow(StoresEnum.MAIN, {
      title: config.title,
      url: config.url,
      width: config.width,
      height: config.height,
      minWidth: config.width,
      minHeight: config.height,
      center: true,
      resizable: config.resizable,
      // 原生窗口装饰：macOS 交通灯 Overlay（JS API 用小写 'overlay'），Win/Linux 原生标题栏
      decorations: true,
      titleBarStyle: "overlay",
      hiddenTitle: true,
      alwaysOnTop: false,
      visible: true
    }, { focus: true, show: true });
    // 交通灯位置由 tauri.conf.json 的 trafficLightPosition 原生配置（Tauri 2.4+），此处无需处理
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
