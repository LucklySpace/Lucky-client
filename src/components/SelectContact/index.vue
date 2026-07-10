<template>
  <div class="contact-selection">
    <div class="contact-pane">
      <div class="pane-left">
        <el-input
v-model="rawSearchText" :placeholder="$t('common.actions.search')" clearable
          class="contact-search">
          <template #prefix>
            <el-icon>
              <Search />
            </el-icon>
          </template>
        </el-input>

        <div ref="boxRef" :aria-label="$t('components.selectContact.list.title')" class="vl-box" tabindex="0">
          <div :style="{ height: totalHeight + 'px', position: 'relative' }">
            <div
v-for="(row, idx) in visibleRows" :key="row.friendId + '_' + idx" :style="{
              height: rowHeight + 'px',
              position: 'absolute',
              left: 0,
              right: 0,
              top: (startIndex + idx) * rowHeight + 'px',
            }"
              :class="{ 'vl-box-item': true, selected: !!selectedContacts[row.friendId], disabled: isDisabled(row) }"
              @click="e => onCheckboxToggle(row, e)">
              <div class="selection-item">
                <el-checkbox
class="selection-checkbox" :aria-label="$t('components.selectContact.actions.select')"
                  :modelValue="!!selectedContacts[row.friendId]" :disabled="isDisabled(row)"
                  @change="val => onCheckboxToggle(row, val)" @click.stop />
                <Avatar :avatar="row.avatar || ' '" :name="row.name" :width="42" :borderRadius="8" />
                <div class="selection-item-info">
                  <div class="selection-item-name">{{ row.name }}</div>
                  <div v-if="isDisabled(row)" class="selection-item-sub">{{ $t("business.group.roles.member") }}</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="pane-right">
        <div class="selected-header">
          <span>{{ $t("components.selectContact.selected.count", { count: selectItem.length }) }}</span>
          <el-button v-if="selectItem.length" type="danger" link @click="clearSelected">
            {{ $t("components.selectContact.selected.clear") }}
          </el-button>
        </div>

        <div ref="selectionRef" class="selection-item-container">
          <div v-if="selectItem.length" class="selected-grid">
            <div v-for="item in selectItem" :key="item.friendId" class="selected-card">
              <div class="selected-avatar">
                <Avatar :avatar="item.avatar || ' '" :name="item.name" :width="44" :borderRadius="8" />
                <button
type="button" class="cancel-el-btn" @click.stop="cancelSelection(item)"
                  @keydown.space.prevent="cancelSelection(item)" @keydown.enter.prevent="cancelSelection(item)">
                  <span aria-hidden="true">×</span>
                </button>
              </div>
              <div class="member-name">{{ item.name }}</div>
            </div>
          </div>
          <div v-else class="selected-empty"></div>
        </div>

        <div class="dialog-actions">
          <el-button type="primary" :disabled="!selectItem.length" @click="handleComplete">
            {{ $t("common.actions.complete") }}
          </el-button>
          <el-button @click="handleCancel">{{ $t("common.actions.cancel") }}</el-button>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import Avatar from "@/components/Avatar/index.vue";
import { MessageType } from "@/constants";
import { useChatStore } from "@/store/modules/chat";
import { useFriendsStore } from "@/store/modules/friends";
import { useGroupStore } from "@/store/modules/group";
import { Search } from "@element-plus/icons-vue";
import { useDebounceFn } from "@vueuse/core";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

const emit = defineEmits<{
  (e: "handleAddGroupMember", payload: string[]): void;
  (e: "handleClose"): void;
}>();

// store
const friendsStore = useFriendsStore();
const chatStore = useChatStore();
const groupStore = useGroupStore();

// 搜索（原始输入与防抖后的值）
const rawSearchText = ref<string>("");
const searchKey = ref<string>("");

// 使用防抖函数，避免频繁过滤
const setSearchKey = useDebounceFn((v: string) => {
  searchKey.value = v.trim().toLowerCase();
}, 200);

// watch 输入
watch(rawSearchText, v => setSearchKey(v));

// 选中状态映射：friendId -> boolean
const selectedContacts = ref<Record<string, boolean>>({});

// 已选项数组（用于展示）
const selectItem = ref<any[]>([]);

// 虚拟列表相关 refs
const boxRef = ref<HTMLElement | null>(null);
const selectionRef = ref<HTMLElement | null>(null);

const rowHeight = ref<number>(56); // 每行高度（与样式中一致）
const overscan = 3; // overscan 行数，提升滚动平滑度

