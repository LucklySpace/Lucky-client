// @vitest-environment jsdom
// 消息风暴压力测试：验证客户端消息摄入核心原语 MessageQueue 在高吞吐洪峰下的
// 正确性与非阻塞性——无丢失/无重复/保序、背压触发与自适应扩批、优先级不被饿死、
// 时间切片跨帧不独占事件循环、批处理器局部失败隔离、边生产边消费不丢。
//
// 说明：这是「可重复、确定性」的压测层，覆盖 WS→MainManager.handleMessage→MessageQueue 这一段。
// 真正的端到端洪峰（真 WS 下行 + SQLite messageId 幂等去重）需实机/集成环境，另行验证。
import { describe, expect, it } from "vitest";
import { MessageQueue, Priority, createPriorityQueue } from "./MessageQueue";

/** 轮询等待队列排空（真实 RAF 调度下用宏任务观察，避免独占事件循环） */
function waitDrained<T>(queue: MessageQueue<T>, timeoutMs = 20_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      if (queue.length() === 0) return resolve();
      if (Date.now() > deadline) return reject(new Error("waitDrained 超时"));
      setTimeout(tick, 2);
    };
    setTimeout(tick, 2);
  });
}

describe("MessageQueue · 消息风暴压力测试", () => {
  it("50k 洪峰：无丢失、无重复、严格保序（flushNow 强排空）", async () => {
    const processed: number[] = [];
    const queue = new MessageQueue<number>(
      {
        initialBatchSize: 64,
        maxBatchSize: 512,
        backpressureThreshold: 1000,
        scheduleInterval: 60_000, // 拉长自动调度，靠 flushNow 集中排空，结果确定
      },
      (batch) => { processed.push(...batch); },
    );

    const N = 50_000;
    const promises = Array.from({ length: N }, (_, i) => queue.push(i));
    expect(queue.isBackpressured()).toBe(true);

    await queue.flushNow();
    await expect(Promise.all(promises)).resolves.toHaveLength(N);

    expect(queue.length()).toBe(0);
    expect(processed).toHaveLength(N);        // 无丢失
    expect(new Set(processed).size).toBe(N);  // 无重复
    expect(processed[0]).toBe(0);             // 保序
    expect(processed.at(-1)).toBe(N - 1);
    for (let i = 1; i < N; i += 997) expect(processed[i]).toBe(i); // 抽样校验单调
  });

  it("背压：越阈值即报背压，且排空过程中自适应扩大批大小以加速消费", async () => {
    const queue = new MessageQueue<number>(
      {
        initialBatchSize: 8,
        maxBatchSize: 256,
        backpressureThreshold: 500,
        scheduleInterval: 60_000,
      },
      // 每批有轻微耗时，触发 adjustBatchSize 的“背压则扩批”分支
      (batch) => { let s = 0; for (const _ of batch) s++; void s; },
    );

    for (let i = 0; i < 5_000; i++) queue.push(i);
    expect(queue.isBackpressured()).toBe(true);
    const before = queue.getStats().currentBatchSize;

    await queue.flushNow();

    const after = queue.getStats();
    expect(after.pending).toBe(0);
    expect(after.processed).toBe(5_000);
    expect(after.currentBatchSize).toBeGreaterThan(before); // 自适应扩批发生
    expect(queue.isBackpressured()).toBe(false);
  });

  it("优先级：NORMAL 洪峰中插入的 URGENT/HIGH 优先出队，不被饿死", async () => {
    const processed: string[] = [];
    const queue = createPriorityQueue<string>(
      { initialBatchSize: 16, maxBatchSize: 64, scheduleInterval: 60_000 },
      (batch) => { processed.push(...batch); },
    );

    for (let i = 0; i < 10_000; i++) queue.push(`n-${i}`, Priority.NORMAL);
    // 洪峰堆积后插入控制类消息
    queue.push("urgent-1", Priority.URGENT);
    queue.push("high-1", Priority.HIGH);
    queue.push("urgent-2", Priority.URGENT);

    await queue.flushNow();

    const firstUrgent = processed.indexOf("urgent-1");
    const firstHigh = processed.indexOf("high-1");
    const anyNormalTail = processed.indexOf("n-9999");
    // 两条 URGENT 排在最前，HIGH 次之，且都远早于洪峰尾部
    expect(processed.slice(0, 2).sort()).toEqual(["urgent-1", "urgent-2"]);
    expect(firstHigh).toBe(2);
    expect(firstUrgent).toBeLessThan(anyNormalTail);
    expect(firstHigh).toBeLessThan(anyNormalTail);
    expect(new Set(processed).size).toBe(10_003); // 无重复无丢失
  });

  it("时间切片：真实 RAF 下洪峰跨多帧处理，排空前事件循环仍能调度其它宏任务", async () => {
    const processed: number[] = [];
    let batchCalls = 0;
    const queue = new MessageQueue<number>(
      { maxFrameTime: 4, initialBatchSize: 40, maxBatchSize: 160, backpressureThreshold: 5_000 },
      (batch) => {
        batchCalls++;
        // 每批模拟 ~1.5ms 真实处理，累计远超单帧预算 → 必然跨帧
        const start = performance.now();
        while (performance.now() - start < 1.5) { /* busy */ }
        processed.push(...batch);
      },
    );

    const N = 2_000;
    for (let i = 0; i < N; i++) queue.push(i);

    // 用 1ms setInterval 宏任务观察：若切片生效（帧间让出），必能捕捉到“部分排空”的中间态
    let sawPartialProgress = false;
    const monitor = setInterval(() => {
      const done = processed.length;
      if (done > 0 && done < N) sawPartialProgress = true;
    }, 1);

    await waitDrained(queue);
    clearInterval(monitor);

    expect(processed).toHaveLength(N);
    expect(new Set(processed).size).toBe(N);
    expect(processed[0]).toBe(0);
    expect(processed.at(-1)).toBe(N - 1);
    expect(batchCalls).toBeGreaterThan(1);       // 确实分了多批
    expect(sawPartialProgress).toBe(true);       // 帧间让出，未独占事件循环
  }, 20_000);

  it("批处理器局部抛错：仅所在批被 reject，其余消息照常完成", async () => {
    const BATCH = 10;
    const queue = new MessageQueue<number>(
      { initialBatchSize: BATCH, maxBatchSize: BATCH, scheduleInterval: 60_000 },
      (batch) => { if (batch.includes(-1)) throw new Error("boom"); },
    );

    const head = Array.from({ length: 500 }, (_, i) => queue.push(i));
    const poison = queue.push(-1);
    const tail = Array.from({ length: 500 }, (_, i) => queue.push(1_000 + i));

    await queue.flushNow();
    const results = await Promise.allSettled([...head, poison, ...tail]);

    await expect(poison).rejects.toThrow("boom");
    const rejected = results.filter((r) => r.status === "rejected").length;
    const fulfilled = results.filter((r) => r.status === "fulfilled").length;
    // 只有含毒批（≤BATCH 条）被拖累，其余全部成功
    expect(rejected).toBeGreaterThanOrEqual(1);
    expect(rejected).toBeLessThanOrEqual(BATCH);
    expect(fulfilled).toBeGreaterThanOrEqual(1_001 - BATCH);
    expect(queue.length()).toBe(0);
  });

  it("边生产边消费：排空过程中持续追加，最终全部处理且无重复", async () => {
    const processed: number[] = [];
    const queue = new MessageQueue<number>(
      { maxFrameTime: 4, initialBatchSize: 32, maxBatchSize: 128 },
      (batch) => { processed.push(...batch); },
    );

    const WAVES = 10;
    const PER_WAVE = 1_000;
    const total = WAVES * PER_WAVE;
    let pushed = 0;

    await new Promise<void>((resolve) => {
      const pump = () => {
        for (let i = 0; i < PER_WAVE; i++) queue.push(pushed++);
        if (pushed < total) setTimeout(pump, 3); // 消费进行中继续灌入
        else resolve();
      };
      pump();
    });

    await waitDrained(queue);

    expect(processed).toHaveLength(total);
    expect(new Set(processed).size).toBe(total);
    expect(processed[0]).toBe(0);
    expect(processed.at(-1)).toBe(total - 1);
  }, 20_000);

  it("吞吐基准：100k 洪峰排空，报告吞吐/平均延迟并守住性能地板", async () => {
    const queue = new MessageQueue<number>(
      { initialBatchSize: 64, maxBatchSize: 512, backpressureThreshold: 2_000, scheduleInterval: 60_000 },
      () => { /* 纯管线开销，聚焦队列本身吞吐 */ },
    );

    const N = 100_000;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) queue.push(i);
    await queue.flushNow();
    const elapsedMs = performance.now() - t0;

    const stats = queue.getStats();
    const throughput = Math.round((N / elapsedMs) * 1000);
    // 输出实测容量，便于回归对比（vitest 默认打印测试内 console）
    console.log(
      `[storm] 处理 ${N} 条耗时 ${elapsedMs.toFixed(1)}ms → 吞吐≈${throughput.toLocaleString()} msg/s, ` +
      `平均延迟≈${stats.avgLatency.toFixed(2)}ms, 终批大小=${stats.currentBatchSize}`,
    );

    expect(stats.processed).toBe(N);
    expect(queue.length()).toBe(0);
    // 性能地板：极宽松（真实环境远高于此），仅用于拦截灾难性退化，不追求精确
    expect(throughput).toBeGreaterThan(20_000);
  }, 20_000);

  it("风暴中途 stopAndClear：未处理项被 reject，队列即时清空", async () => {
    const queue = new MessageQueue<number>(
      { initialBatchSize: 8, scheduleInterval: 60_000 },
      // 永不主动排空，保证有大量在途项供中断
      () => { /* noop */ },
    );

    const pending = Array.from({ length: 3_000 }, (_, i) => queue.push(i));
    // 吞掉 reject，避免未处理拒绝告警
    pending.forEach((p) => p.catch(() => undefined));
    expect(queue.length()).toBe(3_000);

    queue.stopAndClear("storm aborted");

    expect(queue.length()).toBe(0);
    await expect(pending[0]).rejects.toThrow("storm aborted");
    await expect(pending.at(-1)!).rejects.toThrow("storm aborted");
  });
});
