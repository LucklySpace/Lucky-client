import { logger } from "@/hooks/useLogger";
import { StoresEnum } from "@/constants/index";
import { closeWindow, createWebviewWindow, destroyWindow, getWindow, showAndFocus, withWindow } from "@/windows/utils";

/**
 * 创建截屏界面
 * @param width screen.availWidth
 * @param height screen.availHeight
 */
export async function CreateRecordWindow(width: number, height: number) {
  try {
    const [mainWindow, existingWindow] = await Promise.all([
      getWindow(StoresEnum.MAIN),
      getWindow(StoresEnum.RECORD)
    ]);

    // 关闭已有窗口，防止重复创建
    if (existingWindow) {
      await destroyWindow(StoresEnum.RECORD);
    }

    // 最小化主窗口
    await mainWindow?.minimize();

    const webview = await createWebviewWindow(StoresEnum.RECORD, {
      url: "/record",
      width: width,
      height: height,
      center: true,
      resizable: false,
      decorations: false,
      alwaysOnTop: false,
      transparent: true,
      fullscreen: true,
      maximized: true,
      shadow: false,
      skipTaskbar: false,
      focus: true,
      visible: false
    });

    logger.debug("record", "录屏窗口已创建");

    await webview.setAlwaysOnTop(true);
    await webview.setFullscreen(true);
    await webview.show();
    await webview.setFocus();

    logger.debug("record", "录屏窗口配置完成");

    void webview.onCloseRequested(async () => {
      logger.debug("record", "录屏窗口正在关闭");
      try {
        // 恢复主窗口
        await showAndFocus(StoresEnum.MAIN);
        logger.debug("record", "主窗口已恢复");
      } catch (restoreError) {
        logger.error("record", "恢复主窗口失败", restoreError);
      }
    });

    return webview;
  } catch (error) {
    logger.error("record", "创建录屏窗口失败", error);
    await showAndFocus(StoresEnum.MAIN);
    throw error;
  }
}

/**
 * 关闭窗口
 */
export const CloseRecordWindow = async () => {
  try {
    const closed = await closeWindow(StoresEnum.RECORD);
    if (closed) {
      await showAndFocus(StoresEnum.MAIN);
      logger.debug("record", "录屏窗口已关闭，主窗口已恢复");
      return;
    }
    logger.warn("record", "录屏窗口不存在或已关闭");
  } catch (error) {
    logger.error("record", "关闭录屏窗口失败", error);
  }
};

/**
 * 隐藏窗口
 */
export const HideRecordWindow = async () => {
  try {
    const ok = await withWindow(StoresEnum.RECORD, win => win.hide());
    if (!ok) logger.warn("record", "录屏窗口不存在，无法隐藏");
  } catch (error) {
    logger.error("record", "隐藏录屏窗口失败", error);
  }
};

/**
 * 显示窗口
 */
export const ShowRecordWindow = async () => {
  try {
    const ok = await withWindow(StoresEnum.RECORD, async win => {
      await win.show();
      await win.setFocus();
      await win.setAlwaysOnTop(true);
    });
    if (!ok) logger.warn("record", "录屏窗口不存在，无法显示");
  } catch (error) {
    logger.error("record", "显示录屏窗口失败", error);
  }
};

export default { CreateRecordWindow, CloseRecordWindow, HideRecordWindow, ShowRecordWindow };
