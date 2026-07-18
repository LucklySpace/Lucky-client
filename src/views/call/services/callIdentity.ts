import { parseJwtSub } from "@/utils/jwt";

export interface CallIdentitySnapshot {
  userId: string;
  name: string;
  avatar?: string;
}

interface ResolveCallIdentityOptions {
  live?: Partial<CallIdentitySnapshot> | null;
  existing?: Partial<CallIdentitySnapshot> | null;
  persistedUserId?: string | null;
  accessToken?: string | null;
}

const clean = (value: unknown): string => String(value ?? "").trim();

/**
 * 解析通话窗口使用的本人身份。
 *
 * Tauri 的来电提示窗、单聊通话窗都是独立 WebView，不能假设它们已经水合 userStore。
 * 身份按可信度选择：当前窗口 userStore -> access token -> 登录持久化 -> 已有通话快照。
 * 已有快照放最后，避免切号后意外复用旧账号；名称与头像只在属于同一 userId 时继承。
 */
export function resolveCallIdentity(options: ResolveCallIdentityOptions): CallIdentitySnapshot {
  const liveUserId = clean(options.live?.userId);
  const tokenUserId = clean(parseJwtSub(options.accessToken ?? undefined));
  const persistedUserId = clean(options.persistedUserId);
  const existingUserId = clean(options.existing?.userId);
  const userId = liveUserId || tokenUserId || persistedUserId || existingUserId;

  const canReuseExisting = !!userId && existingUserId === userId;
  const liveName = clean(options.live?.name);
  const existingName = canReuseExisting ? clean(options.existing?.name) : "";
  const liveAvatar = clean(options.live?.avatar);
  const existingAvatar = canReuseExisting ? clean(options.existing?.avatar) : "";

  return {
    userId,
    name: liveName || existingName,
    avatar: liveAvatar || existingAvatar || undefined
  };
}
