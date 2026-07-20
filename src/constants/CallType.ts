/**
 * 音视频通话（RTC/WebRTC）子信令。
 *
 * 通话链路统一走 `MessageType.VIDEO_MESSAGE(1002)` 信封投递，具体动作由 body 的 `type` 字段区分——
 * 即本枚举。它是「消息体子类型」而非顶层信令码，故从 `MessageType`（信封码枚举）拆出，对齐主流 IM
 * 将通话信令独立为子协议的设计。码值 700-708 保持不变（与历史一致）。
 *
 * provider 模式说明：媒体由 SRS/LiveKit 直连，SDP/candidate 不再经 IM 中转，
 * 故 {@link RTC_CANDIDATE}(707) 不再承载实际 candidate 同步，仅保留为历史码值/区间边界。
 * 本枚举只用于**通话生命周期**（发起/接听/拒绝/取消/挂断），媒体会话由 im-meet 下发的 mediaSession 承载。
 */
export const CallType = {
    RTC_START_AUDIO_CALL: { code: 700, description: "发起语音通话" },
    RTC_START_VIDEO_CALL: { code: 701, description: "发起视频通话" },
    RTC_ACCEPT: { code: 702, description: "接受通话" },
    RTC_REJECT: { code: 703, description: "拒绝通话" },
    RTC_CANCEL: { code: 704, description: "取消通话" },
    RTC_FAILED: { code: 705, description: "通话失败" },
    RTC_HANGUP: { code: 706, description: "挂断通话" },
    RTC_CANDIDATE: { code: 707, description: "同步 candidate" },
    RTC_OFFLINE: { code: 708, description: "对方离线" },
    /** 被叫来电 UI 已弹出的回执（上行）——阶段2 权威状态机据此 INVITING→RINGING */
    RTC_RINGING: { code: 709, description: "被叫已振铃" },
    /** 服务端权威状态帧 call.state（下行，server-authored）——与后端 IMCallSignalType.CALL_STATE 对齐 */
    RTC_CALL_STATE: { code: 710, description: "权威通话状态" },
    /** 查询权威状态（上行）：断线重连/久无帧时拉当前快照，服务端向本人重发最新帧 */
    RTC_STATE_SYNC: { code: 711, description: "查询权威状态" },
    /** 通话中切到语音（上行，对齐微信）：会话 mediaType 降级 voice，双方关摄像头 */
    RTC_SWITCH_TO_VOICE: { code: 712, description: "切到语音" },
} as const;

/**
 * call.state 帧的会话级状态（与后端 IMCallState.STATE_* 逐字对齐）。
 * 阶段2：客户端不再自己推导通话状态，只渲染服务端下发的这份真相。
 */
export const CallSessionState = {
    INVITING: "INVITING",
    RINGING: "RINGING",
    ESTABLISHING: "ESTABLISHING",
    ACTIVE: "ACTIVE",
    ENDED: "ENDED",
} as const;

export type CallSessionStateValue = (typeof CallSessionState)[keyof typeof CallSessionState];

/** 服务端权威状态帧（与后端 IMCallState 逐字段对齐；mediaSession 形状同 rtc/types.ts 的 MediaSession）。 */
export interface CallStateFrame {
    messageType: number;
    type: number;           // 固定 710
    roomId: string;
    callId: string;         // 本通电话唯一实例 id；seq 乱序防护按 callId 为单位
    /** callId 内单调递增，旧帧直接丢弃。注意 proto 下行链路会把 Long 序列化为字符串，入口须 Number() 归一 */
    seq: number;            // callId 内单调递增，旧帧直接丢弃
    sessionState: CallSessionStateValue;
    participants?: { userId: string; state: string }[];
    initiatorId: string;
    mediaType?: string;     // video / voice
    endReason?: number;     // ENDED 时携带，CallResult 码
    mediaSession?: unknown; // ESTABLISHING 起下发（仅本人份），可直接喂 createRtcProvider
    timestamp?: number;
}
