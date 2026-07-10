<template>
  <div class="sticker-picker-modern no-select">
    <!-- 顶部进度条 (可选) -->
    <div v-if="loading" class="loading-overlay">
      <div class="spinner"></div>
    </div>

    <div class="sticker-content">
      <!-- Unicode 表情面板 -->
      <div v-show="activeTab === 'default'" class="panel-scroll-view">
        <section v-if="historyEmojiList.length" class="sticker-section">
          <h3 class="section-title">最近使用</h3>
          <div class="sticker-grid unicode-grid">
            <button
v-for="(sticker, idx) in historyEmojiList" :key="`recent-${idx}`" class="sticker-cell unicode-cell"
              @click="onSelectSticker(sticker)">
              {{ sticker }}
            </button>
          </div>
        </section>

        <section class="sticker-section">
          <h3 class="section-title">所有表情</h3>
          <div class="sticker-grid-container">
            <RecycleScroller
v-if="emojiRows.length" class="scroller" :items="emojiRows" :itemSize="48" keyField="id"
              :buffer="100">
              <template #default="{ item }">
                <div class="sticker-row" :style="{ 'grid-template-columns': `repeat(${columns}, 1fr)` }">
                  <button
v-for="sticker in item.emojis" :key="sticker" class="sticker-cell unicode-cell"
                    @click="onSelectSticker(sticker)">
                    {{ sticker }}
                  </button>
                  <!-- 填充空白单元格 -->
                  <div v-for="n in (columns - item.emojis.length)" :key="`empty-${n}`" class="empty-cell"></div>
                </div>
              </template>
            </RecycleScroller>
          </div>
        </section>
      </div>

      <!-- 表情包面板 -->
      <div v-show="activeTab !== 'default'" class="panel-scroll-view">
        <div v-if="currentPackEmojis.length === 0 && !loading" class="empty-placeholder">
          <el-empty :imageSize="60" description="暂无表情数据" />
        </div>

        <div class="sticker-grid">
          <div
v-for="item in currentPackEmojis" :key="item.stickerId" class="sticker-cell" :title="item.name"
            @click="onSelectSticker(item)">
            <el-image :src="item.url" fit="contain" lazy class="sticker-img">
              <template #placeholder>
                <div class="image-slot">
                  <el-icon>
                    <Picture />
                  </el-icon>
                </div>
              </template>
            </el-image>
          </div>
        </div>
      </div>
    </div>

    <!-- 底部 Tab 导航 -->
    <nav class="sticker-navbar">
      <div class="tabs-wrapper">
        <div
class="nav-tab-item" :class="{ active: activeTab === 'default' }" title="emoji"
          @click="switchTab('default')">
          <span class="default-icon">{{ defaultEmojiIcon }}</span>
        </div>

        <div
v-for="pack in emojiPacks" :key="pack.packId" class="nav-tab-item"
          :class="{ active: activeTab === pack.packId }" :title="pack.name" @click="switchTab(pack.packId)">
          <el-image :src="pack.url || pack.cover" fit="cover" class="pack-cover" />
        </div>
      </div>
    </nav>
  </div>
</template>

<script lang="ts" setup>
import api from "@/api/index";
import { useLogger } from "@/hooks/useLogger";
import emojiJson from "@/assets/json/emoji.json";
import type { Sticker as StickerModel } from "@/models";
import { useUserStore } from "@/store/modules/user";
import { Picture } from "@element-plus/icons-vue";
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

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

const currentPackEmojis = computed(() => {
  if (activeTab.value === 'default') return [];
  const pack = emojiPacks.value.find(p => p.packId === activeTab.value);
  return pack?.stickerList || pack?.stickers || [];
});

// --- 方法 ---
const switchTab = (tab: string) => {
  activeTab.value = tab;
};

const onSelectSticker = (sticker: StickerStr | StickerModel) => {
  if (typeof sticker === "string") {
    historyEmojiList.value = normalizeEmojiHistory([sticker, ...historyEmojiList.value]);
  }
  emit("handleChooseSticker", sticker);
};

