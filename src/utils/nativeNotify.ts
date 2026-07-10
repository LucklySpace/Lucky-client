import { invoke } from "@tauri-apps/api/core";

/**
 * Tauri 原生桌面通知（系统级）。
 *
 * <p>直接经 core `invoke` 调用 notification 插件命令，避免额外 JS 依赖；插件未启用/无权限/非桌面环境时
 * 返回 {@code false}，由调用方兜底应用内提示。首次会向系统申请通知权限。
 */
export async function sendNativeNotification(title: string, body: string): Promise<boolean> {
  try {
    let granted = await invoke<boolean>("plugin:notification|is_permission_granted");
    if (!granted) {
      const permission = await invoke<string>("plugin:notification|request_permission");
      granted = permission === "granted";
    }
    if (!granted) return false;
    await invoke("plugin:notification|notify", { options: { title, body } });
    return true;
  } catch {
    // 插件未注册 / 权限被拒 / 环境不支持 → 交调用方降级
    return false;
  }
}
