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
} as const;
