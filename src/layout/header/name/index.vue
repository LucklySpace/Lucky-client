<template>
  <div class="header">
    <!-- 每层都要标 data-tauri-drag-region：Tauri 只认 mousedown 的 target 自身带该属性，
         不看祖先。少标一层，该层就会把窗口拖动吞掉（标题栏拖不动）。 -->
    <div class="title-wrap" data-tauri-drag-region>
      <span class="name no-select" data-tauri-drag-region>{{ name }}</span>
      <span v-if="typing" class="typing no-select" data-tauri-drag-region>
        {{ t("pages.chat.typing") }}
      </span>
    </div>
  </div>
</template>

<script setup>
import { useChatStore } from "@/store/modules/chat";
import { useRoute } from "vue-router";
import { useI18n } from "vue-i18n";

const { t } = useI18n();
const chatStore = useChatStore();
const route = useRoute();

const name = computed(() => {
  // 仅在消息页且存在当前会话时显示标题
  if (route.path !== "/message") return "";
  return chatStore.getCurrentName;
});

// 对端正在输入（仅消息页展示）
const typing = computed(() => route.path === "/message" && chatStore.getCurrentTyping);
</script>

<style lang="scss" scoped>
.title-wrap {
  display: flex;
  flex-direction: column;
  justify-content: center;
  height: 60px;
  margin-left: 20px;
  overflow: hidden;
}

.name {
  overflow: hidden;
  color: var(--header-font-color);
  width: 100%;
  line-height: 1.3;
  font-size: 18px;
  font-weight: bolder;
  padding-left: 10px;
}

.typing {
  line-height: 1.2;
  font-size: 12px;
  color: #07c160;
  padding-left: 10px;
}
</style>
