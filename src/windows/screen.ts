import { StoresEnum } from "@/constants/index";
import { logger } from "@/hooks/useLogger";
import { useI18n } from "@/i18n";
import type { MultiScreenInfo } from "@/views/screen/hooks/types";
import { closeWindow, createWebviewWindow, destroyWindow, getWindow, showAndFocus, withWindow } from "@/windows/utils";
import { invoke } from "@tauri-apps/api/core";
import { ElMessage } from "element-plus";

/**
 * 确认已获得屏幕录制权限（仅 macOS 生效）。
 *
 * 无权限时，系统截图只能截到桌面壁纸与本应用自身窗口，其它应用窗口会被过滤，
 * 表现为“截图没内容/只有壁纸”。此处直接触发 macOS **原生**授权弹窗
 * （CGRequestScreenCaptureAccess），并轻提示用户授权后需重启应用。
 *   
 *  系统设置 → 隐私与安全性 → 屏幕录制
 *  macOS 的 TCC 权限系统有个硬限制:CGRequestScreenCaptureAccess 的原生弹窗,每个 app 一生只弹一次。
 *  一旦系统 TCC 数据库里有了 Lucky 的记录(哪怕是"未授权"),之后再调用不会再弹原生窗
 *  清除权限命令: tccutil reset ScreenCapture com.xy.im
 *
 * @returns 是否可以继续截图
 */
async function ensureScreenCapturePermission(): Promise<boolean> {
  // 旧版本或非 macOS：命令不存在/恒 true，均视为放行，避免阻断截图
  const granted = await invoke<boolean>("check_screen_capture_permission").catch(() => true);
  if (granted) return true;

  // 触发 macOS 原生「屏幕录制」授权弹窗（首次会由系统弹出，含“打开系统设置”入口）
  await invoke("request_screen_capture_permission").catch(() => { });

  // 屏幕录制权限授权后需重启应用才生效，给一次轻量提示（非阻塞）
  const t = (key: string) => (useI18n().i18n.global as { t?: (key: string) => string }).t?.(key) ?? key;
  ElMessage.warning(t("components.screen.permission.message"));
  return false;
}

// 重新导出类型以便外部使用
export type { DisplayInfo, MultiScreenInfo } from "@/views/screen/hooks/types";

/**
 * 获取多屏幕信息
 */
export async function getMultiScreenInfo(): Promise<MultiScreenInfo> {
  return await invoke<MultiScreenInfo>("get_display_info");
}

/**
 * 创建截图窗口（覆盖整个虚拟桌面）
 */
export async function CreateScreenWindow(width?: number, height?: number) {
  try {
    // 先确认屏幕录制权限，否则只能截到壁纸（其它应用窗口被系统隐私机制过滤）
    if (!(await ensureScreenCapturePermission())) return;

    const [mainWindow, existingWindow, screenInfo] = await Promise.all([
      getWindow(StoresEnum.MAIN),
      getWindow(StoresEnum.SCREEN),
      getMultiScreenInfo(),
    ]);

    if (existingWindow) {
      await destroyWindow(StoresEnum.SCREEN);
    }

    // 用 hide 而非 minimize：立即将主窗口移出屏幕（无最小化动画残留），
    // 确保随后的原生截屏不会把主窗口截进画面。
    await mainWindow?.hide();

    // 覆盖窗口以无边框、透明、铺满整个虚拟桌面的方式创建，并保持 visible:false；
    // 由截图页面在“先截屏、后显示”流程中完成截图后再自行 show（见 useScreenshot.start）。
    // 注意：不使用 fullscreen —— macOS 上会创建独立全屏 Space 导致无法正确截图。
    const webview = await createWebviewWindow(StoresEnum.SCREEN, {
      url: "/screen",
      width: width ?? screenInfo.virtual_width,
      height: height ?? screenInfo.virtual_height,
      x: screenInfo.virtual_x,
      y: screenInfo.virtual_y,
      title: StoresEnum.SCREEN,
      resizable: false,
      decorations: false,
      alwaysOnTop: true,
      transparent: true,
      fullscreen: false,
      maximized: false,
      shadow: false,
      skipTaskbar: true,
      focus: true,
      visible: false,
    }, { recreate: false });

    void webview.onCloseRequested(async () => {
      await showAndFocus(StoresEnum.MAIN);
    });
  } catch (error) {
    logger.error("screen", "创建截图窗口失败", error);
    // 主窗口已 hide，创建失败时必须恢复
    await showAndFocus(StoresEnum.MAIN);
  }
}

/**
 * 关闭窗口
 */
export const CloseScreenWindow = async () => {
  try {
    const closed = await closeWindow(StoresEnum.SCREEN);
    if (!closed) logger.warn("screen", "截图窗口不可用，无法关闭");
  } catch (error) {
    logger.error("screen", "关闭截图窗口失败", error);
  }
};

/**
 * 隐藏窗口
 */
export const HideScreenWindow = async () => {
  try {
    const ok = await withWindow(StoresEnum.SCREEN, win => win.hide());
    if (!ok) logger.warn("screen", "截图窗口不可用，无法隐藏");
  } catch (error) {
    logger.error("screen", "隐藏截图窗口失败", error);
  }
};

/**
 * 显示窗口
 */
export const ShowScreenWindow = async () => {
  try {
    const ok = await withWindow(StoresEnum.SCREEN, async win => {
      await win.show();
      await win.setFocus();
    });
    if (!ok) logger.warn("screen", "截图窗口不可用，无法显示");
  } catch (error) {
    logger.error("screen", "显示截图窗口失败", error);
  }
};

export default { CreateScreenWindow, CloseScreenWindow, HideScreenWindow, ShowScreenWindow };
