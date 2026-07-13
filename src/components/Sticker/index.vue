<template>
  <div class="sticker-picker-modern no-select">
    <!-- 顶部进度条 (可选) -->
    <div v-if="loading" class="loading-overlay">
      <div class="spinner"></div>
    </div>

    <div class="sticker-content">
      <!-- Unicode 表情面板 -->
      <div ref="emojiPanelRef" v-show="activeTab === 'default'" class="panel-scroll-view">
        <section v-if="historyEmojiList.length" class="sticker-section">
          <div class="section-title">最近使用</div>
          <div class="sticker-grid unicode-grid recent-grid" :style="{ 'grid-template-columns': `repeat(${columns}, 36px)` }">
            <button
              v-for="(sticker, idx) in historyEmojiList"
              :key="`recent-${idx}`"
              class="sticker-cell unicode-cell"
              @click="onSelectSticker(sticker)">
              <img :src="emojiImageUrl(sticker)" :alt="sticker" class="emoji-img" loading="lazy" draggable="false" @error="onEmojiImgError" />
              <span class="emoji-native">{{ sticker }}</span>
            </button>
          </div>
        </section>

        <section class="sticker-section">
          <div class="section-title">所有表情</div>
          <div class="sticker-grid-container">
            <RecycleScroller
              v-if="emojiRows.length"
              class="scroller"
              :items="emojiRows"
              :itemSize="52"
              keyField="id"
              :buffer="100">
              <template #default="{ item }">
                <div class="sticker-row" :style="{ 'grid-template-columns': `repeat(${columns}, 36px)` }">
                  <button
                    v-for="sticker in item.emojis"
                    :key="sticker"
                    class="sticker-cell unicode-cell"
                    @click="onSelectSticker(sticker)">
                    <img :src="emojiImageUrl(sticker)" :alt="sticker" class="emoji-img" loading="lazy" draggable="false" @error="onEmojiImgError" />
                    <span class="emoji-native">{{ sticker }}</span>
                  </button>
                  <!-- 填充空白单元格 -->
                  <div v-for="n in (columns - item.emojis.length)" :key="`empty-${n}`" class="empty-cell"></div>
                </div>
              </template>
            </RecycleScroller>
          </div>
        </section>
      </div>

      <!-- 收藏 / 自定义表情 面板 -->
      <div v-show="activeTab === 'favorites'" class="panel-scroll-view">
        <div v-if="favoritesLoading" class="empty-placeholder"><div class="spinner"></div></div>
        <div v-else class="sticker-grid media-grid">
          <!-- 添加入口 -->
          <div
            class="sticker-cell add-cell"
            :class="{ disabled: favoriteUploading }"
            title="添加自定义表情"
            @click="triggerFavoriteUpload">
            <el-icon class="add-icon" :class="{ spinning: favoriteUploading }">
              <Loading v-if="favoriteUploading" />
              <Plus v-else />
            </el-icon>
          </div>
          <div
            v-for="item in favorites"
            :key="item.id"
            class="sticker-cell"
            :title="item.name"
            @click="onSelectFavorite(item)"
            @contextmenu.prevent.stop="openFavoriteMenu($event, item)">
            <el-image :src="thumbSrc(item.url)" fit="contain" lazy class="sticker-img">
              <template #placeholder><div class="image-slot"><el-icon><Picture /></el-icon></div></template>
            </el-image>
          </div>
        </div>
        <input ref="favoriteFileInput" type="file" accept="image/*" hidden @change="onFavoriteFileChange" />
      </div>

      <!-- 表情包面板 -->
      <div v-show="isPackTab" class="panel-scroll-view">
        <div v-if="packLoading" class="empty-placeholder"><div class="spinner"></div></div>
        <div v-else-if="currentPackEmojis.length === 0" class="empty-placeholder">
          <el-empty :imageSize="60" description="暂无表情数据" />
        </div>

        <div v-else class="sticker-grid media-grid">
          <div
