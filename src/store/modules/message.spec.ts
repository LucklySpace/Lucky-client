// @vitest-environment jsdom
// message store 的 pinia persist 配置在模块加载时即引用 storage，故需 DOM 环境。
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MessageContentType, MessageType } from "@/constants";

const { currentChat, wsSend, wsTrack } = vi.hoisted(() => ({
  currentChat: { value: null as any },
  wsSend: vi.fn(),
  wsTrack: vi.fn((_requestId: string) => Promise.resolve({ requestId: _requestId }) as Promise<any>),
}));

vi.mock("@/api/index", () => ({ default: {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@/hooks/useChatInput", () => ({ useChatInput: () => ({ buildMessagePreview: () => ({ html: "", plainText: "", originalText: "" }) }) }));
vi.mock("@/hooks/useCrypto", () => ({ default: () => ({ md5: vi.fn() }) }));
vi.mock("@/hooks/useFile", () => ({
  useFile: () => ({ downloadFile: vi.fn(), previewFile: vi.fn(), openLocalPath: vi.fn(), autoDownloadFile: vi.fn() }),
}));
vi.mock("@/hooks/useEventBus", () => ({ globalEventBus: { emit: vi.fn(), on: vi.fn(), off: vi.fn() } }));
// addTask 同步执行，便于观察落库副作用
vi.mock("@/hooks/useIdleTaskExecutor", () => ({ useIdleTaskExecutor: () => ({ addTask: (fn: () => unknown) => fn() }) }));
vi.mock("@/hooks/useLogger", () => {
  const noop = vi.fn();
  const logger = {
    info: noop, warn: noop, error: noop, debug: noop,
    prettyInfo: noop, prettyWarn: noop, prettyError: noop, prettyDebug: noop, prettySuccess: noop,
  };
  return { logger, useLogger: () => logger };
});
vi.mock("@/netcore/useWsClient", () => ({ useWsClient: () => ({ send: wsSend, state: { status: "open" } }) }));
vi.mock("@/hooks/useWsRequest", () => ({ useWsRequest: () => ({ track: wsTrack, resolve: vi.fn(), reject: vi.fn() }) }));
vi.mock("@/utils/Storage", () => ({ storage: { get: () => "10001", set: vi.fn() } }));
vi.mock("./chat", () => ({
  useChatStore: () => ({
    get currentChat() { return currentChat.value; },
    handleUpdateChatWithMessage: vi.fn(),
  }),
}));
vi.mock("./group", () => ({ useGroupStore: () => ({ getMember: () => undefined, members: {} }) }));
vi.mock("./user", () => ({ useUserStore: () => ({ userId: "10001", userInfo: { name: "我", avatar: "" } }) }));

import { useMessageStore } from "./message";

const OWNER = "10001";
const PEER = "10003";
const GROUP = "20001";

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const groupMessage = () => ({
  messageId: "m-group-1",
  fromId: PEER,
  groupId: GROUP,
  messageType: MessageType.GROUP_MESSAGE.code,
  messageContentType: MessageContentType.TEXT.code,
  messageBody: { text: "hi group" },
  messageTime: 1710000000000,
  sequence: 2,
}) as any;

// 落库路由（单聊/群聊/群操作选表、messageId 幂等）已迁至 Rust 数据核，
// 由 src-tauri/src/data/message.rs 的单测覆盖；前端不再落库，故此处不再断言 mapper 写入。

describe("message store · 内存列表插入", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it("消息属于当前会话时插入内存列表", async () => {
    currentChat.value = { toId: GROUP, chatType: MessageType.GROUP_MESSAGE.code };
    const store = useMessageStore();

    store.handleCreateMessage(GROUP, groupMessage(), MessageType.GROUP_MESSAGE.code);
    await flush();

    expect(store.messageList).toHaveLength(1);
    expect(store.messageList[0].messageId).toBe("m-group-1");
  });

  it("消息不属于当前会话时不进内存列表（落库由 Rust 数据核负责）", async () => {
    currentChat.value = { toId: "other", chatType: MessageType.GROUP_MESSAGE.code };
    const store = useMessageStore();

    store.handleCreateMessage(GROUP, groupMessage(), MessageType.GROUP_MESSAGE.code);
    await flush();

    expect(store.messageList).toHaveLength(0);
  });

  it("同一 messageId 重复投递不产生重复项（幂等）", async () => {
    currentChat.value = { toId: GROUP, chatType: MessageType.GROUP_MESSAGE.code };
    const store = useMessageStore();

    store.handleCreateMessage(GROUP, groupMessage(), MessageType.GROUP_MESSAGE.code);
    store.handleCreateMessage(GROUP, groupMessage(), MessageType.GROUP_MESSAGE.code);
    await flush();

    expect(store.messageList).toHaveLength(1);
  });
});

describe("message store · 乐观插入", () => {
  const chat = () => ({ toId: PEER, chatType: MessageType.SINGLE_MESSAGE.code }) as any;

  /** 自己发出的消息经服务端回推：真实 messageId/sequence + 原样回带的 messageTempId */
  const echoOf = (tempId: string) => ({
    messageId: "90001",
    fromId: OWNER,
    toId: PEER,
    messageTempId: tempId,
    messageType: MessageType.SINGLE_MESSAGE.code,
    messageContentType: MessageContentType.TEXT.code,
    messageBody: { text: "hi" },
    messageTime: 1710000000000,
    sequence: 7,
  }) as any;

  /** 让 track 返回一个可手动兑现的 Promise，模拟 ACK_RESP / SEND_FAILED 的到达时机 */
  const deferTrack = () => {
    let settle: { resolve: (v: any) => void; reject: (e: any) => void };
    wsTrack.mockImplementationOnce(() => new Promise((resolve, reject) => {
      settle = { resolve, reject };
    }));
    return () => settle;
  };

  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    wsTrack.mockImplementation((requestId: string) => Promise.resolve({ requestId }));
    currentChat.value = chat();
  });

  it("发送时立刻插入 sending 占位，且占位不落库", async () => {
    const store = useMessageStore();
    const payload = store.buildFormPayload({ text: "hi" }, chat(), MessageContentType.TEXT.code);

    const pending = store.sendSingle(payload, chat());

    expect(store.messageList).toHaveLength(1);
    expect(store.messageList[0].sendStatus).toBe("sending");
    expect(store.messageList[0].isOwner).toBe(true);
    expect(store.messageList[0].messageId).toBe(payload.messageTempId);
    expect(wsSend).toHaveBeenCalledOnce();

    await pending;
    await flush();
  });

  it("收到 ACK_RESP 后占位转为 sent", async () => {
    const store = useMessageStore();
    const payload = store.buildFormPayload({ text: "hi" }, chat(), MessageContentType.TEXT.code);

    await store.sendSingle(payload, chat());

    expect(store.messageList[0].sendStatus).toBe("sent");
  });

  it("上行失败时占位标记为 failed", async () => {
    const store = useMessageStore();
    wsTrack.mockImplementationOnce(() => Promise.reject(new Error("SEND_FAILED")));
    const payload = store.buildFormPayload({ text: "hi" }, chat(), MessageContentType.TEXT.code);

    await expect(store.sendSingle(payload, chat())).rejects.toThrow("SEND_FAILED");
    expect(store.messageList).toHaveLength(1);
    expect(store.messageList[0].sendStatus).toBe("failed");
  });

  it("下行回包按 messageTempId 认领占位：仍是一条，回填真实 messageId/sequence", async () => {
    const store = useMessageStore();
    const payload = store.buildFormPayload({ text: "hi" }, chat(), MessageContentType.TEXT.code);
    await store.sendSingle(payload, chat());

    store.handleCreateMessage(PEER, echoOf(payload.messageTempId), MessageType.SINGLE_MESSAGE.code);
    await flush();

    expect(store.messageList).toHaveLength(1);
    expect(store.messageList[0].messageId).toBe("90001");
    expect(store.messageList[0].sequence).toBe(7);
    expect(store.messageList[0].sendStatus).toBe("sent");
  });

  // 回执可能晚于下行回包：消息此时确已送达，迟到的超时/失败不得把它改回 failed
  it("回包已认领占位后，迟到的失败回执不覆盖已送达状态", async () => {
    const store = useMessageStore();
    const settleOf = deferTrack();
    const payload = store.buildFormPayload({ text: "hi" }, chat(), MessageContentType.TEXT.code);
    const pending = store.sendSingle(payload, chat());

    store.handleCreateMessage(PEER, echoOf(payload.messageTempId), MessageType.SINGLE_MESSAGE.code);
    settleOf().reject(new Error("WS 请求超时未收到回执"));

    await expect(pending).rejects.toThrow("超时");
    expect(store.messageList).toHaveLength(1);
    expect(store.messageList[0].messageId).toBe("90001");
    expect(store.messageList[0].sendStatus).toBe("sent");
  });

  // connect 先回 ACK_RESP(sent)、im-message 后因敏感词/禁言/拉黑回 SEND_FAILED：
  // 发送 Promise 已 resolve、reject 空操作，必须由 markSendFailed 直接落失败态，否则被拦消息静默停在“已发送”。
  it("ACK 已回执(sent)后，业务 SEND_FAILED 仍按 requestId 置 failed 并记录原因", async () => {
    const store = useMessageStore();
    const payload = store.buildFormPayload({ text: "hi" }, chat(), MessageContentType.TEXT.code);
    await store.sendSingle(payload, chat());
    expect(store.messageList[0].sendStatus).toBe("sent");

    const first = store.markSendFailed(payload.messageTempId, "消息包含违禁内容，发送失败");

    expect(first).toBe(true);
    expect(store.messageList[0].sendStatus).toBe("failed");
    expect(store.messageList[0].failReason).toBe("消息包含违禁内容，发送失败");
  });

  it("占位已被下行回包认领(确已送达)后，迟到的 SEND_FAILED 不回退状态", async () => {
    const store = useMessageStore();
    const payload = store.buildFormPayload({ text: "hi" }, chat(), MessageContentType.TEXT.code);
    await store.sendSingle(payload, chat());
    store.handleCreateMessage(PEER, echoOf(payload.messageTempId), MessageType.SINGLE_MESSAGE.code);
    await flush();
    expect(store.messageList[0].messageId).toBe("90001");

    const changed = store.markSendFailed(payload.messageTempId, "违禁");

    expect(changed).toBe(false);
    expect(store.messageList[0].sendStatus).toBe("sent");
  });

  it("重复 SEND_FAILED 只首次返回 true（供去重提示）", async () => {
    const store = useMessageStore();
    const payload = store.buildFormPayload({ text: "hi" }, chat(), MessageContentType.TEXT.code);
    await store.sendSingle(payload, chat());

    expect(store.markSendFailed(payload.messageTempId, "违禁")).toBe(true);
    expect(store.markSendFailed(payload.messageTempId, "违禁")).toBe(false);
    expect(store.messageList[0].sendStatus).toBe("failed");
  });

  it("重发失败消息：替换旧占位为新的 sending 占位，沿用同一 messageTempId", async () => {
    const store = useMessageStore();
    wsTrack.mockImplementationOnce(() => Promise.reject(new Error("SEND_FAILED")));
    const payload = store.buildFormPayload({ text: "hi" }, chat(), MessageContentType.TEXT.code);
    await expect(store.sendSingle(payload, chat())).rejects.toThrow();

    const tempId = payload.messageTempId;
    const settleOf = deferTrack();
    void store.handleResendMessage(tempId);
    await flush();

    expect(store.messageList).toHaveLength(1);
    expect(store.messageList[0].messageTempId).toBe(tempId);
    expect(store.messageList[0].sendStatus).toBe("sending");
    expect(store.messageList[0].messageBody.text).toBe("hi");

    settleOf().resolve({ requestId: tempId });
  });

  // payload 未带 messageTempId 时，服务端会回填 tempId=messageId，回包认领不到占位。
  // 故 send 必须把生成的 requestId 作为 messageTempId 一并上行。
  it("payload 缺少 messageTempId 时，上行消息体补齐为 requestId", async () => {
    const store = useMessageStore();

    await store.sendSingle({ fromId: OWNER, toId: PEER, messageBody: { text: "hi" } }, chat());

    const envelope = wsSend.mock.calls[0][0] as any;
    expect(envelope.data.messageTempId).toBe(envelope.requestId);
    expect(store.messageList[0].messageTempId).toBe(envelope.requestId);
  });

  it("发往非当前会话的消息不插入内存列表", async () => {
    const store = useMessageStore();
    const other = { toId: "99999", chatType: MessageType.SINGLE_MESSAGE.code } as any;
    const payload = store.buildFormPayload({ text: "hi" }, other, MessageContentType.TEXT.code);

    await store.sendSingle(payload, other);

    expect(store.messageList).toHaveLength(0);
  });
});

describe("message store · 恢复在途发送", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    currentChat.value = { toId: PEER, chatType: MessageType.SINGLE_MESSAGE.code };
  });

  it("重启后 sessionStorage 恢复的 sending 占位降级为 failed", async () => {
    const store = useMessageStore();
    const chat = { toId: PEER, chatType: MessageType.SINGLE_MESSAGE.code } as any;
    const payload = store.buildFormPayload({ text: "hi" }, chat, MessageContentType.TEXT.code);
    const settle = new Promise<any>(() => { /* 永不兑现，模拟进程被杀 */ });
    wsTrack.mockImplementationOnce(() => settle);
    void store.sendSingle(payload, chat);
    expect(store.messageList[0].sendStatus).toBe("sending");

    store.handleRecoverPendingSends();

    expect(store.messageList[0].sendStatus).toBe("failed");
  });
});
