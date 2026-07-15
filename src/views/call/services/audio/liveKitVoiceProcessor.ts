import { logger } from "@/hooks/useLogger";
import { VoiceProcessor } from "./VoiceProcessor";

/**
 * 把 {@link VoiceProcessor} 包成 LiveKit 的 TrackProcessor。
 *
 * LiveKit 的 audio TrackProcessor 契约：init 时给你原始轨道和一个 AudioContext，
 * 你把处理后的轨道放在 `processedTrack` 上，SDK 发布的就是它（而不是原始麦克风轨道）。
 * 这是官方扩展点，比"自己 getUserMedia 再 publishTrack"干净：静音/取消发布/设备切换仍归 SDK 管。
 */
export interface LiveKitAudioProcessorOptions {
  track: MediaStreamTrack;
  audioContext?: AudioContext;
}

export function createVoiceTrackProcessor() {
  let processor: VoiceProcessor | null = null;

  const api = {
    name: "lucky-voice-processor",
    processedTrack: undefined as MediaStreamTrack | undefined,

    async init(opts: LiveKitAudioProcessorOptions) {
      processor?.dispose();
      processor = new VoiceProcessor({ context: opts.audioContext });
      api.processedTrack = processor.process(opts.track);
    },

    /** 设备切换/重新采集时 SDK 会调它，按新轨道重建整条链。 */
    async restart(opts: LiveKitAudioProcessorOptions) {
      await api.init(opts);
    },

    async destroy() {
      processor?.dispose();
      processor = null;
      api.processedTrack = undefined;
    }
  };

  return api;
}

/**
 * 给麦克风轨道挂上人声处理链。
 *
 * 挂不上就**如实降级**（记一条 warn 后返回 false），绝不 throw：此时仍有采集侧原生 3A 兜底，
 * 通话该有声音还是有声音——降噪是增强，不能让它成为通话的前置条件。
 */
export async function applyVoiceProcessor(room: any): Promise<boolean> {
  const track = findMicrophoneTrack(room);
  if (!track) {
    logger.debug("call-rtc", "未找到麦克风轨道，跳过人声处理链");
    return false;
  }
  if (typeof track.setProcessor !== "function") {
    logger.warn("call-rtc", "当前 livekit-client 不支持音频 TrackProcessor，仅启用采集侧原生降噪");
    return false;
  }
  if (track.getProcessor?.()) {
    return true; // 已挂过（例如取消静音后重新发布）
  }

  try {
    await track.setProcessor(createVoiceTrackProcessor());
    logger.info("call-rtc", "人声处理链已启用（高通 + 噪声门 + 压缩 + 限幅）");
    return true;
  } catch (e) {
    logger.warn("call-rtc", "人声处理链启用失败，回退到采集侧原生降噪", e);
    return false;
  }
}

function findMicrophoneTrack(room: any): any {
  const publications = room?.localParticipant?.trackPublications?.values?.() ?? [];
  for (const publication of publications) {
    if (publication?.kind === "audio" && publication?.source === "microphone") {
      return publication.track ?? publication.audioTrack ?? null;
    }
  }
  return null;
}
