import { logger } from "@/hooks/useLogger";
import { createWebviewWindow, destroyWindow } from "@/windows/utils";

export async function openOverlay(x: number, y: number) {
  await destroyWindow("overlay");

  const overlay = await createWebviewWindow("overlay", {
    url: "/overlay", // 你的 Vue 页面
    width: 300,
    height: 200,
    x,
    y,
    transparent: true, // 背景透明
    decorations: false, // 去掉标题栏
    resizable: false,
    alwaysOnTop: true, // 永远置顶
    skipTaskbar: true, // 不显示在任务栏
    shadow: false // 不要窗口阴影（更像浮层）
  });

  logger.debug("overlay", "浮层窗口已创建");

  return overlay;
}
