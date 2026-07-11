// @vitest-environment jsdom
// chat store 的 pinia persist 配置在模块加载时即引用 localStorage/sessionStorage，故需 DOM 环境。
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MessageContentType } from "@/constants";

const { chatsMapper } = vi.hoisted(() => ({
  chatsMapper: {
    insertOrUpdate: vi.fn(),
    insertOrUpdateFTS: vi.fn(),
    updateById: vi.fn(async () => undefined),
    selectById: vi.fn(async () => null),
    selectList: vi.fn(async () => []),
  },
}));

// 刻意<b>不</b> mock useChatInput / messagePreview：要让预览链路（buildMessagePreview → pickPreviewText）
// 真跑一遍，端到端锁死「非文本消息的会话预览」。i18n 打桩为「返回 key」，便于断言映射。
vi.mock("@/i18n", () => ({ globalI18n: { global: { t: (key: string) => key } } }));

vi.mock("@/api/index", () => ({ default: { CreateChat: vi.fn(), ReadChat: vi.fn() } }));
vi.mock("@/database", () => ({ useMappers: () => ({ chatsMapper }) }));
vi.mock("@/hooks/useAudioPlayer", () => ({
  AudioEnum: { MESSAGE_ALERT: "alert" },
  useAudioPlayer: () => ({ play: vi.fn() }),
}));
vi.mock("@/hooks/useEventBus", () => ({ globalEventBus: { emit: vi.fn(), on: vi.fn(), off: vi.fn() } }));
// addTask 同步执行，便于观察落库副作用
vi.mock("@/hooks/useIdleTaskExecutor", () => ({ useIdleTaskExecutor: () => ({ addTask: (fn: () => void) => fn() }) }));
vi.mock("@/hooks/useInputEditor", () => ({
  draftManager: { get: vi.fn(), set: vi.fn(), clear: vi.fn() },
  draftHtmlHasContent: () => false,
}));
vi.mock("@/hooks/useLogger", () => {
  const noop = vi.fn();
  const logger = {
    info: noop, warn: noop, error: noop, debug: noop,
    prettyInfo: noop, prettyWarn: noop, prettyError: noop, prettyDebug: noop, prettySuccess: noop,
  };
  return { useLogger: () => logger, logger };
});
vi.mock("@/utils/chatCommand", () => ({
  buildChatSessionPayload: vi.fn(),
  hydrateSessionIdCache: vi.fn(),
  ingestChatSession: vi.fn(),
}));
vi.mock("@/utils/Storage", () => ({ storage: { get: () => "10001", set: vi.fn() } }));
vi.mock("@/windows/main", () => ({ ShowMainWindow: vi.fn() }));
vi.mock("@/windows/record", () => ({ CreateRecordWindow: vi.fn() }));
vi.mock("@/windows/screen", () => ({ CreateScreenWindow: vi.fn() }));
vi.mock("./group", () => ({
  useGroupStore: () => ({ members: {}, getMembersExcludeSelf: [], getMember: () => undefined, reset: vi.fn() }),
}));
vi.mock("./message", () => ({ useMessageStore: () => ({ handleResetMessage: vi.fn(), handleClearMessage: vi.fn() }) }));
vi.mock("./setting", () => ({ useSettingStore: () => ({ notification: { message: false } }) }));
vi.mock("./user", () => ({ useUserStore: () => ({ userId: "10001", userInfo: { name: "我", avatar: "" } }) }));

import { useChatStore } from "./chat";

const OWNER = "10001";
const PEER = "10003";

const makeChat = (over: Record<string, unknown> = {}) =>
  ({ chatId: "c1", toId: PEER, chatType: 1000, unread: 0, isMute: 0, ...over }) as any;

const makeMessage = (contentType: number, body: unknown, over: Record<string, unknown> = {}) =>
  ({
    fromId: PEER,
    messageContentType: contentType,
    messageBody: body,
    messageTime: 1710000000000,
    sequence: 5,
    ...over,
  }) as any;

