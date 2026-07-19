import { onBeforeUnmount, ref } from "vue";

/**
 * 说话检测：对每路音频流做 RMS 音量分析，供 UI 做「正在说话」高亮与音量条。
 *
 * 之所以不用 LiveKit 的 activeSpeakers，是因为媒体后端经 RtcProvider 抽象保持可插拔，
 * 而 WebAudio 只依赖 MediaStream，对两种后端都成立，符合 RtcProvider 的无感约定。
 *
 * 所有流共用一个 AudioContext（浏览器对 AudioContext 数量有限制），每路流一个 AnalyserNode；
 * 采样统一在一个 rAF 循环里做，避免 N 路流 N 个定时器。
 */
const SPEAKING_THRESHOLD = 0.045; // RMS 阈值，低于此视为静音（经验值，避免呼吸声/底噪触发）
const SPEAKING_HOLD_MS = 600; // 低于阈值后仍保持"说话中" 的时间，避免高亮闪烁
const SAMPLE_INTERVAL_MS = 120;

interface Analysed {
  stream: MediaStream;
  analyser: AnalyserNode;
  source: MediaStreamAudioSourceNode;
  /** 显式 ArrayBuffer 底座：getFloatTimeDomainData 不接受 SharedArrayBuffer 视图 */
  buffer: Float32Array<ArrayBuffer>;
  lastLoudAt: number;
}

export function useAudioLevels() {
  /** userId -> 0~1 音量 */
  const levels = ref<Map<string, number>>(new Map());
  /** userId -> 是否正在说话 */
  const speaking = ref<Map<string, boolean>>(new Map());

  const entries = new Map<string, Analysed>();
  let audioCtx: AudioContext | null = null;
  let rafId: number | null = null;
  let lastSampleAt = 0;

  function ensureContext(): AudioContext | null {
    if (audioCtx) return audioCtx;
    const Ctor = window.AudioContext ?? (window as any).webkitAudioContext;
    if (!Ctor) return null;
    audioCtx = new Ctor();
    return audioCtx;
  }

  /** 登记一路流；同一 userId 换流时会自动替换。无音轨的流忽略。 */
  function track(userId: string, stream: MediaStream | null | undefined) {
    if (!userId || !stream || stream.getAudioTracks().length === 0) return;
    const existing = entries.get(userId);
    if (existing?.stream === stream) return;
    untrack(userId);

    const ctx = ensureContext();
    if (!ctx) return;
    void ctx.resume().catch(() => {});

    try {
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.6;
      source.connect(analyser);
      entries.set(userId, {
        stream,
        analyser,
        source,
        buffer: new Float32Array(new ArrayBuffer(analyser.fftSize * Float32Array.BYTES_PER_ELEMENT)),
        lastLoudAt: 0
      });
      start();
    } catch {
      // 某些流（如已结束的轨道）无法建源，忽略即可
    }
  }

  function untrack(userId: string) {
    const entry = entries.get(userId);
    if (!entry) return;
    try {
      entry.source.disconnect();
      entry.analyser.disconnect();
    } catch {
      /* 已断开 */
    }
    entries.delete(userId);
    levels.value.delete(userId);
    speaking.value.delete(userId);
    if (entries.size === 0) stop();
  }

  function sample(now: number) {
    const nextLevels = new Map(levels.value);
    const nextSpeaking = new Map(speaking.value);

    for (const [userId, entry] of entries) {
      entry.analyser.getFloatTimeDomainData(entry.buffer);
      let sum = 0;
      for (const v of entry.buffer) sum += v * v;
      const rms = Math.sqrt(sum / entry.buffer.length);
      // 归一化到 0~1：RMS 0.25 已经是很大的说话音量
      const level = Math.min(1, rms / 0.25);

      if (rms >= SPEAKING_THRESHOLD) entry.lastLoudAt = now;
      nextLevels.set(userId, level);
      nextSpeaking.set(userId, now - entry.lastLoudAt < SPEAKING_HOLD_MS);
    }

    levels.value = nextLevels;
    speaking.value = nextSpeaking;
  }

  function loop() {
    rafId = requestAnimationFrame(loop);
    const now = performance.now();
    if (now - lastSampleAt < SAMPLE_INTERVAL_MS) return;
    lastSampleAt = now;
    sample(now);
  }

  function start() {
    if (rafId === null) rafId = requestAnimationFrame(loop);
  }

  function stop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function dispose() {
    stop();
    for (const userId of [...entries.keys()]) untrack(userId);
    void audioCtx?.close().catch(() => {});
    audioCtx = null;
  }

  onBeforeUnmount(dispose);

  return { levels, speaking, track, untrack, dispose } as const;
}
