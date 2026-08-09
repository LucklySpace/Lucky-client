import { describe, expect, it } from "vitest";
import {
  VideoQualityPolicy,
  normalizeConnectionQuality,
  VIDEO_QUALITY_PROFILES,
} from "./videoQualityPolicy";

describe("VideoQualityPolicy", () => {
  const policy = new VideoQualityPolicy();

  it("默认从 1080p 起步（网络好至少 1080p）", () => {
    expect(policy.initialLevel).toBe("high");
    expect(VIDEO_QUALITY_PROFILES.high.height).toBe(1080);
  });

  it("poor 未达阈值不降档", () => {
    expect(
      policy.targetLevel({ quality: "poor", current: "high", poorEvents: 1, stableEvents: 0 }),
    ).toBeNull();
  });

  it("连续 poor 达阈值逐档下降 high→medium→low", () => {
    expect(
      policy.targetLevel({ quality: "poor", current: "high", poorEvents: 2, stableEvents: 0 }),
    ).toBe("medium");
    expect(
      policy.targetLevel({ quality: "lost", current: "medium", poorEvents: 2, stableEvents: 0 }),
    ).toBe("low");
  });

  it("已在最低档时不再下降", () => {
    expect(
      policy.targetLevel({ quality: "poor", current: "low", poorEvents: 5, stableEvents: 0 }),
    ).toBeNull();
  });

  it("连续 stable 达阈值逐档回升 low→medium→high", () => {
    expect(
      policy.targetLevel({ quality: "good", current: "low", poorEvents: 0, stableEvents: 3 }),
    ).toBe("medium");
    expect(
      policy.targetLevel({ quality: "excellent", current: "medium", poorEvents: 0, stableEvents: 3 }),
    ).toBe("high");
  });

  it("stable 未达阈值不升档，已在最高档不再上升", () => {
    expect(
      policy.targetLevel({ quality: "good", current: "low", poorEvents: 0, stableEvents: 2 }),
    ).toBeNull();
    expect(
      policy.targetLevel({ quality: "excellent", current: "high", poorEvents: 0, stableEvents: 9 }),
    ).toBeNull();
  });

  it("unknown 不触发切换", () => {
    expect(
      policy.targetLevel({ quality: "unknown", current: "high", poorEvents: 9, stableEvents: 9 }),
    ).toBeNull();
  });

  it("最小切换间隔内不允许再次切换", () => {
    expect(policy.canSwitch(null, 1_000)).toBe(true);
    expect(policy.canSwitch(1_000, 1_000 + 7_999)).toBe(false);
    expect(policy.canSwitch(1_000, 1_000 + 8_000)).toBe(true);
  });

  it("normalizeConnectionQuality 容错归一", () => {
    expect(normalizeConnectionQuality("EXCELLENT")).toBe("excellent");
    expect(normalizeConnectionQuality("good")).toBe("good");
    expect(normalizeConnectionQuality(undefined)).toBe("unknown");
    expect(normalizeConnectionQuality("weird")).toBe("unknown");
  });
});