v-for="item in currentPackEmojis" :key="item.stickerId" class="sticker-cell named" :title="item.name"
            @click="onSelectSticker(item)">
            <el-image :src="thumbSrc(item.url)" fit="contain" lazy class="sticker-img">
              <template #placeholder>
                <div class="image-slot">
                  <el-icon>
                    <Picture />
                  </el-icon>
                </div>
              </template>
            </el-image>
            <span class="sticker-name">{{ item.name }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- 底部 Tab 导航 -->
    <nav class="sticker-navbar">
      <button v-show="canScrollLeft" class="nav-arrow" title="上一页" @click="scrollTabs(-1)">
        <el-icon><ArrowLeft /></el-icon>
      </button>
      <div ref="tabsWrapper" class="tabs-wrapper" @scroll="updateArrows">
        <div
          class="nav-tab-item"
          :class="{ active: activeTab === 'default' }"
          title="emoji"
          @click="switchTab('default')">
          <img :src="emojiImageUrl(defaultEmojiIcon)" class="nav-emoji-img" :alt="defaultEmojiIcon" @error="onEmojiImgError" />
          <span class="emoji-native default-icon">{{ defaultEmojiIcon }}</span>
        </div>

        <div
          class="nav-tab-item"
          :class="{ active: activeTab === 'favorites' }"
          title="自定义表情"
          @click="switchTab('favorites')">
          <el-icon class="nav-icon">
            <svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true">
              <path
                d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 1 0-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 0 0 0-7.78Z"
                fill="none"
                stroke="currentColor"
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
              />
            </svg>
          </el-icon>
        </div>

        <div
v-for="pack in emojiPacks" :key="pack.packId" class="nav-tab-item"
          :class="{ active: activeTab === pack.packId }" :title="pack.name" @click="switchTab(pack.packId)">
          <el-image :src="pack.url || pack.cover" fit="cover" class="pack-cover" />
        </div>
      </div>
      <button v-show="canScrollRight" class="nav-arrow" title="下一页" @click="scrollTabs(1)">
        <el-icon><ArrowRight /></el-icon>
      </button>
    </nav>

    <!-- 收藏右键菜单 -->
    <div
      v-if="favoriteMenu.visible"
      class="favorite-context-menu"
      :style="{ left: favoriteMenu.x + 'px', top: favoriteMenu.y + 'px' }"
      @click.stop>
      <div class="menu-item danger" @click="deleteFavorite">删除</div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import api from "@/api/index";
import useCrypto from "@/hooks/useCrypto";
import { useLogger } from "@/hooks/useLogger";
import { emojiImageUrl } from "@/utils/twemoji";
import { mediaCache } from "@/utils/mediaCache";
import { primeStickers } from "@/utils/stickerRegistry";
import emojiJson from "@/assets/json/emoji.json";
import type { Sticker as StickerModel } from "@/models";
import { useUserStore } from "@/store/modules/user";
import { ArrowLeft, ArrowRight, Loading, Picture, Plus } from "@element-plus/icons-vue";
import { ElMessage } from "element-plus";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';

// --- 类型定义 ---
type StickerStr = string;

interface StickerPack {
  packId: string;
  name: string;
  url?: string;
  cover?: string;
  stickerList?: StickerModel[];
  stickers?: StickerModel[];
}

interface StickerRow {
  id: string;
  emojis: StickerStr[];
}

// --- Props & Emits ---
const props = defineProps<{
  historyStickerList: StickerStr[];
}>();

const emit = defineEmits<{
  (e: "handleChooseSticker", sticker: StickerStr | StickerModel): void;
}>();

// --- 状态管理 ---
const userStore = useUserStore();
const logger = useLogger();
const activeTab = ref<string>('default');
const emojiPacks = ref<StickerPack[]>([]);
const loading = ref(false);
const columns = ref<number>(8); // 每行显示的表情数量
const emojiPanelRef = ref<HTMLElement | null>(null);

// 收藏 / 自定义表情
interface FavoriteSticker { id: string; name?: string; url: string; sort?: number }
const favorites = ref<FavoriteSticker[]>([]);
const favoritesLoading = ref(false);
const favoriteUploading = ref(false);
let favoritesLoaded = false;
const favoriteFileInput = ref<HTMLInputElement | null>(null);
const favoriteMenu = reactive({ visible: false, x: 0, y: 0, target: null as FavoriteSticker | null });

// 缩略图缓存：原始 url -> 本地 asset 地址（走统一媒体缓存引擎，category sticker）
const thumbCache = ref<Record<string, string>>({});
const thumbSrc = (url?: string) => (url && thumbCache.value[url]) || url || "";
/** 批量把一组缩略图解析进引擎缓存，完成后回填 thumbCache 供模板切换到本地地址。 */
const resolveThumbs = (urls: (string | undefined)[]) => {
  for (const url of urls) {
    if (!url || thumbCache.value[url]) continue;
    mediaCache
      .resolveSrc(url, "sticker")
      .then((local) => {
        if (local && local !== url) thumbCache.value = { ...thumbCache.value, [url]: local };
      })
      .catch(() => void 0);
  }
};

// 表情包内容按需懒加载缓存（GetCollectedPacks 只返回封面，不含 sticker 列表）
const packStickers = ref<Record<string, StickerModel[]>>({});
const packLoading = ref(false);

// 底部导航翻页箭头
const tabsWrapper = ref<HTMLElement | null>(null);
const canScrollLeft = ref(false);
const canScrollRight = ref(false);

const { md5 } = useCrypto();

// 性能优化：预处理并冻结数据
const emojiData = Object.freeze(
  Array.isArray(emojiJson.data) ? emojiJson.data.filter(Boolean) : String(emojiJson.data || "").split(",").filter(Boolean)
);
const defaultEmojiIcon = emojiData[0] || "😀";

const normalizeEmojiHistory = (list: StickerStr[] = []) => {
  const seen = new Set<string>();
  return list
    .filter(item => typeof item === "string" && item.trim())
    .filter(item => {
      if (seen.has(item)) return false;
      seen.add(item);
      return true;
    })
    .slice(0, 12);
};

const historyEmojiList = ref<StickerStr[]>(normalizeEmojiHistory(props.historyStickerList));

// --- 计算属性 ---
// 将一维表情数组转换为二维行数组
const emojiRows = computed<StickerRow[]>(() => {
  const rows: StickerRow[] = [];
  for (let i = 0; i < emojiData.length; i += columns.value) {
    rows.push({
      id: `row-${i / columns.value}`,
      emojis: emojiData.slice(i, i + columns.value)
    });
  }
  return rows;
});

/** 当前是否为某个表情包 tab（非 emoji/收藏）。 */
const isPackTab = computed(() =>
  !['default', 'favorites'].includes(activeTab.value)
);

const currentPackEmojis = computed<StickerModel[]>(() => {
  if (!isPackTab.value) return [];
  return packStickers.value[activeTab.value] || [];
});

// --- 方法 ---
const switchTab = (tab: string) => {
  activeTab.value = tab;
  if (tab === 'favorites') {
    if (!favoritesLoaded) loadFavorites();
  } else if (tab !== 'default') {
    loadPackStickers(tab);
  }
};

/** 切到某个表情包时按需拉取其表情（结果缓存，避免重复请求）。 */
const loadPackStickers = async (packId: string) => {
  if (packStickers.value[packId]) return;
  packLoading.value = true;
  try {
    const list = await api.GetEmojiPackItems(packId);
    const items = Array.isArray(list) ? (list as StickerModel[]) : [];
    packStickers.value = { ...packStickers.value, [packId]: items };
    resolveThumbs(items.map(i => i.url));
    primeStickers(items); // 预热注册表：这些表情作为消息渲染时 0 请求
  } catch (error) {
    logger.error("sticker", "加载表情包内容失败", error);
  } finally {
    packLoading.value = false;
  }
};

const loadFavorites = async () => {
  const userId = userStore.userId;
  if (!userId) return;
  favoritesLoading.value = true;
  try {
    const list = await api.GetFavoriteStickers(userId);
    favorites.value = Array.isArray(list) ? (list as FavoriteSticker[]) : [];
    favoritesLoaded = true;
    resolveThumbs(favorites.value.map(f => f.url));
    // 预热注册表：收藏 id→url 灌入，救回「只带 id」的老收藏消息（收藏 id 不在表情表，无法经后端解析）
    primeStickers(favorites.value.map(f => ({ stickerId: f.id, url: f.url, name: f.name })));
  } catch (error) {
    logger.error("sticker", "加载自定义表情失败", error);
  } finally {
    favoritesLoading.value = false;
  }
};

/** 选中收藏项：以 sticker 模型形态回抛（复用图片发送链路）。 */
const onSelectFavorite = (item: FavoriteSticker) => {
  emit("handleChooseSticker", { stickerId: item.id, name: item.name, url: item.url } as StickerModel);
};

/** 点「+」触发文件选择。 */
const triggerFavoriteUpload = () => {
  if (favoriteUploading.value) return;
  favoriteFileInput.value?.click();
};

/** 选中图片 → 先经 im-oss 上传拿 url，再登记收藏，成功后前插到列表。 */
const onFavoriteFileChange = async (e: Event) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ""; // 复位，允许再次选同一张
  if (!file) return;
  const userId = userStore.userId;
  if (!userId) {
    ElMessage.warning("请先登录");
    return;
  }
  if (!file.type.startsWith("image/")) {
    ElMessage.warning("仅支持图片");
    return;
  }
  favoriteUploading.value = true;
  try {
    const md5Str = String(await md5(file));
    const formData = new FormData();
    formData.append("file", file);
    const up: any = await api.UploadImage(md5Str, formData);
    const url = up?.path || up?.url || up?.downloadUrl;
    if (!url) throw new Error("上传未返回文件地址");

    const created: any = await api.AddFavoriteSticker({
      userId,
      url,
      name: file.name,
      contentType: file.type,
      fileSize: up?.size ?? up?.fileSize ?? file.size,
    });

    const addedUrl = created?.url ?? url;
    favorites.value = [
      {
        id: created?.id ?? url,
        name: created?.name ?? file.name,
        url: addedUrl,
        sort: created?.sort,
      },
      ...favorites.value,
    ];
    resolveThumbs([addedUrl]);
    favoritesLoaded = true;
    ElMessage.success("已添加到自定义表情");
  } catch (error) {
    logger.error("sticker", "添加自定义表情失败", error);
    ElMessage.error("添加失败");
  } finally {
    favoriteUploading.value = false;
  }
};

