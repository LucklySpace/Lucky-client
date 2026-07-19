import { describe, expect, it } from "vitest";
import { CallResult } from "./CallResult";
import { CallSessionState, CallType } from "./CallType";

/**
 * 通话子信令码契约：与后端 IMCallSignalType（700-710）、lucky-mobile CallType 逐码一致。
 * 后端有对应的 IMCallSignalTypeContractTest 锁同一张码表，改动必须三端同步。
 */
describe("CallType 码表契约（对齐后端 IMCallSignalType）", () => {
  it("700-710 逐码冻结", () => {
    expect(CallType.RTC_START_AUDIO_CALL.code).toBe(700);
    expect(CallType.RTC_START_VIDEO_CALL.code).toBe(701);
    expect(CallType.RTC_ACCEPT.code).toBe(702);
    expect(CallType.RTC_REJECT.code).toBe(703);
    expect(CallType.RTC_CANCEL.code).toBe(704);
    expect(CallType.RTC_FAILED.code).toBe(705);
    expect(CallType.RTC_HANGUP.code).toBe(706);
    expect(CallType.RTC_CANDIDATE.code).toBe(707);
    expect(CallType.RTC_OFFLINE.code).toBe(708);
    expect(CallType.RTC_RINGING.code).toBe(709);
    expect(CallType.RTC_CALL_STATE.code).toBe(710);
    expect(CallType.RTC_STATE_SYNC.code).toBe(711);
    expect(CallType.RTC_SWITCH_TO_VOICE.code).toBe(712);
  });

  it("CallResult 码与后端 IMCallResult 逐码一致（含忙线）", () => {
    expect(CallResult.COMPLETED.code).toBe(0);
    expect(CallResult.CANCELED.code).toBe(1);
    expect(CallResult.REJECTED.code).toBe(2);
    expect(CallResult.NO_ANSWER.code).toBe(3);
    expect(CallResult.FAILED.code).toBe(4);
    expect(CallResult.BUSY.code).toBe(5);
  });

  it("call.state 会话级状态字符串与后端 IMCallState.STATE_* 逐字一致", () => {
    expect(Object.values(CallSessionState)).toEqual([
      "INVITING",
      "RINGING",
      "ESTABLISHING",
      "ACTIVE",
      "ENDED"
    ]);
  });
});
