// 客户端主线程热路径压力测试 —— 测出极限。
//
// 覆盖真正会把客户端「压卡」的主线程算法热路径，并用规模曲线定位超线性拐点：
//   1) 单会话消息洪峰：upsertOrderedWindowed（真实代码，窗口=600）——验证窗口化把 O(n²) 压成线性。
//   2) 会话列表规模：sortList / findChatByToId（无窗口，真·扩展极限）——广播洪峰下的组合成本。
//   3) 端到端纯管线：MessageQueue 时间切片 + 真实 upsert。
//
// 边界（诚实交代）：SQLite 批量写/FTS、虚拟滚动渲染 FPS、真实 WS 解码只能在真 Tauri 设备上测，
// 此处不覆盖其真值；这里测的是「跑在渲染主线程、会直接导致掉帧/卡死」的纯 JS 极限。
import { describe, expect, it } from "vitest";
import { upsertOrderedWindowed, type OrderedMessage } from "./messageList";
import { MessageQueue } from "./MessageQueue";

const WINDOW = 600; // 与 message store MAX_IN_MEMORY_MESSAGES 对齐

type Msg = OrderedMessage & { messageId: string; sequence: number };
const mkMsg = (seq: number): Msg => ({ messageId: `m-${seq}`, sequence: seq, messageTempId: undefined });

/** 计时并返回毫秒 */
function timed(fn: () => void): number {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
}

const fmt = (n: number) => Math.round(n).toLocaleString();