// 计算得到的 friend 列表（从 store 中读取并按搜索过滤）
// 假设 friendsStore.friendList 是一个 map: { id: memberObj }
const friendList = computed<any[]>(() => {
  const arr = friendsStore.contacts || [];
  if (!searchKey.value) return arr;
  const q = searchKey.value;
  return arr.filter(m => (m.name || "").toLowerCase().includes(q) || (m.friendId || "").toString().includes(q));
});

// 虚拟列表：总高度
const totalHeight = computed(() => friendList.value.length * rowHeight.value);

// 当前滚动偏移（像素）
const scrollTop = ref(0);

// 容器高度（像素），默认 270（与样式中 .vl-box 一致），会在 mounted 读取实际高度
const containerHeight = ref<number>(270);

// 计算当前 startIndex 与可见数量
const startIndex = computed(() => {
  const idx = Math.floor(scrollTop.value / rowHeight.value);
  return Math.max(0, idx);
});
const visibleCount = computed(() => {
  return Math.min(friendList.value.length, Math.ceil(containerHeight.value / rowHeight.value) + overscan);
});

// 可见的数据切片（带 index，方便渲染）
const visibleRows = computed(() => {
  const s = startIndex.value;
  const end = Math.min(friendList.value.length, s + visibleCount.value);
  return friendList.value.slice(s, end);
});

// 是否为当前群聊上下文
const inGroupContext = computed(() => chatStore.currentChat?.chatType === MessageType.GROUP_MESSAGE.code);

// 当前项是否已在群中（应禁用选择）
const isDisabled = (item: any): boolean => {
  if (!item) return false;
  if (!inGroupContext.value) return false;
  const uid = String(item.friendId ?? "");
  if (!uid) return false;
  return groupStore.hasMember(uid);
};

// 滚动监听（使用 requestAnimationFrame 节流渲染）
let rafId: number | null = null;

function onScrollOnce() {
  if (!boxRef.value) return;
  const st = boxRef.value.scrollTop;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(() => {
    scrollTop.value = st;
    rafId = null;
  });
}

// 当用户点击复选框或 el-checkbox 变化时切换选中状态（统一入口）
function onCheckboxToggle(item: any, checked?: any) {
  if (isDisabled(item)) return;
  const id = item.friendId;
  // 如果 change 事件传入明确的布尔值则以该值为准；否则直接根据friendId对其选中状态取反
  const newVal = typeof checked === "boolean" ? checked : !selectedContacts.value[id];
  selectedContacts.value = { ...selectedContacts.value, [id]: newVal };
}

// 取消选择（从已选列表中移除）
function cancelSelection(item: any) {
  const id = item.friendId;
  if (selectedContacts.value[id]) {
    // 明确设为 false（使用 immutable 更新以触发 watch）
    selectedContacts.value = { ...selectedContacts.value, [id]: false };
  }
}

// 清空已选联系人列表
function clearSelected() {
  selectedContacts.value = {};
}

// watch selectedContacts，同步 selectItem 列表（去重）
watch(
  () => selectedContacts.value,
  map => {
    const ids = Object.keys(map).filter(k => map[k]);
    // 根据 ids 构建 selectItem
    const picked = ids
      .map(id => {
        // 从 friendList 中找到对应对象（如果不存在则跳过）
        return friendList.value.find(m => String(m.friendId) === String(id));
      })
      .filter(Boolean);
    selectItem.value = picked as any[];
  },
  { deep: true }
);

// 点击完成：emit friendId 数组并关闭
function handleComplete() {
  if (!selectItem.value.length) return;
  const arr = selectItem.value.map((i: any) => i.friendId);
  emit("handleAddGroupMember", arr);
  emit("handleClose");
}

// 取消
function handleCancel() {
  emit("handleClose");
}

// 初始化：挂载滚动监听、设置容器高度、恢复选中（如果有）
onMounted(async () => {
  // 读取实际容器高度（兼容样式）
  await nextTick();
  if (boxRef.value) {
    containerHeight.value = boxRef.value.clientHeight || containerHeight.value;
    boxRef.value.addEventListener("scroll", onScrollOnce, { passive: true });
  }
  if (friendsStore.contacts.length === 0) {
    await friendsStore.loadContacts();
  }
});

// 卸载：清理监听与 RAF
onBeforeUnmount(() => {
  if (boxRef.value) boxRef.value.removeEventListener("scroll", onScrollOnce);
  if (rafId) cancelAnimationFrame(rafId);
});
</script>

