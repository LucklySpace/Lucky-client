import { platform as appPlatform } from "@tauri-apps/plugin-os";

/**
 * 本端上报给服务端的 deviceType —— **单一出口**。
 *
 * ## 为什么不能用 `VITE_DEVICE_TYPE`
 *
 * 那是<b>构建期</b>常量：同一份产物在 Mac 和 Windows 上会上报同一个值，
 * 于是「已登录设备」列表里 Windows 用户会看到自己是「Mac」。故一律运行时探测。
 *
 * ## 取值口径
 *
 * 必须落在服务端 `IMDeviceType` 的取值域内（android/ios/web/mac/win/linux），
 * 否则 connect 侧 `IMDeviceType.ofOrDefault` 会兜底成 `web`，
 * 该端就会被归进 WEB 组——与真正的网页端<b>互相踢掉</b>。
 *
 * 注意分组（`DeviceGroup`）由服务端按类型推导：mac/win/linux → DESKTOP，
 * android/ios → MOBILE，web → WEB。每组只保留最后登录的一台。
 */

/** 服务端 IMDeviceType 的取值域 */
export type DeviceType = "android" | "ios" | "web" | "mac" | "win" | "linux";

const PLATFORM_TO_DEVICE: Record<string, DeviceType> = {
  macos: "mac",
  windows: "win",
  linux: "linux",
  android: "android",
  ios: "ios",
};

/**
 * 解析本端 deviceType。
 *
 * 不缓存：`platform()` 只是读取 Tauri 启动时注入的值，同步且廉价，缓存反而是过早优化。
 *
 * 探测失败时回退 `web`——宁可归进 WEB 组，也不要发一个服务端不认识的值：
 * 后者同样会被 `ofOrDefault` 兜底成 web，但少了一条可排查的线索。
 */
export function resolveDeviceType(): DeviceType {
  try {
    return PLATFORM_TO_DEVICE[appPlatform()] ?? "web";
  } catch {
    // 非 Tauri 环境（如浏览器里跑 dev server）拿不到平台，按网页端处理
    return "web";
  }
}

/**
 * 设备类型 → i18n key。
 *
 * 只给 key、不给译文：译文属展示层，在这里硬编码中文会让英文用户看到中文设备名。
 * 未知取值收敛到 `unknown`，绝不拼出 `...type.watch` 这种不存在的 key——
 * vue-i18n 找不到 key 会**静默把 key 原样渲染**到界面上（i18nKeys.spec 就是为此存在）。
 */
export function deviceTypeLabelKey(deviceType?: string | null): string {
  const known = ["mac", "win", "linux", "android", "ios", "web"];
  const type = String(deviceType ?? "").toLowerCase();
  return `pages.settings.devices.type.${known.includes(type) ? type : "unknown"}`;
}

/**
 * 设备分组 → i18n key。分组是服务端注册表的键，每组至多一台。
 */
export function deviceGroupLabelKey(deviceGroup?: string | null): string {
  const known = ["mobile", "desktop", "web"];
  const group = String(deviceGroup ?? "").toLowerCase();
  return `pages.settings.devices.group.${known.includes(group) ? group : "unknown"}`;
}
