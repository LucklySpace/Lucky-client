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

/** 1:1 通话确定性房间号。须与后端 MessageServiceImpl.p2pRoomId 逐字一致。 */
export function buildP2PRoomId(userA: string | number, userB: string | number): string {
  return `p2p-${[String(userA), String(userB)].sort().join("-")}`;
}
