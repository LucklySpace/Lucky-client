/**
 * 视频通话的自适应画质策略（纯逻辑，无 LiveKit 依赖，便于单测）。
 *
 * 设计与移动端 `livekit_media_quality_policy.dart` 对齐：默认优先 1080p，网络持续变差时沿
 * 1080p → 720p → 360p 逐档下降；网络恢复稳定后再逐档回升。判定只依赖 LiveKit 上报的连接质量，
 * 不做额外主动探测，避免通话中增加流量与耗电。滞后（连续 N 次同向事件才切换）+ 最小切换间隔
 * 抑制在临界带宽反复抖动。
 */

export type VideoQualityLevel = "low" | "medium" | "high";

/** LiveKit ConnectionQuality 的字符串取值。 */
export type ConnectionQualityLevel = "excellent" | "good" | "poor" | "lost" | "unknown";

export interface VideoQualityProfile {
  level: VideoQualityLevel;
  /** 档位序（low=0 < medium=1 < high=2），用于逐档步进。 */
  rank: number;
  width: number;
  height: number;
  frameRate: number;
  /** i18n 文案键，供 UI 展示当前档位。 */
  labelKey: string;
}

/** 由低到高的档位阶梯（360p / 720p / 1080p）。 */
export const VIDEO_QUALITY_PROFILES: Record<VideoQualityLevel, VideoQualityProfile> = {
  low: { level: "low", rank: 0, width: 640, height: 360, frameRate: 30, labelKey: "call.quality_360p" },
  medium: { level: "medium", rank: 1, width: 1280, height: 720, frameRate: 30, labelKey: "call.quality_720p" },
  high: { level: "high", rank: 2, width: 1920, height: 1080, frameRate: 30, labelKey: "call.quality_1080p" },
};

/** 阶梯（升序），供逐档步进。 */
const LADDER: VideoQualityLevel[] = ["low", "medium", "high"];

export interface VideoQualityPolicyOptions {
  /** 连续多少次「差」事件才降一档。 */
  poorEventsBeforeDowngrade?: number;
  /** 连续多少次「稳」事件才升一档。 */
  stableEventsBeforeUpgrade?: number;
  /** 两次切换之间的最小间隔（毫秒），避免临界抖动。 */
  minSwitchIntervalMs?: number;
}

export class VideoQualityPolicy {
  readonly poorEventsBeforeDowngrade: number;
  readonly stableEventsBeforeUpgrade: number;
  readonly minSwitchIntervalMs: number;

  constructor(options: VideoQualityPolicyOptions = {}) {
    this.poorEventsBeforeDowngrade = options.poorEventsBeforeDowngrade ?? 2;
    this.stableEventsBeforeUpgrade = options.stableEventsBeforeUpgrade ?? 3;
    this.minSwitchIntervalMs = options.minSwitchIntervalMs ?? 8000;
  }

  /** 初始档位：默认 1080p（网络好至少 1080p）。 */
  get initialLevel(): VideoQualityLevel {
    return "high";
  }

  /** 是否已过最小切换间隔。 */
  canSwitch(lastSwitchAt: number | null, now: number): boolean {
    if (lastSwitchAt == null) return true;
    return now - lastSwitchAt >= this.minSwitchIntervalMs;
  }

  /**
   * 依当前连接质量与滞后计数，给出应切换到的目标档位（逐档步进）；无需切换时返回 null。
   *
   * @param quality      本端最新连接质量
   * @param current      当前画质档位
   * @param poorEvents   已累计的连续「差」事件数
   * @param stableEvents 已累计的连续「稳」事件数
   */
  targetLevel(params: {
    quality: ConnectionQualityLevel;
    current: VideoQualityLevel;
    poorEvents: number;
    stableEvents: number;
  }): VideoQualityLevel | null {
    const { quality, current, poorEvents, stableEvents } = params;
    switch (quality) {
      case "lost":
      case "poor":
        return poorEvents >= this.poorEventsBeforeDowngrade ? step(current, -1) : null;
      case "good":
      case "excellent":
        return stableEvents >= this.stableEventsBeforeUpgrade ? step(current, +1) : null;
      case "unknown":
      default:
        return null;
    }
  }
}

/** 在阶梯上步进一档（到顶/到底返回 null，表示已无可切换）。 */
function step(level: VideoQualityLevel, delta: number): VideoQualityLevel | null {
  const index = LADDER.indexOf(level);
  const next = index + delta;
  if (index < 0 || next < 0 || next >= LADDER.length) return null;
  return LADDER[next];
}

/** 归一化 LiveKit 上报的连接质量（可能是枚举字符串，也可能大小写不一）。 */
export function normalizeConnectionQuality(raw: unknown): ConnectionQualityLevel {
  const value = String(raw ?? "").toLowerCase();
  if (value === "excellent" || value === "good" || value === "poor" || value === "lost") {
    return value;
  }
  return "unknown";
}