/** 右键收藏项 → 打开删除菜单。 */
const openFavoriteMenu = (e: MouseEvent, item: FavoriteSticker) => {
  favoriteMenu.target = item;
  favoriteMenu.x = e.clientX;
  favoriteMenu.y = e.clientY;
  favoriteMenu.visible = true;
};

const closeFavoriteMenu = () => {
  favoriteMenu.visible = false;
  favoriteMenu.target = null;
};

/** 删除当前右键选中的收藏项。 */
const deleteFavorite = async () => {
  const item = favoriteMenu.target;
  closeFavoriteMenu();
  if (!item) return;
  const userId = userStore.userId;
  if (!userId) return;
  try {
    await api.RemoveFavoriteSticker(item.id, userId);
    favorites.value = favorites.value.filter(f => f.id !== item.id);
    ElMessage.success("已删除");
  } catch (error) {
    logger.error("sticker", "删除自定义表情失败", error);
    ElMessage.error("删除失败");
  }
};

const onSelectSticker = (sticker: StickerStr | StickerModel) => {
  if (typeof sticker === "string") {
    historyEmojiList.value = normalizeEmojiHistory([sticker, ...historyEmojiList.value]);
  }
  emit("handleChooseSticker", sticker);
};

/** Twemoji 图加载失败（离线/无该字形）时，回退到系统原生字符渲染。 */
const onEmojiImgError = (e: Event) => {
  const img = e.target as HTMLImageElement;
  img.style.display = "none";
  const native = img.parentElement?.querySelector<HTMLElement>(".emoji-native");
  if (native) native.style.display = "inline";
};

