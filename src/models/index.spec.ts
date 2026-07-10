import { describe, expect, it } from "vitest";
import { GroupOperationMessageBody, IMessage, IMGroupAction, TextMessageBody } from "./index";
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
