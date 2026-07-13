import { invoke } from "@tauri-apps/api/core";
import { logger } from "@/hooks/useLogger";

/**
 * 弹出系统桌面通知（原生 notify-rust，绕过 webview——后台/最小化时也能弹窗 + 响系统提示音）。
 * fire-and-forget：失败仅告警，不影响主流程。
 */
export async function showDesktopNotification(title: string, body: string, target?: string): Promise<void> {
  try {
    await invoke("show_notification", {
      title: title || "新消息",
      body: (body || "").slice(0, 200),
      target: target ?? null, // 会话目标 id：点击通知后跳转到该会话（macOS）
    });
  } catch (e) {
    logger.warn("notify", "系统通知调用失败", e);
  }
}
