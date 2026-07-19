/**
 * 通话记录（MessageContentType.CALL_RECORD = 600）的结果与媒体类型。
 *
 * 必须与 lucky-cloud 的 IMCallResult / IMCallMediaType 逐码对齐——im-live 在通话结束时
 * 按这套码下发记录气泡，客户端据此渲染文案。
 */
export const CallResult = {
  COMPLETED: { code: 0, desc: "已接通并正常结束" },
  CANCELED: { code: 1, desc: "主叫在对方接听前取消" },
  REJECTED: { code: 2, desc: "被叫拒绝" },
  NO_ANSWER: { code: 3, desc: "无人接听/超时" },
  FAILED: { code: 4, desc: "异常结束" },
  /** 被叫忙线——主叫「对方忙线中」/被叫「忙线未接听」（对齐微信） */
  BUSY: { code: 5, desc: "对方忙线中" }
} as const;

export const CallMediaType = {
  VIDEO: { code: 1, desc: "视频通话" },
  VOICE: { code: 2, desc: "语音通话" }
} as const;

/**
 * 离开信令携带的原因。服务端分不清"主叫取消"和"被叫拒接"，只能靠客户端在 leave 时告知；
 * 字符串与 im-live 的 Constants.REASON_* 逐字对齐。
 */
export const CallLeaveReason = {
  /** 已接通后正常挂断 */
  HANGUP: "hangup",
  /** 主叫在对方接听前取消 */
  CANCEL: "cancel",
  /** 被叫拒绝 */
  REJECT: "reject",
  /** 无人接听（超时） */
  TIMEOUT: "timeout"
} as const;

export type CallResultCode = (typeof CallResult)[keyof typeof CallResult]["code"];
export type CallLeaveReasonValue = (typeof CallLeaveReason)[keyof typeof CallLeaveReason];
