import { buildAudioConstraints, buildVideoConstraints } from "./audio/voiceCapture";
import { applyVoiceProcessor } from "./audio/liveKitVoiceProcessor";
import type { MediaSession, RtcConnectionState } from "./rtc/types";
import {
  VideoQualityPolicy,
  VIDEO_QUALITY_PROFILES,
  normalizeConnectionQuality,
  type ConnectionQualityLevel,
  type VideoQualityLevel,
} from "./videoQualityPolicy";

type TrackKind = "audio" | "video" | string;

/**
 * 连接选项：本地预览元素、是否带视频，以及各类媒体事件回调。
 * 回调直接进 connect（取代早先 RtcProvider 的 on()/emitter 事件层——媒体后端只有 LiveKit，无需再抽象）。
 */
export interface LiveKitConnectOptions {
  localVideo?: HTMLVideoElement | null;
  /** 是否带视频（语音通话为 false：连接后不开摄像头）。 */
  video?: boolean;
  onRemoteStream?: (identity: string, stream: MediaStream, kind: TrackKind) => void;
  onParticipantLeft?: (identity: string) => void;
  /** 某人（含自己）的屏幕共享流变化，null 表示共享结束。 */
  onScreenStream?: (identity: string, stream: MediaStream | null) => void;
  /** 本端屏幕共享结束（含用户点系统"停止共享"）。 */
  onScreenShareEnded?: () => void;
  /** 本端连接态（connected/disconnected）。 */
  onConnectionState?: (state: RtcConnectionState) => void;
  /** 本端连接质量变化（excellent/good/poor/lost/unknown），供 UI 显示网络状况。 */
  onConnectionQuality?: (quality: ConnectionQualityLevel) => void;
  /** 本端视频画质档位变化（网络自适应升/降档后回调），供 UI 显示当前清晰度。 */
  onVideoQuality?: (level: VideoQualityLevel) => void;
}

/**
 * LiveKit 房间客户端（媒体后端的唯一实现，直接被通话窗口/会场使用）。
 *
 * <b>摄像头流与屏幕流必须分开</b>：LiveKit 的屏幕共享是一条独立轨道，若把它和摄像头轨道塞进同一个
 * MediaStream，`<video>` 只会播第一条视频轨道——共享后画面还是摄像头，要把摄像头关掉屏幕才轮得上。
 * 因此这里维护两套流：camera/mic 走 localStream/remoteStreams，screen_share 走 screenStreams。
 */
export class LiveKitRoomClient {
  private room: any = null;
  private localStream: MediaStream | null = null;
  private localScreenStream: MediaStream | null = null;
  private remoteStreams = new Map<string, MediaStream>();
  /** identity -> 屏幕共享流（含本人）。 */
  private screenStreams = new Map<string, MediaStream>();
  private onConnectionState?: (state: RtcConnectionState) => void;
  private onConnectionQuality?: (quality: ConnectionQualityLevel) => void;
  private onVideoQuality?: (level: VideoQualityLevel) => void;

  // ---- 网络自适应画质（与移动端 CallVideoQualityPolicy 对齐）----
  private readonly qualityPolicy = new VideoQualityPolicy();
  private currentQualityLevel: VideoQualityLevel = "high";
  private poorQualityEvents = 0;
  private stableQualityEvents = 0;
  private lastQualitySwitchAt: number | null = null;
  private switchingQuality = false;

