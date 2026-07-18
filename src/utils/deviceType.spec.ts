import { describe, it, expect, vi } from "vitest";
import enUS from "@/assets/i18n/en-US.json";
import zhCN from "@/assets/i18n/zh-CN.json";
import { deviceGroupLabelKey, deviceTypeLabelKey, resolveDeviceType } from "./deviceType";

const platformMock = vi.fn();
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => platformMock() }));

describe("resolveDeviceType", () => {
  // 曾经用构建期常量 VITE_DEVICE_TYPE：同一份产物在 Mac/Win 上报同一个值，
  // Windows 用户会在「已登录设备」里看到自己是 Mac。故必须运行时探测。
  it("按运行时平台解析，而非构建期常量", () => {
    const cases: Array<[string, string]> = [
      ["macos", "mac"],
      ["windows", "win"],
      ["linux", "linux"],
      ["android", "android"],
      ["ios", "ios"],
    ];
    for (const [platform, expected] of cases) {
      platformMock.mockReturnValue(platform);
      expect(resolveDeviceType()).toBe(expected);
    }
  });

  // 服务端 IMDeviceType.ofOrDefault 认不出的值会兜底成 web，那样该端会被归进 WEB 组、
  // 与真正的网页端互踢。故客户端也必须先收敛到取值域内。
  it("未知平台回退 web，不发服务端不认识的值", () => {
    platformMock.mockReturnValue("freebsd");
    expect(resolveDeviceType()).toBe("web");
  });

  it("非 Tauri 环境（探测抛错）回退 web 而不是崩", () => {
    platformMock.mockImplementation(() => {
      throw new Error("not tauri");
    });
    expect(resolveDeviceType()).toBe("web");
  });
});

// 工具只给 i18n key、不给译文：译文属展示层。在这里硬编码中文会让英文用户看到中文设备名，
// 而 vue-i18n 找不到 key 会**静默把 key 原样渲染**到界面上（见 i18nKeys.spec）。
describe("i18n key", () => {
  it("设备类型 → key（大小写不敏感）", () => {
    expect(deviceTypeLabelKey("mac")).toBe("pages.settings.devices.type.mac");
    expect(deviceTypeLabelKey("WIN")).toBe("pages.settings.devices.type.win");
    expect(deviceTypeLabelKey("web")).toBe("pages.settings.devices.type.web");
  });

  it("设备分组 → key（大小写不敏感）", () => {
    expect(deviceGroupLabelKey("MOBILE")).toBe("pages.settings.devices.group.mobile");
    expect(deviceGroupLabelKey("desktop")).toBe("pages.settings.devices.group.desktop");
  });

  // 服务端将来加了新设备类型、客户端还没跟上时：必须落到 unknown，
  // 而不是拼出 `...type.watch` 这种不存在的 key —— 那会在界面上直接显示原始 key。
  it("未知取值收敛到 unknown，不拼出不存在的 key", () => {
    expect(deviceTypeLabelKey("watch")).toBe("pages.settings.devices.type.unknown");
    expect(deviceTypeLabelKey(undefined)).toBe("pages.settings.devices.type.unknown");
    expect(deviceGroupLabelKey("tv")).toBe("pages.settings.devices.group.unknown");
    expect(deviceGroupLabelKey(null)).toBe("pages.settings.devices.group.unknown");
  });
});

/**
 * 这些 key 是**动态拼**出来的（`...type.${type}`），i18nKeys.spec 的字面量扫描看不见它们——
 * 词条被删/拼错时没有任何测试会红，界面上直接显示原始 key。故在这里逐个兑现。
 */
describe("动态 key 必须都有词条", () => {
  const resolve = (messages: Record<string, any>, key: string) =>
    key.split(".").reduce<any>((node, part) => (node == null ? undefined : node[part]), messages);

  const allKeys = [
    ...["mac", "win", "linux", "android", "ios", "web", "watch"].map(deviceTypeLabelKey),
    ...["mobile", "desktop", "web", "tv"].map(deviceGroupLabelKey),
  ];

  it.each([
    ["zh-CN", zhCN],
    ["en-US", enUS],
  ])("%s 覆盖全部设备 key（含 unknown 兜底）", (_locale, file) => {
    for (const key of allKeys) {
      expect(resolve((file as any).messages, key), key).toBeTypeOf("string");
    }
  });
});
