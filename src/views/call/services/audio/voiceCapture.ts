/**
 * 语音采集约束：优先让**系统/浏览器的原生 3A** 干活（回声消除、噪声抑制、自动增益）。
 *
 * 这一层是收益最高、风险最低的降噪：AEC/NS 跑在采集侧（WebRTC 音频引擎里），能拿到扬声器回放的
 * 参考信号，是任何应用层 WebAudio 处理都做不到的。应用层的处理链只做原生 3A 之后的"补刀"，
 * 见 {@link ./VoiceProcessor}。
 */

/** 采样率固定 48k：Opus 的原生采样率，避免链路上多余的重采样。 */
export const VOICE_SAMPLE_RATE = 48_000;

/**
 * 人声隔离（Chromium 的非标准约束，WebView2 / 新版 Chrome 支持；WKWebView 上由 macOS 系统级
 * "人声隔离"负责，不认这个约束）。传给不支持的实现会被静默忽略，但我们仍显式探测，
 * 免得把一个不存在的能力写进日志/UI 误导人。
 */
export function supportsVoiceIsolation(): boolean {
  const supported = navigator.mediaDevices?.getSupportedConstraints?.() as
    | (MediaTrackSupportedConstraints & { voiceIsolation?: boolean })
    | undefined;
  return !!supported?.voiceIsolation;
}

/**
 * 麦克风采集约束。
 *
 * - 单声道：人声不需要立体声，且双声道会让 Opus 码率翻倍、DTX 效果变差。
 * - sampleRate 用 ideal 而不是 exact：部分设备（尤其蓝牙耳机的 HFP 模式）只能给 16k，
 *   写死 exact 会直接 OverconstrainedError 拿不到麦克风。
 */
export function buildAudioConstraints(deviceId?: string): MediaTrackConstraints {
  const constraints: MediaTrackConstraints & { voiceIsolation?: boolean } = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
    sampleRate: { ideal: VOICE_SAMPLE_RATE }
  };
  if (deviceId) {
    constraints.deviceId = { exact: deviceId };
  }
  if (supportsVoiceIsolation()) {
    constraints.voiceIsolation = true;
  }
  return constraints;
}

/** 摄像头采集约束：720p/30fps 为宜，再高对会议场景没有收益，只会挤占上行带宽。 */
export function buildVideoConstraints(deviceId?: string): MediaTrackConstraints {
  // 采集上限 1080p：网络好时发布 1080p，网差由 simulcast + 自适应策略逐档下降。
  // ideal（而非 exact/min）保证摄像头不支持 1080p 时优雅回退到其最接近的分辨率。
  const constraints: MediaTrackConstraints = {
    width: { ideal: 1920 },
    height: { ideal: 1080 },
    frameRate: { ideal: 30, max: 30 }
  };
  if (deviceId) {
    constraints.deviceId = { exact: deviceId };
  }
  return constraints;
}
