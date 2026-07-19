import { LiveKitProvider } from "./LiveKitProvider";
import type { MediaSession, RtcProvider } from "./types";

export * from "./types";
export { LiveKitProvider } from "./LiveKitProvider";

/**
 * 按服务端下发的 {@link MediaSession.provider} 选出媒体后端实现。
 * 当前仅 LiveKit（SRS/WHIP-WHEP 链路已移除）；保留工厂作为未来换后端的唯一接缝。
 */
export function createRtcProvider(_session: MediaSession): RtcProvider {
  return new LiveKitProvider();
}
