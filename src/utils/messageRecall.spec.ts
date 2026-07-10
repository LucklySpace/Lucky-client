import { describe, expect, it } from "vitest";
import { MessageContentType, MessageType } from "@/constants";
import { buildRecallActionPayload } from "@/utils/messageRecall";

describe("buildRecallActionPayload", () => {
  it("builds a strict single-message recall action", () => {
    const payload = buildRecallActionPayload(
      {
        messageId: "70001",
        fromId: "10001",
        toId: "10002",
        messageType: MessageType.SINGLE_MESSAGE.code,
      },
      "10001",
      null,
      { now: 1710000000000 }
    );

    expect(payload).toMatchObject({
      fromId: "10001",
      toId: "10002",
      groupId: undefined,
      messageType: MessageType.MESSAGE_OPERATION.code,
      messageContentType: MessageContentType.RECALL_MESSAGE.code,
      messageTempId: "recall-70001-1710000000000",
      messageTime: 1710000000000,
    });
    expect(payload).not.toHaveProperty("messageId");
    expect(payload.messageBody).toMatchObject({
      messageId: "70001",
      operatorId: "10001",
      chatId: "10002",
      chatType: MessageType.SINGLE_MESSAGE.code,
      recallTime: 1710000000000,
    });
  });

  it("builds a strict group-message recall action", () => {
    const payload = buildRecallActionPayload(
      {
        messageId: "80001",
        fromId: "10001",
        groupId: "20001",
        messageType: MessageType.GROUP_MESSAGE.code,
      },
      "10001",
      null,
      { now: 1710000000001 }
    );

    expect(payload).toMatchObject({
      fromId: "10001",
      toId: undefined,
      groupId: "20001",
      messageType: MessageType.MESSAGE_OPERATION.code,
      messageContentType: MessageContentType.RECALL_MESSAGE.code,
    });
    expect(payload).not.toHaveProperty("messageId");
    expect(payload.messageBody).toMatchObject({
      messageId: "80001",
      operatorId: "10001",
      chatId: "20001",
      chatType: MessageType.GROUP_MESSAGE.code,
      recallTime: 1710000000001,
    });
  });

  it("falls back to current chat target when stored message misses route id", () => {
    const payload = buildRecallActionPayload(
      {
        messageId: "90001",
        fromId: "10001",
        messageType: MessageType.GROUP_MESSAGE.code,
      },
      "10001",
      { toId: "30001", chatType: MessageType.GROUP_MESSAGE.code },
      { now: 1710000000002 }
    );

    expect(payload.groupId).toBe("30001");
    expect(payload.messageBody.chatId).toBe("30001");
  });
});
