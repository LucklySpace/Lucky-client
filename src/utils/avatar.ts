import type { FileVo } from "@/types/oss";

const EPHEMERAL_AVATAR_SCHEMES = ["blob:", "data:"];

export function isEphemeralAvatarUrl(value?: string | null): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return EPHEMERAL_AVATAR_SCHEMES.some(scheme => normalized.startsWith(scheme));
}

export function getPersistableAvatarUrl(value?: string | null): string | undefined {
  if (!value) return undefined;
  const normalized = value.trim();
  if (!normalized || isEphemeralAvatarUrl(normalized)) return undefined;
  return normalized;
}

export function getAvatarUploadPath(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const fileVo = value as Partial<FileVo> & { path?: unknown; thumbnailPath?: unknown };
  for (const candidate of [fileVo.path, fileVo.url, fileVo.thumbnailPath]) {
    if (typeof candidate !== "string") continue;
    const persistable = getPersistableAvatarUrl(candidate);
    if (persistable) return persistable;
  }
  return undefined;
}
