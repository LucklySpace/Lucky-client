// 数据层已全迁 Rust 数据核（src-tauri/src/data）；本文件仅保留：登录期用户隔离设置、
// 中文分词（搜索用）。旧 JS ORM 引擎与 mapper 空壳已删。
import { DatabaseManager } from "./orm/core/DatabaseManager";
import Segmenter from "./orm/core/Segmenter";

/** 分页结果（历史/搜索命令沿用） */
export interface PageResult<T> {
  records?: T[] | null;
  total?: number;
  page?: number;
  size?: number;
}

/**
 * 登录时设置当前用户（用户隔离）。业务数据表由 Rust 数据核按 uid 建/读，
 * 此处仅设 userId 作为登录门控（见 {@link DatabaseManager}）。
 */
export async function initDatabase(userId: string): Promise<void> {
  if (!userId || !String(userId).trim()) {
    throw new Error("initDatabase: invalid userId");
  }
  DatabaseManager.setUserId(userId);
}

export { Segmenter };
