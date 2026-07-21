/**
 * 媒体后端共享类型。媒体后端只有 LiveKit（SRS/WHIP-WHEP 链路已移除），故不再有 Provider 抽象层——
 * 通话窗口/会场直接用 {@link LiveKitRoomClient}。这里只留仍需跨文件共享的**线类型**与工具。
 *
 * 设计约束：RTCPeerConnection 一律跑在**主线程**，通过 `<video>.srcObject` 挂载媒体，
 * 绝不把 MediaStream 跨 worker 用 postMessage 传输（不可结构化克隆，会触发 DataCloneError）。
 */

/** 与后端 im-live 下发的媒体会话描述符逐字对齐（call.state 帧内 mediaSession 同形状）。 */
export interface MediaSession {
  provider: "livekit";
  roomId: string;
  identity: string;
  livekit?: {
    serverUrl: string;
    room: string;
    token: string;
    expiresAt: number;
  };
}

export type RtcConnectionState = "connected" | "reconnecting" | "disconnected";

/**
 * 新建 1:1 通话房间号：{@code call-p2p-<video|voice>-<uuid>}——自描述（看名即知私聊+视频/语音），uuid 不编码 userId。
 * 由主叫生成一次，被叫从 INVITING 帧回读；入会鉴权改由服务端按会话参与者判定。
 * 前缀须与后端 {@code Constants.P2P_ROOM_PREFIX} 逐字一致；媒体类型仅作可读标签。
 */
export function newP2PRoomId(mediaType: "video" | "voice"): string {
  return `call-p2p-${mediaType}-${randomToken()}`;
}

/**
 * 新建群通话房间号：{@code call-group-<groupId>-<uuid>}——自描述（看名即知群聊及所属群），uuid 保证每通唯一。
 * 房间号只用于定位；能否入会由服务端按群成员身份校验。前缀须与后端 {@code Constants.GROUP_ROOM_PREFIX} 一致。
 */
export function newGroupRoomId(groupId: string | number): string {
  return `call-group-${groupId}-${randomToken()}`;
}

function randomToken(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
