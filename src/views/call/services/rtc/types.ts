/**
 * 统一媒体后端抽象。
 *
 * 客户端对 LiveKit / SRS 无感：加入房间后服务端(im-meet)下发 {@link MediaSession}，
 * 前端按 {@link MediaSession.provider} 用工厂选出对应的 {@link RtcProvider} 实现，
 * 之后所有推流/订阅/开关麦克风摄像头都走同一接口。
 *
 * 设计约束（见改造方案）：Provider 的 RTCPeerConnection 一律跑在**主线程**，
 * 通过 `<video>.srcObject` 挂载媒体，**绝不把 MediaStream 跨 worker 用 postMessage 传输**
 * （MediaStream 不可结构化克隆，会触发 DataCloneError 使 worker 崩溃）。
 */

/** 与后端 im-meet 下发的媒体会话描述符逐字对齐。 */
export interface MediaSession {
  provider: "livekit" | "srs";
  roomId: string;
  identity: string;
  livekit?: {
    serverUrl: string;
    room: string;
    token: string;
    expiresAt: number;
  };
  srs?: {
    whipUrl: string;
    whepUrl: string;
    app: string;
    streamPrefix: string;
    iceServers: RTCIceServer[];
    expiresAt: number;
  };
}

export type RtcConnectionState = "connected" | "reconnecting" | "disconnected";

export interface RtcProviderEvents {
  /** 收到某参与者的远端轨道（音/视频），stream 可直接挂到该参与者的 <video>。 */
  remoteTrack: (identity: string, stream: MediaStream, kind: string) => void;
  /**
   * 某参与者（含自己）的屏幕共享流变化，stream 为 null 表示共享结束。
   *
   * 屏幕必须是**独立的一路流**：摄像头和屏幕如果混在同一个 MediaStream 里，`<video>` 只会播
   * 其中第一条视频轨道——共享后画面还是摄像头，得把摄像头关掉屏幕才轮得上（真实踩过的坑）。
   */
  screenTrack: (identity: string, stream: MediaStream | null) => void;
  /** 某参与者离开/断开，应释放其远端资源。 */
  participantLeft: (identity: string) => void;
  /** 本端连接态变化。 */
  connectionState: (state: RtcConnectionState) => void;
  /**
   * 本端屏幕共享结束（用户点了系统的"停止共享"，而不是点我们的按钮）。
   * 不监听它，UI 会一直停留在"正在共享"。
   */
  screenShareEnded: () => void;
}

export interface RtcConnectOptions {
  /** 本地预览 video 元素（可空，稍后可用 attachLocalVideo 补挂）。 */
  localVideo?: HTMLVideoElement | null;
  /** 是否带视频（语音通话为 false）。 */
  video?: boolean;
}

/**
 * 媒体后端统一接口。LiveKit 由 SDK 托管订阅；SRS 需要外部按房间花名册驱动订阅，
 * 故用 {@link syncRoster} 告知"当前房间有谁"，Provider 内部据此增量订阅/退订。
 */
export interface RtcProvider {
  readonly provider: MediaSession["provider"];

  connect(session: MediaSession, opts?: RtcConnectOptions): Promise<void>;

  /** 房间花名册变更时调用（identities 含本人）。LiveKit 实现可空转，SRS 据此增量订阅。 */
  syncRoster(identities: string[]): void;

  setMicEnabled(enabled: boolean): Promise<void>;
  setCameraEnabled(enabled: boolean): Promise<void>;
  setScreenEnabled(enabled: boolean): Promise<void>;

  attachLocalVideo(video?: HTMLVideoElement | null): void;
  getLocalStream(): MediaStream | null;
  getRemoteStream(identity: string): MediaStream | null;

  /**
   * 某人的屏幕共享流（identity 传自己即取本端共享流）。与摄像头流严格分开，见
   * {@link RtcProviderEvents.screenTrack}。SRS 用 replaceTrack 换轨、没有独立的屏幕流，返回 null。
   */
  getScreenStream(identity: string): MediaStream | null;

  on<K extends keyof RtcProviderEvents>(event: K, cb: RtcProviderEvents[K]): void;

  disconnect(): void;
}

/** 简单事件分发，供 Provider 实现复用。 */
export class RtcEmitter {
  private readonly handlers: { [K in keyof RtcProviderEvents]?: RtcProviderEvents[K] } = {};

  on<K extends keyof RtcProviderEvents>(event: K, cb: RtcProviderEvents[K]) {
    this.handlers[event] = cb;
  }

  emit<K extends keyof RtcProviderEvents>(event: K, ...args: Parameters<RtcProviderEvents[K]>) {
    const cb = this.handlers[event] as ((...a: Parameters<RtcProviderEvents[K]>) => void) | undefined;
    cb?.(...args);
  }
}

/** 1:1 通话确定性房间号。须与后端 MessageServiceImpl.p2pRoomId 逐字一致。 */
export function buildP2PRoomId(userA: string | number, userB: string | number): string {
  return `p2p-${[String(userA), String(userB)].sort().join("-")}`;
}
