/**
 * 统一日志文案（启动与模块生命周期）
 *
 * 约定：
 * - 模块 tag：小写英文简称（core / db / ws / pinia-sync）
 * - 动作描述：中文，动词 + 宾语（如「数据库初始化」）
 * - 耗时：附在句末，格式为「（N ms）」
 */

export const boot = {
  start: (action: string) => `${action}开始`,
  done: (action: string, ms?: number) =>
    ms === undefined ? `${action}完成` : `${action}完成（${ms} ms）`,
  fail: (action: string, ms?: number) =>
    ms === undefined ? `${action}失败` : `${action}失败（${ms} ms）`,
  skip: (reason: string) => `已跳过：${reason}`,
} as const;

export type BootLogger = Pick<
  ReturnType<typeof import("@/hooks/useLogger").useLogger>,
  "prettySuccess" | "prettyError"
>;

/** 带耗时的异步启动步骤 */
export async function withBootTiming<T>(
  tag: string,
  action: string,
  fn: () => Promise<T>,
  log: BootLogger
): Promise<T> {
  const t0 = performance.now();
  try {
    const result = await fn();
    log.prettySuccess(tag, boot.done(action, Math.round(performance.now() - t0)));
    return result;
  } catch (err) {
    log.prettyError(tag, boot.fail(action, Math.round(performance.now() - t0)), err);
    throw err;
  }
}
