import { buildAudioConstraints, buildVideoConstraints } from "./audio/voiceCapture";
import { applyVoiceProcessor } from "./audio/liveKitVoiceProcessor";

type TrackKind = "audio" | "video" | string;

export interface LiveKitConnectOptions {
  serverUrl: string;
  token: string;
  localVideo?: HTMLVideoElement | null;
  onRemoteStream?: (identity: string, stream: MediaStream, kind: TrackKind) => void;
  onParticipantLeft?: (identity: string) => void;
  /** 某人（含自己）的屏幕共享流变化，null 表示共享结束。 */
  onScreenStream?: (identity: string, stream: MediaStream | null) => void;
  /** 本端屏幕共享结束（含用户点系统"停止共享"）。 */
  onScreenShareEnded?: () => void;
}

/**
 * LiveKit 房间客户端。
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

  async connect(options: LiveKitConnectOptions) {
    if (this.room) {
      return;
    }

    const livekit = await import("livekit-client");
    const Room = (livekit as any).Room;
    const RoomEvent = (livekit as any).RoomEvent;
    const AudioPresets = (livekit as any).AudioPresets;

    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      // 采集侧原生 3A（AEC/NS/AGC）：降噪的第一道，也是唯一能拿到扬声器回放参考信号的一道
      audioCaptureDefaults: buildAudioConstraints(),
      videoCaptureDefaults: buildVideoConstraints(),
      publishDefaults: {
        simulcast: true,
        videoCodec: "vp8",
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

    await room.connect(options.serverUrl, options.token);
    await room.localParticipant.setMicrophoneEnabled(true);
    await applyVoiceProcessor(room);
    await room.localParticipant.setCameraEnabled(true);
    this.refreshLocalStream();
    this.attachLocalVideo(options.localVideo);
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

  async setMicrophoneEnabled(enabled: boolean) {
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

  close() {
    try {
      this.room?.disconnect?.();
    } finally {
      this.room = null;
      this.localStream = null;
      this.localScreenStream = null;
      this.remoteStreams.clear();
      this.screenStreams.clear();
    }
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
// 注：1:1 房间号统一用 rtc/types 的 buildP2PRoomId（与后端 p2pRoomId 同口径），此处不再重复定义。