describe("chat store · handleUpdateChatWithMessage 会话预览", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it("文本消息：预览取正文", () => {
    const store = useChatStore();
    const chat = makeChat();

    store.handleUpdateChatWithMessage(chat, makeMessage(MessageContentType.TEXT.code, { text: "你好" }));

    expect(chat.message).toBe("你好");
  });

  // 回归：非文本消息 originalText 是空串，用 ?? 不回退 → 会话列表预览空白。
  it.each([
    ["图片", MessageContentType.IMAGE.code, { path: "/a.png" }, "pages.chat.preview.image"],
    ["视频", MessageContentType.VIDEO.code, { path: "/a.mp4" }, "pages.chat.preview.video"],
    ["语音", MessageContentType.AUDIO.code, { path: "/a.mp3" }, "pages.chat.preview.audio"],
    ["文件", MessageContentType.FILE.code, { path: "/a.zip" }, "pages.chat.preview.file"],
    ["位置", MessageContentType.LOCATION.code, { title: "x" }, "pages.chat.preview.location"],
  ])("%s 消息：预览必须是类型占位，而不是空串", (_label, code, body, key) => {
    const store = useChatStore();
    const chat = makeChat();

    store.handleUpdateChatWithMessage(chat, makeMessage(code as number, body));

    expect(chat.message).toBe(key);
    expect(chat.message).not.toBe("");
  });

  it("预览会同步落库（persist 携带同一份 text）", () => {
    const store = useChatStore();
    const chat = makeChat();

    store.handleUpdateChatWithMessage(chat, makeMessage(MessageContentType.IMAGE.code, { path: "/a.png" }));

    expect(chatsMapper.insertOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "c1", message: "pages.chat.preview.image" })
    );
  });

  it("message 缺省时清空预览与未读", () => {
    const store = useChatStore();
    const chat = makeChat({ unread: 7, message: "旧的" });

    store.handleUpdateChatWithMessage(chat);

    expect(chat.message).toBe("");
    expect(chat.unread).toBe(0);
  });
});

describe("chat store · 未读计数规则", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  const text = () => makeMessage(MessageContentType.TEXT.code, { text: "hi" });

  it("非当前会话 + 非新建 + 非自己 → 未读 +1", () => {
    const store = useChatStore();
    store.state.currentChat = null;
    const chat = makeChat({ unread: 2 });

    store.handleUpdateChatWithMessage(chat, text(), false);

    expect(chat.unread).toBe(3);
  });

  it("自己发的消息 → 未读不变", () => {
    const store = useChatStore();
    store.state.currentChat = null;
    const chat = makeChat({ unread: 2 });

    store.handleUpdateChatWithMessage(chat, makeMessage(MessageContentType.TEXT.code, { text: "hi" }, { fromId: OWNER }), false);

    expect(chat.unread).toBe(2);
  });

  it("正在查看该会话 → 未读不变", () => {
    const store = useChatStore();
    store.state.currentChat = makeChat();
    const chat = makeChat({ unread: 2 });

    store.handleUpdateChatWithMessage(chat, text(), false);

    expect(chat.unread).toBe(2);
  });

  it("新建会话 → 未读不变", () => {
    const store = useChatStore();
    store.state.currentChat = null;
    const chat = makeChat({ unread: 0 });

    store.handleUpdateChatWithMessage(chat, text(), true);

    expect(chat.unread).toBe(0);
  });
});

describe("chat store · messageTime 防污染", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it("合法毫秒时间戳原样写入", () => {
    const store = useChatStore();
    const chat = makeChat();

    store.handleUpdateChatWithMessage(chat, makeMessage(MessageContentType.TEXT.code, { text: "hi" }));

    expect(chat.messageTime).toBe(1710000000000);
  });

  // 回归：雪花 ID 被误当时间戳写入，会让会话列表时间显示「未知」
  it("雪花 ID 等非法时间戳回退到当前时间", () => {
    const store = useChatStore();
    const chat = makeChat();
    const snowflake = 675010227430490112;

    store.handleUpdateChatWithMessage(
      chat,
      makeMessage(MessageContentType.TEXT.code, { text: "hi" }, { messageTime: snowflake })
    );

    expect(chat.messageTime).not.toBe(snowflake);
    expect(chat.messageTime).toBeGreaterThan(1_600_000_000_000);
    expect(chat.messageTime).toBeLessThanOrEqual(Date.now());
  });
});

