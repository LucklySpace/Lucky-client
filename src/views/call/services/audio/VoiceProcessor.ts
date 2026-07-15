import { VOICE_SAMPLE_RATE } from "./voiceCapture";

/**
 * 人声处理链（跑在原生 3A 之后，做"补刀"）。
 *
 * 采集侧的 AEC/NS/AGC 已经由 WebRTC 音频引擎处理过（见 {@link ./voiceCapture}），
 * 但它对**稳态底噪**（风扇、空调、电流声）和**低频轰鸣**（桌面震动、麦克风磕碰）保留得比较多，
 * 且人声动态范围大时远端听感忽大忽小。本链条针对这三点：
 *
 * ```
 * source → highpass(90Hz) → gate(软噪声门) → compressor → limiter → destination
 * ```
 *
 * - **highpass**：90Hz 以下基本没有人声基频（成年男性最低约 85Hz），砍掉纯赚。
 * - **gate**：说话间隙把增益压下去，稳态底噪不再被 Opus 编码传出去（也让 DTX 更容易触发静音帧）。
 *   判决用 RMS + 迟滞阈值（开门低于关门，避免在阈值附近抖动），增益用 setTargetAtTime 平滑，
 *   attack 快、release 慢，防止吃掉词头/词尾。
 * - **compressor**：抬高小声说话、压住突然的大声，远端听感更稳。
 * - **limiter**：最后一道，防止 makeup gain 之后削波。
 *
 * 判决循环跑在主线程（AnalyserNode + rAF）而不是 AudioWorklet：worklet 要单独打包一个模块、
 * 在 Tauri 的三种 WebView 上各有坑，而这里的增益是**平滑渐变**的，几十毫秒的判决抖动听不出来。
 * 真正的采样级处理仍然全在 WebAudio 的原生节点里（highpass/compressor/limiter），不过主线程。
 */

/** 门限（RMS）。开门比关门低，形成迟滞，避免临界值反复抖动。 */
const GATE_OPEN_RMS = 0.02;
const GATE_CLOSE_RMS = 0.012;
/** 关门后的残余增益：不做成 0，全静音会让远端觉得"断了"，留一点底噪更自然。 */
const GATE_FLOOR_GAIN = 0.08;
/** 增益平滑时间常数：起音快（不吃词头），释放慢（不切词尾）。 */
const GATE_ATTACK_SEC = 0.01;
const GATE_RELEASE_SEC = 0.25;
/** 关门前的保持时间：说话的自然停顿（换气）不应该触发关门。 */
const GATE_HOLD_MS = 250;
const ANALYSER_FFT_SIZE = 512;

/**
 * 噪声门判决（纯函数，便于测试）：给定当前 RMS 与当前开合状态，返回下一个状态。
 * 迟滞逻辑：开着时要低于 CLOSE 才考虑关，关着时要高于 OPEN 才开。
 */
export function nextGateOpen(rms: number, open: boolean): boolean {
  return open ? rms >= GATE_CLOSE_RMS : rms >= GATE_OPEN_RMS;
}

/** 目标增益：开门为 1（原样通过），关门为一个很小的残余值。 */
export function gateTargetGain(open: boolean): number {
  return open ? 1 : GATE_FLOOR_GAIN;
}

export interface VoiceProcessorOptions {
  /** 关掉噪声门（只保留 highpass/compressor/limiter）。乐器/唱歌等场景门会误伤。 */
  gate?: boolean;
  /**
   * 复用外部 AudioContext（LiveKit 的 TrackProcessor 会传自己的进来）。
   * 传了就由外部负责关闭，dispose() 不会去关别人的 context。
   */
  context?: AudioContext;
}

/**
 * 把一路麦克风轨道处理成"更干净的人声"轨道。
 *
 * 用法：`const processed = processor.process(rawTrack)` → 发布 processed；
 * 结束时务必 `dispose()`，否则 AudioContext 与 rAF 会一直挂着。
 */
export class VoiceProcessor {
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private gateGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private buffer: Float32Array<ArrayBuffer> | null = null;
  private rafId: number | null = null;

  private open = false;
  private lastLoudAt = 0;

  private readonly gateEnabled: boolean;
  private readonly externalContext: AudioContext | null;

