<template>
  <transition name="selection-panel-fade">
    <section v-if="active" class="selection-panel">
      <div class="selection-panel__count">已选 {{ count }} 条</div>

      <div class="selection-panel__actions">
        <button class="selection-panel__action" :disabled="count < 1" type="button" @click="onForward(false)">
          <span class="selection-panel__icon">↗</span>
          <span>逐条转发</span>
        </button>

        <button class="selection-panel__action" :disabled="count < 1" type="button" @click="onForward(true)">
          <span class="selection-panel__icon">≡↗</span>
          <span>合并转发</span>
        </button>

        <button
          class="selection-panel__action selection-panel__action--danger"
          :disabled="count < 1"
          type="button"
          @click="onDelete">
          <el-icon class="selection-panel__el-icon">
            <Delete />
          </el-icon>
          <span>删除</span>
        </button>

        <button class="selection-panel__action" type="button" @click="exit">
          <el-icon class="selection-panel__el-icon">
            <Close />
          </el-icon>
          <span>取消</span>
        </button>
      </div>
    </section>
  </transition>
</template>

<script lang="ts" setup>
import { Events } from "@/constants";
import { globalEventBus } from "@/hooks/useEventBus";
import { useMessageSelection } from "@/hooks/useMessageSelection";
import { Close, Delete } from "@element-plus/icons-vue";
import { ElMessageBox } from "element-plus";
import { useI18n } from "vue-i18n";

const { t } = useI18n();
const { active, count, selectedList, exit } = useMessageSelection();

function onForward(merge: boolean) {
  if (!selectedList.value.length) return;
  globalEventBus.emit(Events.MESSAGE_FORWARD, { messages: selectedList.value, merge });
  exit();
}

async function onDelete() {
  if (!selectedList.value.length) return;
  try {
    await ElMessageBox.confirm(
      t("components.dialog.deleteMessage.confirm"),
      t("components.dialog.title.warning"),
      {
        distinguishCancelAndClose: true,
        confirmButtonText: t("components.dialog.buttons.confirm"),
        cancelButtonText: t("components.dialog.buttons.cancel"),
        type: "warning"
      }
    );
  } catch {
    return;
  }
  for (const m of selectedList.value) {
    globalEventBus.emit(Events.MESSAGE_DELETE, m);
  }
  exit();
}
</script>

<style lang="scss" scoped>
.selection-panel {
  display: flex;
  align-items: center;
  height: 112px;
  min-height: 112px;
  padding: 0 28px;
  box-sizing: border-box;
  background: #fff;
  border-top: 1px solid rgba(0, 0, 0, 0.08);

  &__count {
    flex: 0 0 104px;
    color: #8f98a3;
    font-size: 13px;
    font-weight: 400;
    line-height: 112px;
    white-space: nowrap;
  }

  &__actions {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 52px;
    min-width: 0;
  }

  &__action {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 7px;
    min-width: 76px;
    height: 88px;
    padding: 0;
    color: var(--side-font-color, #4b5563);
    background: transparent;
    border: 0;
    border-radius: 8px;
    cursor: pointer;
    font-size: 13px;
    font-weight: 400;
    line-height: 1;
    transition: background-color 0.16s ease, color 0.16s ease, opacity 0.16s ease;

    &:hover:not(:disabled) {
      background: rgba(0, 0, 0, 0.035);
    }

    &:disabled {
      cursor: not-allowed;
      opacity: 0.36;
    }

    &--danger {
      color: #d03030;
    }
  }

  &__icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 30px;
    color: currentColor;
    font-size: 24px;
    font-weight: 400;
    line-height: 30px;
    opacity: 0.92;
  }

  &__el-icon {
    height: 30px;
    font-size: 24px;
    font-weight: 400;
    opacity: 0.92;
  }
}

.selection-panel-fade-enter-active,
.selection-panel-fade-leave-active {
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.selection-panel-fade-enter-from,
.selection-panel-fade-leave-to {
  opacity: 0;
  transform: translateY(12px);
}
</style>
