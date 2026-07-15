import { LiveKitRoomClient } from "@/views/call/services/LiveKitRoom";
import {
  RtcEmitter,
  type MediaSession,
  type RtcConnectOptions,
  type RtcProvider,
  type RtcProviderEvents,
} from "./types";

/**
 * LiveKit 媒体后端：包一层已有的 {@link LiveKitRoomClient}。
 * 订阅由 LiveKit SDK 自动托管，故 {@link syncRoster} 空转；本端屏幕共享用 LiveKit 的
 * setScreenShareEnabled。
 */
export class LiveKitProvider implements RtcProvider {
  readonly provider = "livekit" as const;

  private readonly client = new LiveKitRoomClient();
  private readonly emitter = new RtcEmitter();

  async connect(session: MediaSession, opts?: RtcConnectOptions): Promise<void> {
    if (!session.livekit) {
      throw new Error("LiveKit 会话缺少连接参数");
    }
    await this.client.connect({
      serverUrl: session.livekit.serverUrl,
      token: session.livekit.token,
      localVideo: opts?.localVideo ?? null,
      onRemoteStream: (identity, stream, kind) => this.emitter.emit("remoteTrack", identity, stream, kind),
      onParticipantLeft: identity => this.emitter.emit("participantLeft", identity),
      onScreenStream: (identity, stream) => this.emitter.emit("screenTrack", identity, stream),
      onScreenShareEnded: () => this.emitter.emit("screenShareEnded"),
    });
    // 语音通话：连接默认开了摄像头，这里按需关闭
    if (opts?.video === false) {
      await this.setCameraEnabled(false);
    }
    this.emitter.emit("connectionState", "connected");
  }

  /** LiveKit 自动管理订阅，无需按花名册手动拉流。 */
  syncRoster(): void {
    /* no-op */
  }

  async setMicEnabled(enabled: boolean): Promise<void> {
    await this.client.setMicrophoneEnabled(enabled);
  }

  async setCameraEnabled(enabled: boolean): Promise<void> {
    await this.client.setCameraEnabled(enabled);
  }

  /**
   * 屏幕共享开关。**异常必须抛出**：用户在系统选择器里点"取消"时 getDisplayMedia 会 reject，
   * 以前这里把异常吞掉，调用方就以为共享成功了——UI 显示"正在共享"，还把 screenShareOn 广播了出去。
   */
  async setScreenEnabled(enabled: boolean): Promise<void> {
    const participant = (this.client as unknown as { room?: any }).room?.localParticipant;
    if (!participant?.setScreenShareEnabled) {
      throw new Error("LiveKit 未连接，无法切换屏幕共享");
    }
    await participant.setScreenShareEnabled(enabled);
  }

  attachLocalVideo(video?: HTMLVideoElement | null): void {
    this.client.attachLocalVideo(video);
  }

  getLocalStream(): MediaStream | null {
    return this.client.getLocalStream();
  }

  getRemoteStream(identity: string): MediaStream | null {
    return this.client.getRemoteStream(identity);
  }

  getScreenStream(identity: string): MediaStream | null {
    return this.client.getScreenStream(identity);
  }

  on<K extends keyof RtcProviderEvents>(event: K, cb: RtcProviderEvents[K]): void {
    this.emitter.on(event, cb);
  }

  disconnect(): void {
    this.client.close();
    this.emitter.emit("connectionState", "disconnected");
  }
}