<style lang="scss" scoped>
/* 定义滚动条宽度 */
@mixin scroll-bar($width: 8px) {

  /* 隐藏滚动条按钮 */
  &::-webkit-scrollbar-button {
    display: none;
  }

  /* 背景色为透明 */
  &::-webkit-scrollbar-track {
    border-radius: 10px;
    background-color: transparent;
  }

  &::-webkit-scrollbar {
    width: $width;
    background-color: transparent;
  }

  &::-webkit-scrollbar-thumb {
    border-radius: 10px;
    background-color: rgba(0, 0, 0, 0.2);
  }
}

.vl-box {
  height: 270px;
  overflow: auto;
  overflow-y: scroll;
  border-radius: 0;
  background: transparent;
  @include scroll-bar();
}

.vl-box::-webkit-scrollbar-button:decrement {
  display: none;
}

.vl-box>div {
  overflow: hidden;
  position: relative;
}

.vl-box>div>div {
  position: absolute;
  //width: 100%;
}

.vl-box-item {
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: center;
  padding: 3px 0;

  &.selected .selection-item {
    background-color: #eef6ff;
  }

  &.disabled .selection-item {
    opacity: 0.55;
    cursor: not-allowed;
  }
}

html.dark .vl-box-item.selected .selection-item {
  background-color: #1f2937;
}

.contact-selection {
  height: 340px;
}

.contact-pane {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 240px;
  gap: 22px;
  min-height: 340px;
}

.pane-left,
.pane-right {
  min-width: 0;
}

.pane-left {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pane-right {
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--ui-border-light, #edf0f3);
  padding-left: 22px;
}

.contact-search {
  width: 100%;

  :deep(.el-input__wrapper) {
    height: 38px;
    border-radius: 8px;
    background: var(--ui-bg-muted, #f6f8fa);
    box-shadow: 0 0 0 1px var(--ui-border-regular, #d9dee5) inset;
  }

  :deep(.el-input__wrapper.is-focus) {
    background: #fff;
    box-shadow: 0 0 0 1px var(--content-active-color, #409eff) inset;
  }
}

.selected-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 40px;
  color: var(--ui-text-regular, #4e5969);
  font-size: 14px;

  :deep(.el-button) {
    font-weight: 400;
    color: #ff6b6b;
  }
}

.selection-item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 50px;
  width: 100%;
  padding: 5px 8px;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 0.15s ease;

  &:hover {
    background-color: #f7f9fc;
  }
}

html.dark .selection-item:hover {
  background-color: #2a2e38;
  transition: background-color 100ms ease;
}

.selection-checkbox {
  flex: 0 0 auto;
}

.selection-item-info {
  min-width: 0;
}

.selection-item-name {
  overflow: hidden;
  color: var(--ui-text-primary, #1f2933);
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.selection-item-sub {
  margin-top: 2px;
  color: var(--ui-text-placeholder, #a1a8b3);
  font-size: 12px;
  line-height: 16px;
}

h4 {
  margin-top: 0px;
}

.selection-item-container {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  min-height: 0;
  width: 100%;
  margin-top: 6px;
  @include scroll-bar();
}

.selected-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px 10px;
  padding: 4px 0;
}

.selected-card {
  min-width: 0;
}

.selected-avatar {
  position: relative;
  display: flex;
  justify-content: center;
}

.selected-empty {
  height: 1px;
}

.member-name {
  margin-top: 6px;
  color: var(--ui-text-regular, #4e5969);
  font-size: 12px;
  overflow: hidden;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cancel-el-btn {
  position: absolute;
  top: -6px;
  right: 9px;
  width: 18px;
  height: 18px;
  padding: 0;
  line-height: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: #eef0f3;
  color: #7a828e;
  border: none;
  cursor: pointer;
  font-size: 14px;
  transition: background-color 0.15s ease, color 0.15s ease;

  &:hover {
    background: #e6e9ef;
    color: #4e5969;
  }

  &:focus-visible {
    box-shadow: 0 0 0 3px rgba(63, 148, 234, 0.25);
  }
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 14px;

  :deep(.el-button) {
    min-width: 82px;
    height: 34px;
    border-radius: 6px;
    font-weight: 400;
  }
}

/* 保留你原生 checkbox 样式规则，但现在我们使用 el-checkbox，所以下面规则不会影响 el-checkbox */
input[type="checkbox"] {
  cursor: pointer;
  position: relative;
  width: 15px;
  height: 15px;
  font-size: 14px;
}

input[type="checkbox"]::after {
  position: absolute;
  top: 0;
  color: #000;
  width: 15px;
  height: 15px;
  display: inline-block;
  visibility: visible;
  padding-left: 0px;
  text-align: center;
  content: " ";
  border-radius: 3px;
}

input[type="checkbox"]:checked::after {
  content: "\2714";
  font-size: 12px;
  line-height: 15px;
  color: #fff;
  background-color: #3f94ea;
}
</style>
