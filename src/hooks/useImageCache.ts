/**
 * 头像缓存 Hook —— 统一到 {@link mediaCache} 引擎的组合式封装。
 *
 * 历史上曾有三套缓存并存，现已收编为单一底座（分用户隔离、SQLite 索引、LRU 配额、原子写）。
 * 这里只暴露头像场景需要的 API；图片/表情/音视频等由各自组件直接调用引擎。
 */

import { mediaCache, type MediaCategory } from "@/utils/mediaCache";
import { ref, watch, type Ref } from "vue";

/**
 * 把一个（可能变化的）远程 URL 解析为可直接用于 <img> 的地址：
 * 先即时回显远端地址（首帧不空白），命中/下载完成后再切换到本地 asset 地址。
 */
function useCachedSrc(getUrl: () => string | undefined, category: MediaCategory): Ref<string> {
  const src = ref("");
  let token = 0;
  watch(
    getUrl,
    (raw) => {
      const url = (raw || "").trim();
      const cur = ++token;
      if (!url) {
        src.value = "";
        return;
      }
      src.value = url; // 先用远端地址即时显示
      mediaCache
        .resolveSrc(url, category)
        .then((resolved) => {
          if (cur === token && resolved) src.value = resolved;
        })
        .catch(() => void 0);
    },
    { immediate: true }
  );
  return src;
}

/** 头像缓存：返回随缓存就绪自动切换到本地地址的 src。 */
export function useAvatar(avatar: Ref<string | undefined> | (() => string | undefined)) {
  const getUrl = typeof avatar === "function" ? avatar : () => avatar.value;
  const avatarSrc = useCachedSrc(getUrl, "avatar");
  const onAvatarLoad = () => void 0; // 兼容旧签名（缓存已在 resolveSrc 内完成）
  return { avatarSrc, onAvatarLoad };
}

/** 按登录用户初始化媒体缓存引擎（登录/切号时调用）。 */
export const initAllCache = (userId?: string) => mediaCache.init(userId);