/** 加载「我收藏的表情包」作为底部包 tab（含封面，不含内容——内容切 tab 时懒加载）。 */
const loadStickerPacks = async () => {
  const userId = userStore.userId;
  if (!userId) {
    emojiPacks.value = [];
    return;
  }

  loading.value = true;
  try {
    const list = await api.GetCollectedPacks(userId);
    emojiPacks.value = Array.isArray(list) ? (list as StickerPack[]) : [];
  } catch (error) {
    logger.error("sticker", "加载收藏表情包失败", error);
  } finally {
    loading.value = false;
    await nextTick();
    updateArrows();
  }
};

// --- 底部导航翻页 ---
const updateArrows = () => {
  const el = tabsWrapper.value;
  if (!el) {
    canScrollLeft.value = false;
    canScrollRight.value = false;
    return;
  }
  canScrollLeft.value = el.scrollLeft > 1;
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
};

const scrollTabs = (dir: number) => {
  const el = tabsWrapper.value;
  if (!el) return;
  el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: "smooth" });
};

// --- 监听 ---
watch(() => props.historyStickerList, (val) => {
  historyEmojiList.value = normalizeEmojiHistory(val || []);
}, { deep: true });

watch(() => userStore.userId, loadStickerPacks, { immediate: true });

// 监听窗口大小变化，动态调整列数
const updateColumns = () => {
  const width = emojiPanelRef.value?.clientWidth || 0;
  const cellWidth = 36;
  const columnGap = 14;
  const safeWidth = Math.max(0, width - 18);
  const nextColumns = Math.floor((safeWidth + columnGap) / (cellWidth + columnGap));
  columns.value = Math.max(5, Math.min(10, nextColumns || 8));
};

