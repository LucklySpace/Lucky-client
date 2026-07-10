import { describe, expect, it } from "vitest";
import { MessageQueue, Priority, createPriorityQueue } from "./MessageQueue";

describe("MessageQueue", () => {
  it("drains a message storm without dropping or duplicating items", async () => {
    const processed: number[] = [];
    const queue = new MessageQueue<number>(
      {
        initialBatchSize: 32,
        maxBatchSize: 128,
        backpressureThreshold: 100,
        scheduleInterval: 60_000,
      },
      (batch) => {
        processed.push(...batch);
      },
    );

    const promises = Array.from({ length: 1000 }, (_, index) => queue.push(index));

    expect(queue.isBackpressured()).toBe(true);

    await queue.flushNow();
    await expect(Promise.all(promises)).resolves.toHaveLength(1000);

    expect(queue.length()).toBe(0);
    expect(processed).toHaveLength(1000);
    expect(new Set(processed).size).toBe(1000);
    expect(processed[0]).toBe(0);
    expect(processed.at(-1)).toBe(999);

    const stats = queue.getStats();
    expect(stats.processed).toBe(1000);
    expect(stats.pending).toBe(0);
    expect(stats.throughput).toBeGreaterThan(0);
  });

  it("keeps urgent control messages ahead of queued normal messages", async () => {
    const processed: string[] = [];
    const queue = createPriorityQueue<string>(
      {
        initialBatchSize: 10,
        maxBatchSize: 10,
        scheduleInterval: 60_000,
      },
      (batch) => {
        processed.push(...batch);
      },
    );

    const promises = [
      queue.push("normal-1"),
      queue.push("normal-2"),
      queue.push("ack", Priority.URGENT),
      queue.push("recall", Priority.HIGH),
      queue.push("normal-3"),
    ];

    await queue.flushNow();
    await Promise.all(promises);

    expect(processed).toEqual(["ack", "recall", "normal-1", "normal-2", "normal-3"]);
  });

  it("rejects pending messages when the queue is stopped", async () => {
    const queue = new MessageQueue<string>({ scheduleInterval: 60_000 });
    const pending = queue.push("m1");

    queue.stopAndClear("connection closed");

    await expect(pending).rejects.toThrow("connection closed");
    expect(queue.length()).toBe(0);
  });
});
