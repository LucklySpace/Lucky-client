import { logger } from "@/hooks/useLogger";
import { openPath as tauriOpenPath } from "@tauri-apps/plugin-opener";

/**
 * 系统打开能力封装。
 *
 * 仅保留“打开文件或目录”这一安全语义，避免把任意命令执行能力暴露给前端调用方。
 */
class Shell {
  /**
   * 打开文件或目录（根据平台自动选择命令）
   * @param path 文件或目录路径
   * @returns Promise<void>
   * @throws 不支持的平台或执行失败时抛出错误
   */
  async openPath(path: string): Promise<void> {
    try {
      await tauriOpenPath(path);
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : "未知错误";
      logger.error("shell", `打开路径失败: ${path}`, error);
      throw new Error(`打开路径失败。错误: ${errorMsg}`);
    }
  }
}

export default Shell;