const onResize = () => {
  updateColumns();
  updateArrows();
};

onMounted(() => {
  updateColumns();
  nextTick(updateArrows);
  window.addEventListener('resize', onResize);
  window.addEventListener('click', closeFavoriteMenu);
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize);
  window.removeEventListener('click', closeFavoriteMenu);
});
</script>

<style lang="scss" scoped>
.sticker-picker-modern {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 360px;
  background: #fff;
  border: none;
  border-radius: 10px;
  overflow: hidden;
  position: relative;
  font-family: var(--el-font-family);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.12);
}

/* 加载状态 */
.loading-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: rgba(64, 158, 255, 0.1);
  z-index: 10;

  &::after {
    content: "";
    display: block;
    height: 100%;
    width: 30%;
    background: #409eff;
    animation: loading-slide 1.5s infinite ease-in-out;
  }
}

@keyframes loading-slide {
  from {
    left: -30%;
  }

  to {
    left: 100%;
  }
}

/* 内容区域 */
.sticker-content {
  flex: 1;
  overflow: hidden;
  position: relative;
}

.panel-scroll-view {
  height: 100%;
  overflow-y: auto;
  padding: 20px 22px 16px;

  &::-webkit-scrollbar {
    width: 6px;
  }

  &::-webkit-scrollbar-thumb {
    background: #d9dde5;
    border-radius: 999px;
    border: 2px solid #fff;
  }
}

.sticker-section {
  margin-bottom: 22px;

  .section-title {
    margin: 0;
    font-size: 12px;
    color: #5f6673;
    // font-weight: 600;
    line-height: 22px;
    padding: 0 0 14px;
  }
}

/* 最近使用的表情网格 */
.sticker-grid {
  display: grid;
  gap: 4px;
}

/* 所有表情的虚拟滚动容器 */
.sticker-grid-container {
  height: calc(100% - 44px);
  /* 减去标题高度 */
  overflow: hidden;
}

.scroller {
  height: 100%;
}

/* 每一行的网格布局 */
.sticker-row {
  display: grid;
  gap: 10px 14px;
  padding: 0 12px 0 2px;
  margin-bottom: 8px;
}

.sticker-grid {
  grid-template-columns: repeat(auto-fill, minmax(64px, 1fr));
  gap: 12px;
  padding: 8px 4px;
}

.sticker-grid.media-grid {
  grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
  align-items: start;
  gap: 16px 14px;
  padding: 8px 4px 28px;
}

.sticker-grid.unicode-grid {
  grid-template-columns: repeat(auto-fill, 36px);
  gap: 16px 20px;
  justify-content: start;
  padding: 2px 2px 16px;
}

.sticker-grid.recent-grid {
  gap: 10px 14px;
  padding: 2px 12px 16px 2px;
}

/* 单个单元格样式 */
.sticker-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  cursor: pointer;
  border-radius: 8px;
  transition: background-color 0.14s ease, transform 0.14s ease;
  padding: 0;

  &:hover {
    background-color: #f5f6f8;
    transform: translateY(-1px);
  }

  &:active {
    background-color: #eef0f4;
    transform: translateY(0);
  }
}

.unicode-cell {
  aspect-ratio: 1;
  height: 36px;
  font-size: 26px;
}

/* Twemoji 图片：跨平台像素一致 */
.emoji-img {
  width: 30px;
  height: 30px;
  object-fit: contain;
  user-select: none;
  pointer-events: none; /* 点击落到父 button 上 */
}