  async connect(session: MediaSession, options: LiveKitConnectOptions = {}) {
    if (this.room) {
      return;
    }
    if (!session.livekit) {
      throw new Error("LiveKit 会话缺少连接参数");
    }
    this.onConnectionState = options.onConnectionState;
    this.onConnectionQuality = options.onConnectionQuality;
    this.onVideoQuality = options.onVideoQuality;
    this.resetQualityState();

    const livekit = await import("livekit-client");
    const Room = (livekit as any).Room;
    const RoomEvent = (livekit as any).RoomEvent;
    const AudioPresets = (livekit as any).AudioPresets;
    const VideoPresets = (livekit as any).VideoPresets;

    const room = new Room({
      adaptiveStream: true, // 订阅侧：按渲染尺寸自适应订阅分辨率，省流量
      dynacast: true, // 无人订阅的 simulcast 层自动停发
      // 采集侧原生 3A（AEC/NS/AGC）：降噪的第一道，也是唯一能拿到扬声器回放参考信号的一道
      audioCaptureDefaults: buildAudioConstraints(),
      videoCaptureDefaults: buildVideoConstraints(), // 1080p 采集上限
      publishDefaults: {
        simulcast: true,
        videoCodec: "vp8",
        // 顶层 1080p 编码；低层 180/360/720 供 SFU 与拥塞控制在弱网下逐层丢弃，
        // 与主动切档策略互为兜底：即便主动 restartTrack 失败，仍能按带宽自动降级。
        videoEncoding: VideoPresets?.h1080?.encoding,
        videoSimulcastLayers: [VideoPresets?.h180, VideoPresets?.h360, VideoPresets?.h720].filter(Boolean),
        // 语音档：单声道 ~24kbps，Opus 会启用为语音优化的编码模式
        audioPreset: AudioPresets?.speech,
        // DTX：静音期不发音频包。配合噪声门效果显著——门压下去之后编码器认得出这是静音
        dtx: true,
        // RED：音频包冗余，弱网下丢包不至于把词吞掉（音频码率低，冗余的代价很小）
        red: true
      }
    });
    this.room = room;

    room.on(RoomEvent.TrackSubscribed, (track: any, publication: any, participant: any) => {
      const mediaTrack = track.mediaStreamTrack;
      if (!mediaTrack) {
        return;
      }
      const identity = participant.identity;

      if (isScreenShare(publication, track)) {
        const stream = this.ensureStream(this.screenStreams, identity);
        if (!stream.getTracks().includes(mediaTrack)) {
          stream.addTrack(mediaTrack);
        }
        options.onScreenStream?.(identity, stream);
        return;
      }

      const stream = this.ensureStream(this.remoteStreams, identity);
      if (!stream.getTracks().includes(mediaTrack)) {
        stream.addTrack(mediaTrack);
      }
      options.onRemoteStream?.(identity, stream, track.kind);
    });

    room.on(RoomEvent.TrackUnsubscribed, (track: any, publication: any, participant: any) => {
      const identity = participant.identity;
      const mediaTrack = track.mediaStreamTrack;
      if (!mediaTrack) {
        return;
      }

      if (isScreenShare(publication, track)) {
        const stream = this.screenStreams.get(identity);
        stream?.removeTrack(mediaTrack);
        if (stream && stream.getTracks().length === 0) {
          this.screenStreams.delete(identity);
          options.onScreenStream?.(identity, null);
        }
        return;
      }

      this.remoteStreams.get(identity)?.removeTrack(mediaTrack);
    });

    room.on(RoomEvent.ParticipantDisconnected, (participant: any) => {
      this.remoteStreams.delete(participant.identity);
      this.screenStreams.delete(participant.identity);
      options.onParticipantLeft?.(participant.identity);
    });

    // 本端发布/取消发布轨道（开关摄像头、开始/结束共享）后，两套本地流都要重算
    room.on(RoomEvent.LocalTrackPublished, (publication: any) => {
      this.refreshLocalStream();
      if (isScreenShare(publication, publication?.track)) {
        options.onScreenStream?.(this.localIdentity(), this.localScreenStream);
      }
    });

    // 用户从系统的"停止共享"结束共享时，LiveKit 会 unpublish 该轨道；不接这个事件 UI 会一直显示"正在共享"
    room.on(RoomEvent.LocalTrackUnpublished, (publication: any) => {
      this.refreshLocalStream();
      if (isScreenShare(publication, publication?.track)) {
        options.onScreenStream?.(this.localIdentity(), null);
        options.onScreenShareEnded?.();
      }
    });

    // 网络抖动：LiveKit 正在重连/已重连——上抛给调用方做「网络异常」提示与恢复
    room.on(RoomEvent.Reconnecting, () => options.onConnectionState?.("reconnecting"));
    room.on(RoomEvent.Reconnected, () => options.onConnectionState?.("connected"));

    // 本端连接质量变化：驱动网络自适应画质（网好回 1080p，网差逐档下降）
    room.on(RoomEvent.ConnectionQualityChanged, (quality: any, participant: any) => {
      if (!participant?.isLocal) {
        return;
      }
      const level = normalizeConnectionQuality(quality);
      this.onConnectionQuality?.(level);
      void this.adaptVideoQuality(level);
    });

    await room.connect(session.livekit.serverUrl, session.livekit.token);
    await room.localParticipant.setMicrophoneEnabled(true);
    await applyVoiceProcessor(room);
    // 语音通话（video===false）不开摄像头，避免先开后关的抖动
    await room.localParticipant.setCameraEnabled(options.video !== false);
    this.refreshLocalStream();
    this.attachLocalVideo(options.localVideo);
    this.onConnectionState?.("connected");
  }

