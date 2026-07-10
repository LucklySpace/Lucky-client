/**
 * 插件 Tauri 命令封装
 * 与 snow-shot `src/commands/plugin.ts` 一一对应
 */

import { invoke } from "@tauri-apps/api/core";
import type { PluginStatusResult } from "@/types/plugin";

/** 初始化插件服务（注册目录、下载源等） */
export async function pluginInit(
  version: string,
  pluginInstallDir: string,
  pluginDownloadDir: string,
  pluginDownloadServiceUrl: string
): Promise<void> {
  await invoke("plugin_init", {
    version,
    pluginInstallDir,
    pluginDownloadDir,
    pluginDownloadServiceUrl
  });
}

/** 获取所有已注册插件的当前状态 */
export async function pluginGetPluginsStatus(): Promise<PluginStatusResult[]> {
  return invoke<PluginStatusResult[]>("plugin_get_plugins_status");
}

/** 向前端服务注册一个插件及其必需文件列表 */
export async function pluginRegisterPlugin(name: string, fileList: string[]): Promise<void> {
  await invoke("plugin_register_plugin", { name, fileList });
}

/** 安装插件；force=true 时强制重新下载安装 */
export async function pluginInstallPlugin(name: string, force = false): Promise<void> {
  await invoke("plugin_install_plugin", { name, force });
}

/** 卸载插件 */
export async function pluginUninstallPlugin(name: string): Promise<void> {
  await invoke("plugin_uninstall_plugin", { name });
}

/** 获取插件安装目录绝对路径 */
export async function pluginGetPluginDirPath(name: string): Promise<string> {
  return invoke<string>("plugin_get_plugin_dir_path", { name });
}
