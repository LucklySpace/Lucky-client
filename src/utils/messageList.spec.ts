import { describe, expect, it } from "vitest";
import { upsertOrderedWindowed } from "./messageList";

type Msg = { messageId: string; sequence: number; text?: string };
const seqs = (list: Msg[]) => list.map(m => m.sequence);

describe("upsertOrderedWindowed", () => {
  it("顺序到达直接追加", () => {
    const list: Msg[] = [];
    upsertOrderedWindowed(list, { messageId: "1", sequence: 1 }, 100);
    upsertOrderedWindowed(list, { messageId: "2", sequence: 2 }, 100);
    expect(seqs(list)).toEqual([1, 2]);
  });

  it("乱序到达按 sequence 定位插入", () => {
    const list: Msg[] = [
      { messageId: "1", sequence: 1 },
      { messageId: "3", sequence: 3 },
    ];
    const r = upsertOrderedWindowed(list, { messageId: "2", sequence: 2 }, 100);
    expect(seqs(list)).toEqual([1, 2, 3]);
    expect(r.deduped).toBe(false);
  });

  it("重复 messageId 去重并原地替换为最新", () => {
    const list: Msg[] = [{ messageId: "1", sequence: 1, text: "old" }];
    const r = upsertOrderedWindowed(list, { messageId: "1", sequence: 1, text: "new" }, 100);
    expect(list).toHaveLength(1);
    expect(list[0].text).toBe("new");
    expect(r.deduped).toBe(true);
  });

  it("超出窗口裁剪最旧", () => {
    const list: Msg[] = [];
    for (let i = 1; i <= 5; i++) {
      upsertOrderedWindowed(list, { messageId: String(i), sequence: i }, 3);
    }
    expect(seqs(list)).toEqual([3, 4, 5]);
  });

  it("sequence 为 0/缺失时按追加处理，不误判为乱序", () => {
    const list: Msg[] = [{ messageId: "1", sequence: 5 }];
    upsertOrderedWindowed(list, { messageId: "2", sequence: 0 }, 100);
    expect(list.map(m => m.messageId)).toEqual(["1", "2"]);
  });
});