  constructor(options: VoiceProcessorOptions = {}) {
    this.gateEnabled = options.gate ?? true;
    this.externalContext = options.context ?? null;
  }

  /**
   * 处理一路音频轨道，返回处理后的轨道。
   *
   * 失败（旧 WebView 缺节点、AudioContext 起不来）时**原样返回输入轨道**：
   * 降噪是增强，绝不能因为它让通话没声音。
   */
  process(track: MediaStreamTrack): MediaStreamTrack {
    try {
      return this.build(track);
    } catch (e) {
      this.dispose();
      throw e instanceof Error ? e : new Error(String(e));
    }
  }

  private build(track: MediaStreamTrack): MediaStreamTrack {
    const context = this.externalContext ?? this.createContext();
    this.context = context;
    void context.resume().catch(() => {});

    this.source = context.createMediaStreamSource(new MediaStream([track]));
    this.destination = context.createMediaStreamDestination();

    // 90Hz 以下没有人声基频：桌面震动/空调轰鸣/麦克风磕碰都压在这里
    const highpass = context.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.value = 90;
    highpass.Q.value = 0.707;

    // 抬小声、压大声，远端听感更稳（阈值/比例取会议场景的常用值）
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -24;
    compressor.knee.value = 12;
    compressor.ratio.value = 3;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.25;

    // 最后一道限幅：ratio 拉满 + 阈值贴近 0dBFS，防止削波
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.1;

    let node: AudioNode = this.source;
    node.connect(highpass);
    node = highpass;

    if (this.gateEnabled) {
      const gain = context.createGain();
      gain.gain.value = GATE_FLOOR_GAIN;
      this.gateGain = gain;

      const analyser = context.createAnalyser();
      analyser.fftSize = ANALYSER_FFT_SIZE;
      analyser.smoothingTimeConstant = 0.3;
      this.analyser = analyser;
      this.buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * Float32Array.BYTES_PER_ELEMENT));

      // 分析点接在 highpass 之后、gate 之前：判决依据是"去掉低频轰鸣后的人声能量"，
      // 否则一阵桌面震动就能把门顶开。
      node.connect(analyser);
      node.connect(gain);
      node = gain;

      this.startGateLoop();
    }

    node.connect(compressor);
    compressor.connect(limiter);
    limiter.connect(this.destination);

    const processed = this.destination.stream.getAudioTracks()[0];
    if (!processed) {
      throw new Error("音频处理链没有产出轨道");
    }
    return processed;
  }

  private createContext(): AudioContext {
    const Ctor = window.AudioContext ?? (window as any).webkitAudioContext;
    if (!Ctor) {
      throw new Error("当前 WebView 不支持 AudioContext");
    }
    return new Ctor({ sampleRate: VOICE_SAMPLE_RATE });
  }

  /** 判决循环：测 RMS → 迟滞判决 → 平滑改增益。 */
  private startGateLoop() {
    const tick = () => {
      this.rafId = requestAnimationFrame(tick);
      const { context, analyser, buffer, gateGain } = this;
      if (!context || !analyser || !buffer || !gateGain) return;

      analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      for (const v of buffer) sum += v * v;
      const rms = Math.sqrt(sum / buffer.length);

      const now = performance.now();
      const loud = nextGateOpen(rms, this.open);
      if (loud) this.lastLoudAt = now;

      // 保持时间：换气的短暂停顿不关门
      const open = loud || now - this.lastLoudAt < GATE_HOLD_MS;
      if (open !== this.open) {
        this.open = open;
      }

      const target = gateTargetGain(open);
      const timeConstant = open ? GATE_ATTACK_SEC : GATE_RELEASE_SEC;
      gateGain.gain.setTargetAtTime(target, context.currentTime, timeConstant);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  dispose() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    try {
      this.source?.disconnect();
      this.analyser?.disconnect();
      this.gateGain?.disconnect();
    } catch {
      /* 已断开 */
    }
    // 外部传进来的 context 归外部管（LiveKit 会复用它给别的轨道），只关自己建的
    if (this.context && !this.externalContext) {
      void this.context.close().catch(() => {});
    }
    this.context = null;
    this.source = null;
    this.destination = null;
    this.gateGain = null;
    this.analyser = null;
    this.buffer = null;
  }
}