/* 图片失败时的原生回退：给一套彩色 emoji 字体栈，尽量减小平台差异（Linux 优先 Noto Color Emoji） */
.emoji-native {
  display: none;
  line-height: 1;
  font-family: "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Twemoji Mozilla", "EmojiOne Color", sans-serif;
}

.sticker-cell {
  aspect-ratio: 1;
  padding: 4px;

  &:hover {
    background-color: #f2f3f5;
  }

  .sticker-img {
    width: 100%;
    height: 100%;

    .image-slot {
      display: flex;
      justify-content: center;
      align-items: center;
      width: 100%;
      height: 100%;
      background: #f5f7fa;
      color: #909399;
      font-size: 20px;
    }
  }
}

.empty-cell {
  height: 36px;
  aspect-ratio: 1;
  visibility: hidden;
}

.empty-placeholder {
  padding-top: 40px;
}

/* 底部导航栏 */
.sticker-navbar {
  height: 52px;
  background: rgba(255, 255, 255, 0.98);
  border-top: 1px solid #edf0f3;
  display: flex;
  align-items: center;
  padding: 0 14px;
  flex-shrink: 0;

  .tabs-wrapper {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 40px;
    padding: 0;
    border-radius: 0;
    background: transparent;
    overflow-x: auto;
    scrollbar-width: none;
    /* Firefox */

    &::-webkit-scrollbar {
      display: none;
    }
  }

}

.nav-tab-item {
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 0.14s ease, box-shadow 0.14s ease, color 0.14s ease;
  flex-shrink: 0;
  color: #1f2937;

  &:hover {
    background-color: #f6f7f9;
  }

  &.active {
    background-color: #f0f1f3;
    box-shadow: 0 1px 5px rgba(15, 23, 42, 0.08);
  }

  .default-icon {
    font-size: 22px;
    line-height: 1;
  }

  .pack-cover {
    width: 26px;
    height: 26px;
    border-radius: 4px;
  }

  .nav-icon {
    font-size: 24px;
    color: currentColor;
  }

  &.active .nav-icon {
    color: #111827;
  }

  .nav-emoji-img {
    width: 24px;
    height: 24px;
    object-fit: contain;
  }
}

/* 带名称的表情格（表情包/搜索结果，仿微信名称在下） */
.sticker-cell.named {
  aspect-ratio: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  min-height: 92px;

  .sticker-img {
    width: 68px;
    height: 68px;
    flex: 0 0 68px;
    aspect-ratio: auto;
  }
}

.sticker-name {
  max-width: 100%;
  font-size: 11px;
  line-height: 1.2;
  color: #8a8f99;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 加载指示 */
.empty-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
}

.spinner {
  width: 24px;
  height: 24px;
  border: 2px solid #e5e7eb;
  border-top-color: #409eff;
  border-radius: 50%;
  animation: spinner-rotate 0.7s linear infinite;
}

@keyframes spinner-rotate {
  to { transform: rotate(360deg); }
}

/* 收藏「+」添加格 */
.sticker-cell.add-cell {
  border: 1px dashed #d4d7de;
  color: #9aa0aa;

  &:hover {
    border-color: #c0c4cc;
    background-color: #f7f8fa;
    color: #6b7280;
  }

  &.disabled {
    cursor: default;
    opacity: 0.7;
  }

  .add-icon {
    font-size: 22px;

    &.spinning {
      animation: spinner-rotate 0.8s linear infinite;
    }
  }
}

/* 底部导航翻页箭头 */
.nav-arrow {
  flex-shrink: 0;
  width: 26px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: #6b7280;
  cursor: pointer;
  border-radius: 8px;
  font-size: 16px;
  transition: background-color 0.14s ease, color 0.14s ease;

  &:hover {
    background-color: #f6f7f9;
    color: #111827;
  }
}

/* 收藏右键删除菜单 */
.favorite-context-menu {
  position: fixed;
  z-index: 3000;
  min-width: 96px;
  padding: 4px;
  background: #fff;
  border-radius: 8px;
  box-shadow: 0 6px 24px rgba(15, 23, 42, 0.18);

  .menu-item {
    padding: 7px 12px;
    font-size: 13px;
    color: #1f2937;
    border-radius: 6px;
    cursor: pointer;

    &:hover {
      background-color: #f5f6f8;
    }

    &.danger {
      color: #ef4444;

      &:hover {
        background-color: #fef2f2;
      }
    }
  }
}
</style>
