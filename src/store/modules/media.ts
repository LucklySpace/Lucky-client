import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { StoresEnum } from "@/constants";
import { mediaCache } from "@/utils/mediaCache";

/**
 * 媒体缓存 Store —— 已统一到 {@link mediaCache} 引擎，这里只是面向消息列表的薄封装：
 * - mediaMap: messageId -> 本地 asset 地址（或原始 URL 回退），供列表按 id 读取
 * - 真正的下载/落盘/索引/LRU 都在引擎里（分用户隔离，视频归入 video 类目）
 *
 * 注意：分用户隔离以「登录用户」为准，引擎在登录时已按登录用户 init。
 */
export const useMediaCacheStore = defineStore(
  StoresEnum.MEDIA_CACHE,
  () => {
    const mediaMap = ref<Record<string, string>>({});
    // 当前会话对端 id：仅用于 UI guard（video.vue 在会话就绪后才触发缓存）
    const targetId = ref<string | null>(null);

    const getMedia = computed(() => (key: string) => mediaMap.value[key] ?? "");
    const getId = computed(() => () => targetId.value);

    /** 记录当前会话对端 id 并确保引擎已就绪（引擎以登录用户隔离，与对端 id 无关）。 */
    const initStorage = async (id: string) => {
      targetId.value = id;
      await mediaCache.init();
    };

    /** 按消息 id 加载并缓存媒体，结果写入 mediaMap。 */
    const loadMedia = async (key: string, url: string) => {
      if (mediaMap.value[key] || !url) return;
      mediaMap.value[key] = url; // 先占位为远端地址，避免 UI 闪烁
      mediaMap.value[key] = (await mediaCache.resolveSrc(url, "video")) || url;
    };

    return {
      mediaMap,
      targetId,
      getMedia,
      getId,
      initStorage,
      loadMedia
    };
  },
  {
    persist: [
      {
        key: `${StoresEnum.MEDIA_CACHE}_session`,
        paths: ["mediaMap"],
        storage: sessionStorage
      }
    ]
  }
);