  attachLocalVideo(video?: HTMLVideoElement | null) {
    if (!video || !this.localStream) {
      return;
    }
    // 已经挂的是同一个流就别再 set：重设 srcObject 会让 <video> 重新加载，画面闪烁
    if (video.srcObject === this.localStream) {
      return;
    }
    video.muted = true;
    video.srcObject = this.localStream;
    void video.play().catch(() => {});
  }

  attachRemoteVideo(identity: string, video?: HTMLVideoElement | null) {
    if (!video) {
      return;
    }
    const stream = this.remoteStreams.get(identity);
    if (!stream || video.srcObject === stream) {
      return;
    }
    video.srcObject = stream;
    void video.play().catch(() => {});
  }

  getLocalStream() {
    return this.localStream;
  }

  getRemoteStream(identity: string) {
    return this.remoteStreams.get(identity) ?? null;
  }

  /** 某人的屏幕共享流（identity 传自己即本端共享流）。 */
  getScreenStream(identity: string) {
    if (identity && identity === this.localIdentity()) {
      return this.localScreenStream;
    }
    return this.screenStreams.get(identity) ?? null;
  }

  async setMicEnabled(enabled: boolean) {
    await this.room?.localParticipant?.setMicrophoneEnabled?.(enabled);
    // 取消静音可能是重新采集/重新发布轨道，处理链要跟着补挂（applyVoiceProcessor 幂等）
    if (enabled && this.room) {
      await applyVoiceProcessor(this.room);
    }
    this.refreshLocalStream();
  }

  async setCameraEnabled(enabled: boolean) {
    await this.room?.localParticipant?.setCameraEnabled?.(enabled);
    this.refreshLocalStream();
  }

  /**
   * 屏幕共享开关。**异常必须抛出**：用户在系统选择器点"取消"时 getDisplayMedia 会 reject，
   * 吞掉的话调用方会误以为共享成功（UI 显示"正在共享"并广播出去）。
   */
  async setScreenEnabled(enabled: boolean) {
    const participant = this.room?.localParticipant;
    if (!participant?.setScreenShareEnabled) {
      throw new Error("LiveKit 未连接，无法切换屏幕共享");
    }
    await participant.setScreenShareEnabled(enabled);
  }

  disconnect() {
    try {
      this.room?.disconnect?.();
    } finally {
      this.room = null;
      this.localStream = null;
      this.localScreenStream = null;
      this.remoteStreams.clear();
      this.screenStreams.clear();
      this.onConnectionState?.("disconnected");
      this.onConnectionState = undefined;
      this.onConnectionQuality = undefined;
      this.onVideoQuality = undefined;
      this.resetQualityState();
    }
  }

