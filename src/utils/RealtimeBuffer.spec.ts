import { describe, expect, it } from "vitest";
import { RealtimeBuffer } from "./RealtimeBuffer";

describe("RealtimeBuffer 初始化期实时事件闸门", () => {
  it("闸门关闭时缓冲消息，drain 后按 FIFO 放行", () => {
    const b = new RealtimeBuffer<number>();
    expect(b.isOpen).toBe(false);
    expect(b.offer(1)).toBe(true);
    expect(b.offer(2)).toBe(true);
    expect(b.offer(3)).toBe(true);
    expect(b.size()).toBe(3);

    const drained = b.drain();
    expect(drained).toEqual([1, 2, 3]); // 保序
    expect(b.isOpen).toBe(true);
    expect(b.size()).toBe(0);
  });

  it("闸门放行后 offer 恒返回 false（应立即处理）", () => {
    const b = new RealtimeBuffer<number>();
    b.drain();
    expect(b.offer(1)).toBe(false);
    expect(b.size()).toBe(0);
  });

  it("drain 幂等：重复调用返回空", () => {
    const b = new RealtimeBuffer<number>();
    b.offer(1);
    expect(b.drain()).toEqual([1]);
    expect(b.drain()).toEqual([]);
  });

  it("溢出保护：达上限后不再吞，offer 返回 false 交调用方立即处理（不丢消息）", () => {
    const b = new RealtimeBuffer<number>(2);
    expect(b.offer(1)).toBe(true);
    expect(b.offer(2)).toBe(true);
    expect(b.offer(3)).toBe(false); // 满 → 不缓冲
    expect(b.size()).toBe(2);
  });

  it("reset 复位为未放行、空缓冲（登出/切号）", () => {
    const b = new RealtimeBuffer<number>();
    b.offer(1);
    b.drain();
    expect(b.isOpen).toBe(true);

    b.reset();
    expect(b.isOpen).toBe(false);
    expect(b.size()).toBe(0);
    expect(b.offer(9)).toBe(true); // 复位后重新缓冲
  });
});
