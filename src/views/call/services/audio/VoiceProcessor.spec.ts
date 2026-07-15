import { describe, expect, it, vi } from "vitest";
import { gateTargetGain, nextGateOpen } from "./VoiceProcessor";
import { buildAudioConstraints, buildVideoConstraints, supportsVoiceIsolation } from "./voiceCapture";

describe("噪声门判决（迟滞）", () => {
  it("关着时，要超过开门阈值才开", () => {
    expect(nextGateOpen(0.005, false)).toBe(false);
    // 高于关门阈值(0.012)但低于开门阈值(0.02)：关着就该继续关着，否则底噪会把门顶开
    expect(nextGateOpen(0.015, false)).toBe(false);
    expect(nextGateOpen(0.03, false)).toBe(true);
  });

  it("开着时，要低于关门阈值才关（迟滞，避免临界抖动）", () => {
    expect(nextGateOpen(0.015, true)).toBe(true);
    expect(nextGateOpen(0.03, true)).toBe(true);
    expect(nextGateOpen(0.005, true)).toBe(false);
  });

  it("关门留残余增益而不是全静音（远端不会觉得断线）", () => {
    expect(gateTargetGain(true)).toBe(1);
    expect(gateTargetGain(false)).toBeGreaterThan(0);
    expect(gateTargetGain(false)).toBeLessThan(0.2);
  });
});

describe("采集约束", () => {
  it("启用原生 3A 并锁单声道", () => {
    const audio = buildAudioConstraints();
    expect(audio.echoCancellation).toBe(true);
    expect(audio.noiseSuppression).toBe(true);
    expect(audio.autoGainControl).toBe(true);
    expect(audio.channelCount).toBe(1);
  });

  it("采样率用 ideal 而非 exact（蓝牙耳机只能给 16k，exact 会直接拿不到麦克风）", () => {
    expect(buildAudioConstraints().sampleRate).toEqual({ ideal: 48_000 });
  });

  it("指定设备时才带 deviceId", () => {
    expect(buildAudioConstraints().deviceId).toBeUndefined();
    expect(buildAudioConstraints("mic-1").deviceId).toEqual({ exact: "mic-1" });
    expect(buildVideoConstraints("cam-1").deviceId).toEqual({ exact: "cam-1" });
  });

  it("voiceIsolation 只在实现宣称支持时才下发", () => {
    const getSupportedConstraints = vi.fn(() => ({ voiceIsolation: true }));
    vi.stubGlobal("navigator", { mediaDevices: { getSupportedConstraints } });
    expect(supportsVoiceIsolation()).toBe(true);
    expect((buildAudioConstraints() as { voiceIsolation?: boolean }).voiceIsolation).toBe(true);

    vi.stubGlobal("navigator", { mediaDevices: { getSupportedConstraints: () => ({}) } });
    expect(supportsVoiceIsolation()).toBe(false);
    expect((buildAudioConstraints() as { voiceIsolation?: boolean }).voiceIsolation).toBeUndefined();

    vi.unstubAllGlobals();
  });
});
