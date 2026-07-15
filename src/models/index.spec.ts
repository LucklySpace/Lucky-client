import { describe, expect, it } from "vitest";
import {
  AudioMessageBody,
  CallRecordMessageBody,
  FileMessageBody,
  GroupOperationMessageBody,
  IMessage,
  IMGroupAction,
  TextMessageBody,
  VideoMessageBody,
} from "./index";
import { MessageContentType, MessageType } from "../constants";

/**
 * 回归：实时 WebSocket 下行消息的消息体字段是 messageBody（历史/部分接口才是 message）。
 * fromPlainByType 之前只读 obj.message，导致实时消息体为空、text 丢失，
 * 落库后 messageBody 只剩 {"mentionedUserIds":[],"mentionAll":false}。
 */
describe("IMessage.fromPlainByType 消息体字段兼容", () => {
  it("实时单聊消息（messageBody 字段）应保留 text", () => {
    const data = {
      messageType: MessageType.SINGLE_MESSAGE.code,
      messageContentType: MessageContentType.TEXT.code,
      fromId: "10001",
      toId: "10003",
      messageId: "675010227430490112",
      messageBody: { text: "你好", mentionAll: false, mentionedUserIds: [] },
    };

    const msg = IMessage.fromPlainByType(data);
    const body = msg.messageBody as TextMessageBody;

    expect(body).toBeInstanceOf(TextMessageBody);
    expect(body.text).toBe("你好");
  });

  it("兼容历史 message 字段", () => {
    const data = {
      messageType: MessageType.SINGLE_MESSAGE.code,
      messageContentType: MessageContentType.TEXT.code,
      fromId: "10001",
      toId: "10003",
      messageId: "1",
      message: { text: "历史消息" },
    };

    const body = IMessage.fromPlainByType(data).messageBody as TextMessageBody;

    expect(body.text).toBe("历史消息");
  });

  // 回归：CALL_RECORD(600) 曾落在 createMessageBody 的 default 分支抛异常，导致 im-live 下发的
  // 通话记录被 fromPlainByType 直接 throw、实时不上屏，只有切会话读 DB 才出现。
  it("实时通话记录（CALL_RECORD）应解析出结构化字段而不是抛异常", () => {
    const data = {
      messageType: MessageType.SINGLE_MESSAGE.code,
      messageContentType: MessageContentType.CALL_RECORD.code,
      fromId: "10001",
      toId: "10003",
      messageId: "675010227430490200",
      messageBody: { roomId: "p2p-10001-10003", callMediaType: 1, callResult: 0, durationSec: 42, initiatorId: "10001" },
    };

    const body = IMessage.fromPlainByType(data).messageBody as CallRecordMessageBody;

    expect(body).toBeInstanceOf(CallRecordMessageBody);
    expect(body.callResult).toBe(0);
    expect(body.durationSec).toBe(42);
    expect(body.roomId).toBe("p2p-10001-10003");
  });
});

/**
 * 回归：客户端把 wire JSON 映射到模型时用的是<b>手写白名单</b>
 * （createMessageInitFromPlain + 各 body 构造器）。任何"声明了字段却漏赋值"或
 * "后端有而白名单没有"的情况都会静默丢数据——曾因此：
 *  1) Video/Audio/File 三个 body 声明并接收了 replyMessage，构造器却忘了赋值 → 以它们作为回复发送时引用丢失；
 *  2) 新增的 denorm 发送者字段 senderNickname/senderAvatar 未进白名单 → normalize 前就被剥离，等于空接线。
 */
describe("wire → 模型 白名单不得丢字段", () => {
  const reply = { messageId: "m-1", fromId: "10001", previewText: "原文", messageContentType: MessageContentType.TEXT.code };

  const buildPlain = (contentType: number, body: Record<string, unknown>) => ({
    messageType: MessageType.SINGLE_MESSAGE.code,
    messageContentType: contentType,
    fromId: "10001",
    toId: "10003",
    messageId: "m-2",
    messageBody: body,
  });

  it.each([
    ["视频", MessageContentType.VIDEO.code, { path: "/v.mp4", duration: 3 }, VideoMessageBody],
    ["语音", MessageContentType.AUDIO.code, { path: "/a.mp3", duration: 3 }, AudioMessageBody],
    ["文件", MessageContentType.FILE.code, { path: "/f.zip", name: "f.zip" }, FileMessageBody],
  ])("%s 消息体必须保留 replyMessage（构造器曾漏赋值）", (_label, code, body, Ctor) => {
    const msg = IMessage.fromPlainByType(buildPlain(code as number, { ...(body as object), replyMessage: reply }));

    expect(msg.messageBody).toBeInstanceOf(Ctor as never);
    expect((msg.messageBody as { replyMessage?: unknown }).replyMessage).toEqual(reply);
  });

  it("文本消息体同样保留 replyMessage（原本就正确，锁死不回退）", () => {
    const msg = IMessage.fromPlainByType(buildPlain(MessageContentType.TEXT.code, { text: "hi", replyMessage: reply }));
    expect((msg.messageBody as TextMessageBody).replyMessage).toEqual(reply);
  });

  it("denorm 发送者信息 senderNickname/senderAvatar 必须穿透到模型（否则 normalize 拿不到）", () => {
    const msg = IMessage.fromPlainByType({
      ...buildPlain(MessageContentType.TEXT.code, { text: "hi" }),
      senderNickname: "张三",
      senderAvatar: "https://x/a.png",
    });

    expect(msg.senderNickname).toBe("张三");
    expect(msg.senderAvatar).toBe("https://x/a.png");
    // toPlain 也要带出去，保证模型 → wire 往返不丢
    expect(msg.toPlain()).toMatchObject({ senderNickname: "张三", senderAvatar: "https://x/a.png" });
  });
});

describe("前后端操作消息协议对齐", () => {
  it("群操作模型默认使用 GROUP_OPERATION code", () => {
    const action = new IMGroupAction({
      fromId: "10001",
      messageTempId: "tmp-group-op-1",
      messageTime: 1710000000000,
      groupId: "20001",
      messageContentType: MessageContentType.GROUP_OPERATION.code,
      messageBody: new GroupOperationMessageBody({
        operationType: MessageContentType.SET_GROUP_ANNOUNCEMENT.code,
        groupId: "20001",
        operatorId: "10001",
        operationTime: 1710000000000,
        description: "notice",
      }),
    });

    expect(action.messageType).toBe(MessageType.GROUP_OPERATION.code);
    expect(action.toPlain()).toMatchObject({
      groupId: "20001",
      messageType: MessageType.GROUP_OPERATION.code,
      messageContentType: MessageContentType.GROUP_OPERATION.code,
    });
  });

  it("按 messageContentType=GROUP_OPERATION 解析群操作 body", () => {
    const msg = IMessage.fromPlainByType({
      messageType: MessageType.GROUP_OPERATION.code,
      messageContentType: MessageContentType.GROUP_OPERATION.code,
      fromId: "10001",
      groupId: "20001",
      messageId: "m-group-op-1",
      messageBody: {
        operationType: MessageContentType.SET_GROUP_ANNOUNCEMENT.code,
        groupId: "20001",
        operatorId: "10001",
        operationTime: 1710000000001,
        description: "new notice",
      },
    }) as IMGroupAction;

    expect(msg.messageType).toBe(MessageType.GROUP_OPERATION.code);
    expect(msg.messageBody).toBeInstanceOf(GroupOperationMessageBody);
    expect((msg.messageBody as GroupOperationMessageBody).operationType).toBe(MessageContentType.SET_GROUP_ANNOUNCEMENT.code);
  });
});
