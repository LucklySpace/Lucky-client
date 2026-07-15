import { logger } from "@/hooks/useLogger";
import { VoiceProcessor } from "@/views/call/services/audio/VoiceProcessor";
import { buildAudioConstraints, buildVideoConstraints } from "@/views/call/services/audio/voiceCapture";
import {
  RtcEmitter,
  type MediaSession,
  type RtcConnectOptions,
  type RtcProvider,
  type RtcProviderEvents,
} from "./types";

/**
 * 拼装 SRS WHIP/WHEP 请求地址：{base}?app={app}&stream={stream}。
 * 纯函数，便于单测。
 */
export function srsMediaUrl(base: string, app: string, stream: string): string {
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}app=${encodeURIComponent(app)}&stream=${encodeURIComponent(stream)}`;
}

/** 每个参与者的流名：{streamPrefix}-{identity}。 */
export function srsStreamName(streamPrefix: string, identity: string): string {
  return `${streamPrefix}-${identity}`;
}

/**
 * 走 WHIP/WHEP 交换 SDP：POST offer(application/sdp)，返回 answer sdp 文本。
 * 替代已废弃的 /rtc/v1/publish|play JSON API。
 */
async function exchangeSdp(url: string, offerSdp: string): Promise<string> {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/sdp" },
    body: offerSdp,
  });
  if (!resp.ok) {
    throw new Error(`SDP 交换失败 ${resp.status}: ${url}`);
  }
  return await resp.text();
}

/**
 * SRS(WHIP/WHEP) 媒体后端。
 *
 * SRS 无服务端房间/成员治理：本端把自己的流以 WHIP 推到 {streamPrefix}-{self}，
 * 其他人由 {@link syncRoster}（房间花名册来自 im-meet 信令）驱动逐个 WHEP 订阅。
 * 所有 RTCPeerConnection 都在主线程，媒体经 <video>.srcObject 挂载，不跨 worker。
 */
export class SrsProvider implements RtcProvider {
  readonly provider = "srs" as const;

  /** 订阅重试上限：SRS 无服务端花名册，对端未推流时 WHEP 会 404，需带退避重试直至其上线。 */
  private static readonly SUBSCRIBE_MAX_ATTEMPTS = 8;
  private static readonly SUBSCRIBE_BASE_DELAY_MS = 800;
  private static readonly SUBSCRIBE_MAX_DELAY_MS = 8000;

  private readonly emitter = new RtcEmitter();
  private srs: NonNullable<MediaSession["srs"]> | null = null;
  private selfId = "";
  private publishPc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private localVideo: HTMLVideoElement | null = null;
  private screenTrack: MediaStreamTrack | null = null;
  private cameraTrack: MediaStreamTrack | null = null;
  /** 人声处理链，以及被它替换出 localStream 的原始麦克风轨道（仍在采集，需单独管生命周期）。 */
  private voiceProcessor: VoiceProcessor | null = null;
  private rawAudioTrack: MediaStreamTrack | null = null;
  /** 期望订阅的对端集合（花名册意图），与实际 {@link subscriptions} 分离，供重试判定"是否还该重试"。 */
  private readonly wanted = new Set<string>();
  /** identity -> 活跃订阅连接 */
  private readonly subscriptions = new Map<string, { pc: RTCPeerConnection; stream: MediaStream }>();
  /** identity -> 待触发的重试定时器 */
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** identity -> 已重试次数 */
  private readonly retryAttempts = new Map<string, number>();

  async connect(session: MediaSession, opts?: RtcConnectOptions): Promise<void> {
    if (!session.srs) {
      throw new Error("SRS 会话缺少连接参数");
    }
    this.srs = session.srs;
    this.selfId = session.identity;

    // 采集侧原生 3A（AEC/NS/AGC）+ 单声道人声约束，而不是裸 `audio: true`
    this.localStream = await navigator.mediaDevices.getUserMedia({
      audio: buildAudioConstraints(),
      video: opts?.video === false ? false : buildVideoConstraints(),
    });
    this.applyVoiceProcessing();
    this.cameraTrack = this.localStream.getVideoTracks()[0] ?? null;
    this.attachLocalVideo(opts?.localVideo ?? null);

    await this.publish();
    this.emitter.emit("connectionState", "connected");
  }

  private iceConfig(): RTCConfiguration {
    return { iceServers: this.srs?.iceServers ?? [] };
  }

  /** WHIP 推本端流。 */
  private async publish(): Promise<void> {
    if (!this.srs || !this.localStream) {
      return;
    }
    const pc = new RTCPeerConnection(this.iceConfig());
    this.publishPc = pc;
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        this.emitter.emit("connectionState", "reconnecting");
      }
    };
    for (const track of this.localStream.getTracks()) {
      pc.addTrack(track, this.localStream);
    }
    // WHIP 为纯推流：把收发向收敛为 sendonly
    for (const transceiver of pc.getTransceivers()) {
      transceiver.direction = "sendonly";
    }
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const url = srsMediaUrl(this.srs.whipUrl, this.srs.app, srsStreamName(this.srs.streamPrefix, this.selfId));
    const answerSdp = await exchangeSdp(url, offer.sdp ?? "");
    await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
    logger.info("call-rtc", `SRS 推流成功: ${this.selfId}`);
  }

  syncRoster(identities: string[]): void {
    if (!this.srs) {
      return;
    }
    const others = new Set(identities.filter(id => id && id !== this.selfId));
    // 更新意图集合
    this.wanted.clear();
    for (const id of others) {
      this.wanted.add(id);
    }
    // 新增订阅（尚无活跃连接且未在重试队列中）
    for (const id of others) {
      if (!this.subscriptions.has(id) && !this.retryTimers.has(id)) {
        void this.subscribe(id);
      }
    }
    // 退订离开者
    for (const id of new Set([...this.subscriptions.keys(), ...this.retryTimers.keys()])) {
      if (!others.has(id)) {
        this.unsubscribe(id);
      }
    }
  }

  /** WHEP 订阅某人的流；失败/断连由 {@link scheduleResubscribe} 带退避重试。 */
  private async subscribe(identity: string): Promise<void> {
    if (!this.srs || !this.wanted.has(identity) || this.subscriptions.has(identity)) {
      return;
    }
    const pc = new RTCPeerConnection(this.iceConfig());
    const stream = new MediaStream();
    // 占位登记，避免并发重复订阅
    this.subscriptions.set(identity, { pc, stream });

    pc.ontrack = (ev: RTCTrackEvent) => {
      // 媒体开始流动：订阅稳定，清零重试计数
      this.retryAttempts.delete(identity);
      const incoming = ev.streams[0];
      const track = ev.track;
      if (incoming) {
        this.subscriptions.set(identity, { pc, stream: incoming });
        this.emitter.emit("remoteTrack", identity, incoming, track.kind);
      } else {
        stream.addTrack(track);
        this.emitter.emit("remoteTrack", identity, stream, track.kind);
      }
    };
    // 连接中断且对端仍在花名册内 → 拆掉重连（自愈）
    pc.onconnectionstatechange = () => {
      if (this.subscriptions.get(identity)?.pc !== pc) {
        return; // 陈旧回调，忽略
      }
      if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        this.teardownSubscription(identity);
        this.scheduleResubscribe(identity);
      }
    };
    pc.addTransceiver("audio", { direction: "recvonly" });
    pc.addTransceiver("video", { direction: "recvonly" });

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const url = srsMediaUrl(this.srs.whepUrl, this.srs.app, srsStreamName(this.srs.streamPrefix, identity));
      const answerSdp = await exchangeSdp(url, offer.sdp ?? "");
      await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
      logger.info("call-rtc", `SRS 订阅成功: ${identity}`);
    } catch (err) {
      // 最常见是对端尚未推流(WHEP 404)或瞬时失败：拆掉本次并退避重试
      logger.warn("call-rtc", `SRS 订阅失败，将重试: ${identity}`, err);
      this.teardownSubscription(identity);
      this.scheduleResubscribe(identity);
    }
  }

  /** 关闭并移除某订阅的 PC，但保留意图与重试状态（区别于 {@link unsubscribe}）。 */
  private teardownSubscription(identity: string): void {
    const sub = this.subscriptions.get(identity);
    if (sub) {
      try {
        sub.pc.close();
      } catch {
        /* ignore */
      }
      this.subscriptions.delete(identity);
    }
  }

  /** 带指数退避的有界重试：仅当对端仍在花名册内且未超上限时重排。 */
  private scheduleResubscribe(identity: string): void {
    if (!this.wanted.has(identity) || this.retryTimers.has(identity)) {
      return;
    }
    const attempts = (this.retryAttempts.get(identity) ?? 0) + 1;
    if (attempts > SrsProvider.SUBSCRIBE_MAX_ATTEMPTS) {
      logger.error("call-rtc", `SRS 订阅重试达上限，放弃: ${identity}`);
      this.retryAttempts.delete(identity);
      return;
    }
    this.retryAttempts.set(identity, attempts);
    const delay = Math.min(
      SrsProvider.SUBSCRIBE_BASE_DELAY_MS * 2 ** (attempts - 1),
      SrsProvider.SUBSCRIBE_MAX_DELAY_MS
    );
    const timer = setTimeout(() => {
      this.retryTimers.delete(identity);
      void this.subscribe(identity);
    }, delay);
    this.retryTimers.set(identity, timer);
  }

  /** 对端离开：清意图 + 重试状态 + 活跃连接，并通知上层释放远端资源。 */
  private unsubscribe(identity: string): void {
    this.wanted.delete(identity);
    const timer = this.retryTimers.get(identity);
    if (timer) {
      clearTimeout(timer);
      this.retryTimers.delete(identity);
    }
    this.retryAttempts.delete(identity);
    const hadSub = this.subscriptions.has(identity);
    this.teardownSubscription(identity);
    if (hadSub) {
      this.emitter.emit("participantLeft", identity);
    }
  }

  async setMicEnabled(enabled: boolean): Promise<void> {
    for (const track of this.localStream?.getAudioTracks() ?? []) {
      track.enabled = enabled;
    }
    // 原始麦克风轨道已被处理后的轨道替换出 localStream，但它还在采集——静音时也要停下来，
    // 否则系统的麦克风指示灯一直亮着（用户会以为在偷录）
    if (this.rawAudioTrack) {
      this.rawAudioTrack.enabled = enabled;
    }
  }

  async setCameraEnabled(enabled: boolean): Promise<void> {
    for (const track of this.localStream?.getVideoTracks() ?? []) {
      track.enabled = enabled;
    }
  }

  async setScreenEnabled(enabled: boolean): Promise<void> {
    const sender = this.publishPc?.getSenders().find(s => s.track?.kind === "video");
    if (!sender) {
      return;
    }
    if (enabled) {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
      this.screenTrack = display.getVideoTracks()[0] ?? null;
      if (this.screenTrack) {
        await sender.replaceTrack(this.screenTrack);
        // 屏幕共享被系统结束时自动切回摄像头，并通知上层同步 UI 状态
        this.screenTrack.onended = () => {
          void this.setScreenEnabled(false);
          this.emitter.emit("screenShareEnded");
        };
      }
    } else {
      this.screenTrack?.stop();
      this.screenTrack = null;
      await sender.replaceTrack(this.cameraTrack);
    }
  }

  attachLocalVideo(video?: HTMLVideoElement | null): void {
    this.localVideo = video ?? this.localVideo;
    if (!this.localVideo || !this.localStream) return;
    // 同一个流不重复挂：重设 srcObject 会让 <video> 重新加载，画面闪烁
    if (this.localVideo.srcObject === this.localStream) return;
    this.localVideo.muted = true;
    this.localVideo.srcObject = this.localStream;
    void this.localVideo.play().catch(() => {});
  }

  /**
   * SRS 的屏幕共享是把发布中的视频轨道 replaceTrack 掉，没有独立的一路屏幕流——
   * 所以这里返回 null，UI 会回退到"共享内容直接出现在该成员的画面里"（SRS 下本就如此）。
   */
  getScreenStream(): MediaStream | null {
    return null;
  }

  getLocalStream(): MediaStream | null {
    return this.localStream;
  }

  getRemoteStream(identity: string): MediaStream | null {
    return this.subscriptions.get(identity)?.stream ?? null;
  }

  on<K extends keyof RtcProviderEvents>(event: K, cb: RtcProviderEvents[K]): void {
    this.emitter.on(event, cb);
  }

  disconnect(): void {
    // 含正在等待重试（有 timer 但无活跃连接）的对端
    for (const id of new Set([...this.subscriptions.keys(), ...this.retryTimers.keys()])) {
      this.unsubscribe(id);
    }
    try {
      this.publishPc?.close();
    } catch {
      /* ignore */
    }
    this.publishPc = null;
    this.screenTrack?.stop();
    this.screenTrack = null;
    this.voiceProcessor?.dispose();
    this.voiceProcessor = null;
    // 原始麦克风轨道不在 localStream 里（被处理后的轨道替换掉了），得单独停
    this.rawAudioTrack?.stop();
    this.rawAudioTrack = null;
    for (const track of this.localStream?.getTracks() ?? []) {
      track.stop();
    }
    this.localStream = null;
    this.emitter.emit("connectionState", "disconnected");
  }

  /**
   * 用人声处理链替换掉 localStream 里的原始麦克风轨道（发布出去的就是处理后的）。
   * 失败就保留原始轨道——采集侧原生 3A 仍在，通话不受影响。
   */
  private applyVoiceProcessing(): void {
    const stream = this.localStream;
    const raw = stream?.getAudioTracks()[0];
    if (!stream || !raw) {
      return;
    }
    try {
      const processor = new VoiceProcessor();
      const processed = processor.process(raw);
      stream.removeTrack(raw);
      stream.addTrack(processed);
      this.voiceProcessor = processor;
      this.rawAudioTrack = raw;
      logger.info("call-rtc", "人声处理链已启用（高通 + 噪声门 + 压缩 + 限幅）");
    } catch (e) {
      logger.warn("call-rtc", "人声处理链启用失败，回退到采集侧原生降噪", e);
    }
  }
}
