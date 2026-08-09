import { hostname } from "@tauri-apps/plugin-os";
import { resolveDeviceType } from "@/utils/deviceType";

/**
 * 登录设备画像 —— 服务端「换设备登录验证」的数据源(单一出口)。
 *
 * ## 指纹口径
 *
 * 稳定的**安装级**标识:首启生成 UUID 持久化到 localStorage,同一安装(同一台机器同一份数据目录)
 * 恒定不变,重装/清数据后变化——语义正是「这算不算一台新设备」。不采集硬件序列号:
 * Tauri 无跨平台稳定接口,且硬件指纹有隐私争议;安装级 UUID 已满足风控语义
 * (攻击者在新环境登录 = 新指纹 = 触发二次验证)。
 *
 * 与 push/WS 的 deviceId 不合流:那些是会话/推送路由标识,生命周期与语义都不同。
 */

const FINGERPRINT_KEY = "device_fingerprint";

/** 取安装级设备指纹(懒生成,持久化;设备级而非用户级——多账号共用同一台机器是同一设备)。 */
export function getDeviceFingerprint(): string {
  let fp = localStorage.getItem(FINGERPRINT_KEY);
  if (!fp) {
    fp = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/-/g, "");
    localStorage.setItem(FINGERPRINT_KEY, fp);
  }
  return fp;
}

/** 展示用设备名:主机名优先(如 “Dennis 的 MacBook Pro”),拿不到退化为平台名。 */
export async function getDeviceName(): Promise<string> {
  try {
    const name = await hostname();
    if (name) return name;
  } catch {
    // 非 Tauri 环境(浏览器 dev)拿不到主机名
  }
  return resolveDeviceType();
}

/** 登录请求的设备画像字段(与后端 LoginDto 对齐)。 */
export async function buildLoginDeviceProfile(): Promise<{
  deviceFingerprint: string;
  deviceName: string;
  deviceType: string;
}> {
  return {
    deviceFingerprint: getDeviceFingerprint(),
    deviceName: await getDeviceName(),
    deviceType: resolveDeviceType()
  };
}
