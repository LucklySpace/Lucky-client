/**
 * 插件配置模型
 * 参考 snow-shot: src/types/components/pluginService.ts
 */

import { join } from "@tauri-apps/api/path";
import type { PluginItem } from "@/types/plugin";

export class PluginConfig {
  /** 已注册插件映射表 */
  plugins: Map<string, PluginItem> = new Map();

  /** 资源包版本 */
  version = "";

  /** 插件安装根目录 */
  pluginInstallDir = "";

  /** 插件下载缓存目录 */
  pluginDownloadDir = "";

  /** 远程下载服务 URL */
  pluginDownloadServiceUrl = "";

  constructor(
    plugins: PluginItem[],
    version: string,
    pluginInstallDir: string,
    pluginDownloadDir: string,
    pluginDownloadServiceUrl: string
  ) {
    this.plugins = new Map(plugins.map(plugin => [plugin.id, plugin]));
    this.version = version;
    this.pluginInstallDir = pluginInstallDir;
    this.pluginDownloadDir = pluginDownloadDir;
    this.pluginDownloadServiceUrl = pluginDownloadServiceUrl;
  }

  /** 获取指定插件的安装目录绝对路径 */
  async getPluginDirPath(name: string): Promise<string> {
    const pluginId = this.plugins.get(name)?.id ?? "";
    if (!pluginId) {
      throw new Error(`[PluginConfig] unknown plugin: ${name}`);
    }
    return join(this.pluginInstallDir, this.version, pluginId);
  }
}
