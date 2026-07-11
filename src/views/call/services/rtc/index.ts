import { LiveKitProvider } from "./LiveKitProvider";
import { SrsProvider } from "./SrsProvider";
import type { MediaSession, RtcProvider } from "./types";

export * from "./types";
export { LiveKitProvider } from "./LiveKitProvider";
export { SrsProvider, srsMediaUrl, srsStreamName } from "./SrsProvider";

/**
 * 按服务端下发的 {@link MediaSession.provider} 选出媒体后端实现。
 * 客户端其余逻辑对具体后端无感。
 */
export function createRtcProvider(session: MediaSession): RtcProvider {
  switch (session.provider) {
    case "srs":
      return new SrsProvider();
    case "livekit":
    default:
      return new LiveKitProvider();
  }
}
