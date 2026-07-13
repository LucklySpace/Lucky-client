import { describe, expect, it } from "vitest";
import { nextHistoryCursor } from "./historySync";

const LIMIT = 100;
const decide = (over: Partial<Parameters<typeof nextHistoryCursor>[0]>) =>
  nextHistoryCursor({ cursor: 0, pageMax: 0, pageSize: LIMIT, pageLimit: LIMIT, ...over });

describe("nextHistoryCursor 终止条件", () => {
  it("满页且序号推进 → 继续，游标推进到 pageMax", () => {
    expect(decide({ cursor: 0, pageMax: 100, pageSize: LIMIT })).toEqual({ done: false, nextCursor: 100 });
    expect(decide({ cursor: 100, pageMax: 200, pageSize: LIMIT })).toEqual({ done: false, nextCursor: 200 });
  });

  it("① 序号未推进（pageMax <= cursor）→ 停止，防死循环", () => {
    expect(decide({ cursor: 500, pageMax: 500, pageSize: LIMIT })).toEqual({ done: true, nextCursor: 500 });
    expect(decide({ cursor: 500, pageMax: 400, pageSize: LIMIT })).toEqual({ done: true, nextCursor: 500 });
  });

  it("② 不足一页 → 到达历史末尾，停止", () => {
    expect(decide({ cursor: 200, pageMax: 250, pageSize: 50 })).toEqual({ done: true, nextCursor: 250 });
  });
});

// 端到端模拟：用纯函数驱动一次完整分页，验证从某起点拉到历史末尾、无缺口无死循环。
describe("分页序列模拟", () => {
  /** 模拟服务端：全量 sequence 为 [1..total]，返回 sequence>cursor 的升序一页。 */
  function serverPage(cursor: number, total: number, limit: number): number[] {
    const out: number[] = [];
    for (let s = cursor + 1; s <= total && out.length < limit; s++) out.push(s);
    return out;
  }

  function run(total: number, start: number, limit = LIMIT): number[] {
    const pulled: number[] = [];
    let cursor = start;
    for (let guard = 0; guard < 10_000; guard++) {
      const page = serverPage(cursor, total, limit);
      if (page.length === 0) break;
      pulled.push(...page);
      const d = nextHistoryCursor({ cursor, pageMax: Math.max(...page), pageSize: page.length, pageLimit: limit });
      if (d.done) break;
      cursor = d.nextCursor;
    }
    return pulled;
  }

  it("本地空 → 从 0 全量恢复 [1..1000]，无缺口无重复", () => {
    const pulled = run(1000, 0);
    expect(pulled[0]).toBe(1);
    expect(pulled.at(-1)).toBe(1000);
    expect(new Set(pulled).size).toBe(1000);
  });

  it("本地有前缀 [1..500] → 从 max=500 增量拉 [501..1000]", () => {
    const pulled = run(1000, 500);
    expect(pulled).toEqual(Array.from({ length: 500 }, (_, i) => 501 + i));
  });

  it("已是最新（start=total）→ 不拉任何", () => {
    expect(run(1000, 1000)).toEqual([]);
  });
});
