// @vitest-environment jsdom
// DatabaseManager 的多用户会话闸门：只有「当前已 setUserId 的用户」能访问库，
// 登出/切号 reset 后一律安全拒绝，杜绝多账号客户端「静默连到上一个用户库」的串号事故。
import { beforeEach, describe, expect, it } from "vitest";
import { DatabaseManager } from "./DatabaseManager";

describe("DatabaseManager · 多用户会话闸门", () => {
  beforeEach(async () => {
    await DatabaseManager.reset();
  });

  it("初始/复位后为未就绪，assertReady 抛错", () => {
    expect(DatabaseManager.isReady()).toBe(false);
    expect(() => DatabaseManager.assertReady()).toThrow(/userId required/);
  });

  it("setUserId 后进入就绪态", async () => {
    await DatabaseManager.setUserId("10001");
    expect(DatabaseManager.isReady()).toBe(true);
  });

  it("reset 复位为未就绪（登出/切号隔离基石）", async () => {
    await DatabaseManager.setUserId("10001");
    expect(DatabaseManager.isReady()).toBe(true);

    await DatabaseManager.reset();

    expect(DatabaseManager.isReady()).toBe(false);
    expect(() => DatabaseManager.assertReady()).toThrow();
  });

  it("未就绪时默认库连接被安全拒绝（不会静默连到上一个用户）", async () => {
    await expect(DatabaseManager.getInstance().query("SELECT 1"))
      .rejects.toThrow(/Database connection denied/);
  });

  it("setUserId 同值幂等，仍保持就绪", async () => {
    await DatabaseManager.setUserId("10001");
    await DatabaseManager.setUserId("10001");
    expect(DatabaseManager.isReady()).toBe(true);
  });

  it("切号：setUserId 从 A 换到 B 后仍就绪，reset 后归零", async () => {
    await DatabaseManager.setUserId("A");
    await DatabaseManager.setUserId("B");
    expect(DatabaseManager.isReady()).toBe(true);

    await DatabaseManager.reset();
    expect(DatabaseManager.isReady()).toBe(false);
  });
});