describe("reset（登出 / 切号内存隔离）", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it("清空 chatList/currentChat 并复位明细/忽略态", () => {
    const store = useChatStore();
    store.chatList = [{ chatId: "c1", toId: "20001", chatType: 1 } as any];
    store.currentChat = store.chatList[0] as any;
    store.isShowDetail = true;

    store.reset();

    expect(store.chatList).toEqual([]);
    expect(store.currentChat).toBeNull();
    expect(store.isShowDetail).toBe(false);
  });
});

describe("会话列表优化 · O(1) 索引 + 合并排序（洪峰不卡）", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

  it("getChatByToId 走 O(1) 索引：命中/未命中，且成员变更后自动失效", () => {
    const store = useChatStore();
    store.chatList = [makeChat({ chatId: "c1", toId: "u1" }), makeChat({ chatId: "c2", toId: "u2" })];

    expect(store.getChatByToId("u1")?.chatId).toBe("c1");
    expect(store.getChatByToId("u2")?.chatId).toBe("c2");
    expect(store.getChatByToId("nope")).toBeUndefined();

    // 整体替换（数组引用变化）→ 指纹失效 → 索引反映新成员
    store.chatList = [makeChat({ chatId: "c9", toId: "u9" })];
    expect(store.getChatByToId("u1")).toBeUndefined();
    expect(store.getChatByToId("u9")?.chatId).toBe("c9");
  });

  it("与 Array.find 等价：随机数据下索引查找结果一致（无功能回归）", () => {
    const store = useChatStore();
    const M = 500;
    store.chatList = Array.from({ length: M }, (_, i) => makeChat({ chatId: `c${i}`, toId: `u${i}` }));
    for (let i = 0; i < M; i++) {
      // 与在同一份（响应式）列表上的线性 find 对比，锁死索引与 Array.find 结果一致
      const expected = store.chatList.find((c: any) => c.toId === `u${i}`);
      expect(store.getChatByToId(`u${i}`)).toBe(expected);
    }
  });

  it("广播洪峰：K 条消息命中既有会话，全部就地更新、成员不变、最终有序（合并排序只排一次）", async () => {
    const store = useChatStore();
    const M = 2_000;
    store.chatList = Array.from({ length: M }, (_, i) =>
      makeChat({ chatId: `c${i}`, toId: `u${i}`, chatType: 1000, messageTime: 1, isTop: 0 }));

    const K = 4_000;
    const t0 = performance.now();
    for (let k = 0; k < K; k++) {
      const i = (Math.random() * M) | 0;
      const ex = store.getChatByToId(`u${i}`); // O(1) 索引查找
      const msg = makeMessage(MessageContentType.TEXT.code, { text: `hi${k}` }, {
        fromId: `u${i}`, messageTime: Date.now() + k, sequence: k + 1,
      });
      await store.handleCreateOrUpdateChat(msg, ex ?? null);
    }
    const ms = performance.now() - t0;
    // eslint-disable-next-line no-console
    console.log(`[opt·广播洪峰] ${M} 会话 × ${K} 消息（索引+合并排序）：${ms.toFixed(0)}ms`);

    // 洪峰期间排序被合并挂起；此处 rAF 让其落地一次
    await raf();

    // 成员数不变、无重复
    expect(store.chatList.length).toBe(M);
    expect(new Set(store.chatList.map((c: any) => c.chatId)).size).toBe(M);
    // 最终按 (isTop 降, messageTime 降) 有序 —— 合并排序产出的顺序正确，无功能回归
    for (let i = 1; i < store.chatList.length; i++) {
      const prev: any = store.chatList[i - 1];
      const cur: any = store.chatList[i];
      const ok = (prev.isTop || 0) > (cur.isTop || 0)
        || ((prev.isTop || 0) === (cur.isTop || 0) && (prev.messageTime || 0) >= (cur.messageTime || 0));
      expect(ok).toBe(true);
    }
  }, 20_000);
});