  /**
   * 依本端连接质量做网络自适应画质：滞后计数（连续差/稳达阈值）后逐档升/降，最小间隔内不重复切换。
   * 与移动端 CallVideoQualityPolicy 同一套判定，行为一致。
   */
  private async adaptVideoQuality(quality: ConnectionQualityLevel) {
    if (!this.room) {
      return;
    }
    switch (quality) {
      case "lost":
      case "poor":
        this.poorQualityEvents += 1;
        this.stableQualityEvents = 0;
        break;
      case "good":
      case "excellent":
        this.stableQualityEvents += 1;
        this.poorQualityEvents = 0;
        break;
      default:
        return; // unknown：不动
    }

    const target = this.qualityPolicy.targetLevel({
      quality,
      current: this.currentQualityLevel,
      poorEvents: this.poorQualityEvents,
      stableEvents: this.stableQualityEvents,
    });
    if (!target) {
      return;
    }
    if (!this.qualityPolicy.canSwitch(this.lastQualitySwitchAt, Date.now())) {
      return;
    }
    await this.applyVideoQuality(target);
  }

  private async applyVideoQuality(level: VideoQualityLevel) {
    if (this.switchingQuality) {
      return;
    }
    const track = this.localCameraTrack();
    if (typeof track?.restartTrack !== "function") {
      return; // 无本地摄像头轨（纯语音/未开摄像头）：交给 simulcast 自动降级即可
    }
    const profile = VIDEO_QUALITY_PROFILES[level];

    this.switchingQuality = true;
    try {
      await track.restartTrack({
        resolution: { width: profile.width, height: profile.height, frameRate: profile.frameRate },
      });
      this.currentQualityLevel = level;
      this.lastQualitySwitchAt = Date.now();
      // 切换后重置计数：每一档升/降都需重新累计足够证据，避免一次抖动连跳多档
      this.poorQualityEvents = 0;
      this.stableQualityEvents = 0;
      this.refreshLocalStream();
      this.onVideoQuality?.(level);
    } catch {
      // 主动切档失败不致命：simulcast + 拥塞控制仍会按可用带宽自动丢弃/恢复层
    } finally {
      this.switchingQuality = false;
    }
  }

  /** 取本端摄像头视频轨（排除屏幕共享），供自适应 restartTrack 使用。 */
  private localCameraTrack(): any {
    const participant = this.room?.localParticipant;
    if (!participant) {
      return null;
    }
    for (const publication of participant.trackPublications?.values?.() ?? []) {
      const track = publication.track ?? publication.videoTrack;
      if (!track?.mediaStreamTrack) {
        continue;
      }
      if (track.kind && track.kind !== "video") {
        continue;
      }
      if (isScreenShare(publication, track)) {
        continue;
      }
      return track;
    }
    return null;
  }

  private resetQualityState() {
    this.currentQualityLevel = this.qualityPolicy.initialLevel;
    this.poorQualityEvents = 0;
    this.stableQualityEvents = 0;
    this.lastQualitySwitchAt = null;
    this.switchingQuality = false;
  }

  localIdentity(): string {
    return this.room?.localParticipant?.identity ?? "";
  }

  private ensureStream(map: Map<string, MediaStream>, identity: string) {
    let stream = map.get(identity);
    if (!stream) {
      stream = new MediaStream();
      map.set(identity, stream);
    }
    return stream;
  }

  /** 重算本地两套流：摄像头/麦克风一套，屏幕共享单独一套。 */
  private refreshLocalStream() {
    const participant = this.room?.localParticipant;
    if (!participant) {
      return;
    }
    const camera = new MediaStream();
    const screen = new MediaStream();
    for (const publication of participant.trackPublications?.values?.() ?? []) {
      const mediaTrack = publication.track?.mediaStreamTrack;
      if (!mediaTrack) {
        continue;
      }
      if (isScreenShare(publication, publication.track)) {
        screen.addTrack(mediaTrack);
      } else {
        camera.addTrack(mediaTrack);
      }
    }
    this.localStream = camera;
    this.localScreenStream = screen.getTracks().length > 0 ? screen : null;
  }
}

/** LiveKit 的 source 在 publication 与 track 上都可能出现，两处都认。 */
function isScreenShare(publication: any, track?: any): boolean {
  const source = publication?.source ?? track?.source;
  return typeof source === "string" && source.toLowerCase().includes("screen");
}
// 注：1:1 房间号由主叫用 rtc/types 的 newP2PRoomId 生成（不透明 uuid），此处不重复定义。