const loadStickerPacks = async () => {
  const ids = userStore.emojiPackIds;
  if (!ids?.length) {
    emojiPacks.value = [];
    return;
  }

  loading.value = true;
  try {
    const promises = ids.map(id =>
      id ? api.GetEmojiPackInfo(id as string).catch(() => null) : null
    );

    const results = await Promise.all(promises);
    emojiPacks.value = results.filter((item): item is StickerPack => !!item);
  } catch (error) {
    logger.error("sticker", "加载表情包失败", error);
  } finally {
    loading.value = false;
  }
};

// --- 监听 ---
watch(() => props.historyStickerList, (val) => {
  historyEmojiList.value = normalizeEmojiHistory(val || []);
}, { deep: true });

watch(() => userStore.emojiPackIds, loadStickerPacks, { immediate: true, deep: true });

// 监听窗口大小变化，动态调整列数
const updateColumns = () => {
  const width = window.innerWidth;
  if (width < 400) {
    columns.value = 6;
  } else if (width < 500) {
    columns.value = 7;
  } else {
    columns.value = 8;
  }
};

onMounted(() => {
  updateColumns();
  window.addEventListener('resize', updateColumns);
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateColumns);
});
</script>

<style lang="scss" scoped>
.sticker-picker-modern {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 380px;
  background: #fff;
  border-radius: 8px;
  overflow: hidden;
  position: relative;
  font-family: var(--el-font-family);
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
  padding: 10px 14px 12px;

  &::-webkit-scrollbar {
    width: 4px;
  }

  &::-webkit-scrollbar-thumb {
    background: #e5e6eb;
    border-radius: 4px;
  }
}

.sticker-section {
  margin-bottom: 14px;

  .section-title {
    font-size: 12px;
    color: var(--ui-text-secondary, #7a828e);
    font-weight: normal;
    line-height: 18px;
    padding: 4px 2px 8px;
    position: sticky;
    top: 0;
    background: rgba(255, 255, 255, 0.96);
    backdrop-filter: blur(8px);
    z-index: 2;
  }
}

/* 最近使用的表情网格 */
.sticker-grid {
  display: grid;
  gap: 4px;
}

/* 所有表情的虚拟滚动容器 */
.sticker-grid-container {
  height: calc(100% - 40px);
  /* 减去标题高度 */
  overflow: hidden;
}

.scroller {
  height: 100%;
}

/* 每一行的网格布局 */
.sticker-row {
  display: grid;
  gap: 4px;
  padding: 0 4px;
  margin-bottom: 4px;
}

.sticker-grid {
  grid-template-columns: repeat(auto-fill, minmax(64px, 1fr));
  gap: 12px;
  padding: 8px 4px;
}

.sticker-grid.unicode-grid {
  grid-template-columns: repeat(8, 36px);
  gap: 12px 18px;
  justify-content: start;
  padding: 4px 2px 10px;
}

/* 单个单元格样式 */
.sticker-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  cursor: pointer;
  border-radius: 6px;
  transition: background-color 0.12s ease;
  padding: 0;

  &:hover {
    background-color: #f2f3f5;
  }

  &:active {
    background-color: #e8f2ff;
  }
}

.unicode-cell {
  aspect-ratio: 1;
  height: 36px;
  font-size: 24px;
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
  height: 48px;
  background: #fff;
  border-top: 1px solid var(--ui-border-light, #edf0f3);
  display: flex;
  align-items: center;
  padding: 0 10px;
  flex-shrink: 0;

  .tabs-wrapper {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 36px;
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
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  cursor: pointer;
  transition: background-color 0.12s ease, box-shadow 0.12s ease;
  flex-shrink: 0;

  &:hover {
    background-color: #f5f7fa;
  }

  &.active {
    background-color: #f5f7fa;
    box-shadow: 0 1px 4px rgba(15, 23, 42, 0.08);
  }

  .default-icon {
    font-size: 19px;
    line-height: 1;
  }

  .pack-cover {
    width: 22px;
    height: 22px;
    border-radius: 4px;
  }
}
</style>
