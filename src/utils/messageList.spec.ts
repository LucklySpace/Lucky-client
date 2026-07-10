import { describe, expect, it } from "vitest";
import { upsertOrderedWindowed } from "./messageList";

type Msg = { messageId: string; sequence: number; text?: string; messageTempId?: string };
const seqs = (list: Msg[]) => list.map(m => m.sequence);
const ids = (list: Msg[]) => list.map(m => m.messageId);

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
    expect(ids(list)).toEqual(["1", "2"]);
  });

  describe("乐观占位（messageTempId）", () => {
    /** 乐观占位：messageId 复用 tempId、sequence=0，等待下行回包认领 */
    const placeholder = (tempId: string): Msg =>
      ({ messageId: tempId, sequence: 0, messageTempId: tempId, text: "sending" });

    it("下行回包按 messageTempId 认领占位，替换为真实 messageId 且不产生两条", () => {
      const list: Msg[] = [placeholder("tmp-1")];
      const r = upsertOrderedWindowed(
        list,
        { messageId: "90001", sequence: 7, messageTempId: "tmp-1", text: "real" },
        100
      );
      expect(list).toHaveLength(1);
      expect(ids(list)).toEqual(["90001"]);
      expect(list[0].sequence).toBe(7);
      expect(list[0].text).toBe("real");
      expect(r.deduped).toBe(true);
    });

    it("认领占位后按真实 sequence 重新定位，不停留在占位的末尾位置", () => {
      // 占位 sequence=0 排在末尾；期间收到他人 sequence=9 的消息也追加在其后
      const list: Msg[] = [
        { messageId: "1", sequence: 5 },
        placeholder("tmp-1"),
        { messageId: "2", sequence: 9 },
      ];
      upsertOrderedWindowed(list, { messageId: "90001", sequence: 6, messageTempId: "tmp-1" }, 100);
      expect(seqs(list)).toEqual([5, 6, 9]);
      expect(ids(list)).toEqual(["1", "90001", "2"]);
    });

    it("服务端为未带 tempId 的消息回填 tempId=messageId，不触发占位认领", () => {
      // 他人消息：服务端 prepareMessage 令 messageTempId === messageId
      const list: Msg[] = [{ messageId: "5", sequence: 5, messageTempId: "5" }];
      const r = upsertOrderedWindowed(list, { messageId: "6", sequence: 6, messageTempId: "6" }, 100);
      expect(ids(list)).toEqual(["5", "6"]);
      expect(r.deduped).toBe(false);
    });

    it("他人客户端带来的 tempId 不会认领本端占位", () => {
      const list: Msg[] = [placeholder("tmp-mine")];
      upsertOrderedWindowed(
        list,
        { messageId: "90002", sequence: 3, messageTempId: "tmp-theirs" },
        100
      );
      expect(list).toHaveLength(2);
      expect(ids(list)).toEqual(["tmp-mine", "90002"]);
    });

    it("同一条真实消息重复投递仍按 messageId 去重，不因 tempId 二次插入", () => {
      const list: Msg[] = [{ messageId: "90001", sequence: 7, messageTempId: "tmp-1" }];
      const r = upsertOrderedWindowed(
        list,
        { messageId: "90001", sequence: 7, messageTempId: "tmp-1", text: "redelivered" },
        100
      );
      expect(list).toHaveLength(1);
      expect(list[0].text).toBe("redelivered");
      expect(r.deduped).toBe(true);
    });
  });
});