describe("客户端压力测试 · 主线程热路径极限", () => {
  describe("单会话消息洪峰 · upsertOrderedWindowed（窗口=600）", () => {
    it("顺序洪峰：窗口化使每条成本恒定（防 O(n²)），报告吞吐", () => {
      const list: Msg[] = [];
      const SAMPLE = 10_000;

      // 冷段：列表未满窗口
      const coldMs = timed(() => {
        for (let i = 0; i < SAMPLE; i++) upsertOrderedWindowed(list, mkMsg(i), WINDOW);
      });
      // 中间灌满到远超窗口，使列表长期处于「满窗 + 每插即裁」的稳态
      for (let i = SAMPLE; i < 200_000; i++) upsertOrderedWindowed(list, mkMsg(i), WINDOW);
      // 热段：稳态下再测同样条数
      const hotMs = timed(() => {
        for (let i = 200_000; i < 200_000 + SAMPLE; i++) upsertOrderedWindowed(list, mkMsg(i), WINDOW);
      });

      const total = 200_000 + SAMPLE;
      // eslint-disable-next-line no-console
      console.log(
        `[stress·单会话顺序] 共 ${fmt(total)} 条；冷段 ${fmt(SAMPLE)} 条 ${coldMs.toFixed(1)}ms、` +
        `稳态 ${fmt(SAMPLE)} 条 ${hotMs.toFixed(1)}ms；稳态吞吐≈${fmt((SAMPLE / hotMs) * 1000)} 条/s`,
      );

      expect(list.length).toBe(WINDOW); // 窗口不变量
      // 关键：稳态每条成本不应随总量爆炸（窗口化 → 线性）。放宽到 6x 容忍 GC/抖动，
      // 若窗口化被移除退化为 O(n²)，稳态段会慢几十上百倍，此断言即报警。
      expect(hotMs).toBeLessThan(Math.max(coldMs, 1) * 6);
    });

    it("乱序(近端逆序)洪峰：最坏回溯插入仍被窗口界定，报告吞吐并对比顺序", () => {
      const inOrder: Msg[] = [];
      const N = 50_000;
      const inMs = timed(() => {
        for (let i = 0; i < N; i++) upsertOrderedWindowed(inOrder, mkMsg(i), WINDOW);
      });

      // 乱序：每条 sequence 在「当前最大 - 窗口内随机」，强制向前回溯扫描（最坏 ~O(window)/条）
      const shuffled: Msg[] = [];
      let hi = 0;
      const shufMs = timed(() => {
        for (let i = 0; i < N; i++) {
          hi += 2;
          const seq = hi - Math.floor(Math.random() * Math.min(hi, WINDOW - 1));
          upsertOrderedWindowed(shuffled, mkMsg(seq), WINDOW);
        }
      });

      // eslint-disable-next-line no-console
      console.log(
        `[stress·单会话乱序] ${fmt(N)} 条：顺序 ${inMs.toFixed(1)}ms(≈${fmt((N / inMs) * 1000)}/s) ` +
        `vs 乱序 ${shufMs.toFixed(1)}ms(≈${fmt((N / shufMs) * 1000)}/s)`,
      );

      expect(inOrder.length).toBe(WINDOW);
      expect(shuffled.length).toBeLessThanOrEqual(WINDOW);
      // 顺序应快于（或不慢于）乱序；两者都必须在窗口界定下完成，不出现 O(n²) 爆炸
      expect(inMs).toBeLessThanOrEqual(shufMs * 3 + 5);
    });

    it("全重复洪峰：每条命中 messageId 去重替换，不净增，报告吞吐", () => {
      const list: Msg[] = [];
      for (let i = 0; i < WINDOW; i++) upsertOrderedWindowed(list, mkMsg(i), WINDOW);

      const N = 100_000;
      let deduped = 0;
      const ms = timed(() => {
        for (let i = 0; i < N; i++) {
          const r = upsertOrderedWindowed(list, mkMsg(i % WINDOW), WINDOW);
          if (r.deduped) deduped++;
        }
      });

      // eslint-disable-next-line no-console
      console.log(`[stress·单会话去重] ${fmt(N)} 条重复：${ms.toFixed(1)}ms、去重命中 ${fmt(deduped)}，吞吐≈${fmt((N / ms) * 1000)}/s`);
      expect(deduped).toBe(N);          // 全部命中去重
      expect(list.length).toBe(WINDOW); // 不净增
    });

    it("窗口不变量：100k 洪峰后恒为 600、保序、无重复、保留最新", () => {
      const list: Msg[] = [];
      const N = 100_000;
      for (let i = 0; i < N; i++) upsertOrderedWindowed(list, mkMsg(i), WINDOW);

      expect(list.length).toBe(WINDOW);
      // 保留的是最新的 WINDOW 条
      expect(list[0].sequence).toBe(N - WINDOW);
      expect(list.at(-1)!.sequence).toBe(N - 1);
      // 严格升序、无重复
      const ids = new Set<string>();
      for (let i = 0; i < list.length; i++) {
        ids.add(list[i].messageId);
        if (i > 0) expect(list[i].sequence).toBeGreaterThan(list[i - 1].sequence);
      }
      expect(ids.size).toBe(WINDOW);
    });
  });

  describe("会话列表规模 · sortList / findByToId（无窗口 —— 真·扩展极限）", () => {
    type Chat = { chatId: string; toId: string; isTop: number; messageTime: number };
    // 与 chat.ts:114 的排序、chat.ts:81 的查找逐字对齐，用于刻画其算法成本
    const cmp = (a: Chat, b: Chat) => (b.isTop || 0) - (a.isTop || 0) || (b.messageTime || 0) - (a.messageTime || 0);
    const findByToId = (list: Chat[], toId: string) => list.find(c => c.toId === toId);
    const mkChats = (m: number): Chat[] =>
      Array.from({ length: m }, (_, i) => ({ chatId: `c-${i}`, toId: `u-${i}`, isTop: 0, messageTime: Math.random() * 1e12 }));

    it("排序规模曲线：sortList 在 1k/5k/10k/20k 会话下的耗时", () => {
      const rows: string[] = [];
      for (const M of [1_000, 5_000, 10_000, 20_000]) {
        const chats = mkChats(M);
        const ms = timed(() => { chats.slice().sort(cmp); });
        rows.push(`${fmt(M)}→${ms.toFixed(2)}ms`);
      }
      // eslint-disable-next-line no-console
      console.log(`[stress·会话排序] 单次全量排序: ${rows.join("  ")}`);
      expect(rows.length).toBe(4);
    });

    it("广播洪峰 优化前后对比：naive(每条 O(M)find+O(MlogM)sort) vs 优化(O(1)索引+合并排序)", () => {
      // 与 chat.ts 优化一致地建模两种做法，同规模对比，量化「不卡」的收益。
      const K = 2_000;
      for (const M of [1_000, 5_000, 10_000]) {
        // —— naive：优化前每条消息线性查找 + 整表排序（旧 handleCreateOrUpdateChat 画像）
        const a = mkChats(M);
        const naiveMs = timed(() => {
          for (let k = 0; k < K; k++) {
            const hit = findByToId(a, `u-${(Math.random() * M) | 0}`); // O(M)
            if (hit) hit.messageTime = Date.now() + k;
            a.sort(cmp);                                                // O(M log M)
          }
        });

        // —— 优化：O(1) 索引查找 + 合并排序（整个洪峰只排一次，对齐 rAF 合并语义）
        const b = mkChats(M);
        const byToId = new Map(b.map(c => [c.toId, c]));
        const optMs = timed(() => {
          for (let k = 0; k < K; k++) {
            const hit = byToId.get(`u-${(Math.random() * M) | 0}`);     // O(1)
            if (hit) hit.messageTime = Date.now() + k;
          }
          b.sort(cmp);                                                  // 合并为一次
        });

        // eslint-disable-next-line no-console
        console.log(
          `[stress·广播洪峰·前后] ${fmt(M)} 会话 × ${fmt(K)} 消息：` +
          `naive ${naiveMs.toFixed(0)}ms(≈${fmt((K / naiveMs) * 1000)}/s) → ` +
          `优化 ${optMs.toFixed(1)}ms(≈${fmt((K / optMs) * 1000)}/s)，提速≈${(naiveMs / Math.max(optMs, 0.01)).toFixed(0)}×`,
        );
        // 优化路径必须显著更快，且结果集不变（同样 M 条、就地更新）
        expect(b.length).toBe(M);
        expect(optMs).toBeLessThan(naiveMs);
      }
    });
  });

  describe("端到端纯管线 · MessageQueue 时间切片 + 真实 upsert", () => {
    it("洪峰经队列批处理落入 upsert，全部有序入内存窗口且无重复", async () => {
      const list: Msg[] = [];
      const queue = new MessageQueue<Msg>(
        { initialBatchSize: 64, maxBatchSize: 512, backpressureThreshold: 2_000, scheduleInterval: 60_000 },
        (batch) => { for (const m of batch) upsertOrderedWindowed(list, m, WINDOW); },
      );

      const N = 100_000;
      const t0 = performance.now();
      const tail = [];
      for (let i = 0; i < N; i++) tail.push(queue.push(mkMsg(i)));
      await queue.flushNow();
      const ms = performance.now() - t0;
      await Promise.all(tail);

      // eslint-disable-next-line no-console
      console.log(`[stress·端到端管线] 队列+upsert ${fmt(N)} 条：${ms.toFixed(0)}ms，吞吐≈${fmt((N / ms) * 1000)}/s`);
      expect(queue.length()).toBe(0);
      expect(list.length).toBe(WINDOW);
      expect(list.at(-1)!.sequence).toBe(N - 1); // 保序到最新
    }, 20_000);
  });
});
