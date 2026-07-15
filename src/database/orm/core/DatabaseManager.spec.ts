// DatabaseManager 的多用户会话闸门：只有「当前已 setUserId 的用户」为就绪态，
// 登出/切号 reset 后归零。本地库读写已全归 Rust 数据核，前端此类仅剩登录门控。
import { beforeEach, describe, expect, it } from "vitest";
import { DatabaseManager } from "./DatabaseManager";

describe("DatabaseManager · 多用户会话闸门", () => {
  beforeEach(() => {
    DatabaseManager.reset();
  });

  it("初始/复位后为未就绪，assertReady 抛错", () => {
    expect(DatabaseManager.isReady()).toBe(false);
    expect(() => DatabaseManager.assertReady()).toThrow(/userId required/);
  });

  it("setUserId 后进入就绪态", () => {
    DatabaseManager.setUserId("10001");
    expect(DatabaseManager.isReady()).toBe(true);
  });

  it("reset 复位为未就绪（登出/切号隔离基石）", () => {
    DatabaseManager.setUserId("10001");
    expect(DatabaseManager.isReady()).toBe(true);

    DatabaseManager.reset();

    expect(DatabaseManager.isReady()).toBe(false);
    expect(() => DatabaseManager.assertReady()).toThrow();
  });

  it("setUserId 同值幂等，仍保持就绪", () => {
    DatabaseManager.setUserId("10001");
    DatabaseManager.setUserId("10001");
    expect(DatabaseManager.isReady()).toBe(true);
  });

  it("切号：setUserId 从 A 换到 B 后仍就绪，reset 后归零", () => {
    DatabaseManager.setUserId("A");
    DatabaseManager.setUserId("B");
    expect(DatabaseManager.isReady()).toBe(true);

    DatabaseManager.reset();
    expect(DatabaseManager.isReady()).toBe(false);
  });
});
