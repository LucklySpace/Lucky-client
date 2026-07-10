/**
 * 插件相关类型定义
 * 与 Rust 端 `src-tauri/src/plugin/plugin.rs` 及 snow-shot 前端类型对齐
 */

/** 插件生命周期状态 */
export enum PluginStatus {
  NotInstalled = "NotInstalled",
  Installed = "Installed",
  Downloading = "Downloading",
  Unzipping = "Unzipping",
  Uninstalling = "Uninstalling"
}

/** 单个插件的状态查询结果（Tauri invoke 返回值） */
export interface PluginStatusResult {
  name: string;
  status: PluginStatus;
}

/** 插件注册项：id + 安装后需存在的文件列表 */
export interface PluginItem {
  id: string;
  file_list: string[];
}

/** 插件状态映射表，key 为插件 id */
export type PluginStatusRecord = Record<string, PluginStatusResult>;

/** 插件元信息（用于设置页展示） */
export interface PluginMeta {
  id: string;
  /** 可选外链（官网 / 开源仓库） */
  link?: string;
}
