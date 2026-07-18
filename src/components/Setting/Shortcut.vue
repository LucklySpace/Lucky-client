<template>
  <div class="setting-container">
    <el-form :model="shortcutForm" labelWidth="0">
      <!-- 发送消息 -->
      <div class="form-row">
        <div :title="$t('pages.settings.shortcut.sendMessage')" class="row-label">{{ $t("pages.settings.shortcut.sendMessage") }}</div>
        <div class="row-control">
          <el-select v-model="shortcutForm.sendMessage" class="custom-select" @change="handleKeyChange('sendMessage')">
            <el-option label="Alt + S" value="Alt + S" />
            <el-option label="Ctrl + Enter" value="Ctrl + Enter" />
          </el-select>
        </div>
      </div>

      <!-- 截图 -->
      <div class="form-row">
        <div :title="$t('pages.settings.shortcut.screenshot')" class="row-label">{{ $t("pages.settings.shortcut.screenshot") }}</div>
        <div class="row-control">
          <el-input
            v-model="shortcutForm.screenshot"
            class="custom-input"
            :placeholder="$t('pages.settings.shortcut.clickToSet')"
            readonly
            @keydown.prevent="handleKeyDown($event as KeyboardEvent, 'screenshot')"
            @keyup.prevent="submitShortcut('screenshot')"
          />
        </div>
      </div>

      <!-- 恢复默认 -->
      <div class="form-bottom">
        <!-- 如果这一行 label 需要留空，也可直接用 &nbsp; 占位 -->
        <span>
          <el-button type="primary" @click="resetDefaults">{{ $t("pages.settings.shortcut.resetDefault") }}</el-button>
        </span>
      </div>
    </el-form>
  </div>
</template>

<script lang="ts" setup>
  import { useGlobalShortcut } from "@/hooks/useGlobalShortcut";
import { useSettingStore } from "@/store/modules/setting";
import { ElMessage } from "element-plus";
import { ref, shallowReactive } from "vue";
import { useI18n } from "vue-i18n";

  const { t } = useI18n();

  interface ShortcutForm {
    sendMessage: string;
    screenshot: string;
  }

  // 1. 默认值（须与实际注册处保持一致：sendMessage 见 InputView，screenshot 见 core.ts）
  const defaultSettings: ShortcutForm = {
    sendMessage: "Alt + S",
    screenshot: "Ctrl + Shift + M"
  };

  // 2. 从持久化 Store 读取已有设置，合并到表单
  const settingStore = useSettingStore();

  const shortcutForm = shallowReactive<ShortcutForm>({
    ...defaultSettings,
    // 如果 Store 中有，优先使用
    ...Object.fromEntries(settingStore.shortcuts.map(s => [s.name, s.combination]))
  });

  // 3. 调用单例 Hook，取出 updateShortcut
  const { updateShortcut } = useGlobalShortcut();

  // 4. 暂存刚刚修改的字段名，用于 KeyUp 提交
  const pendingField = ref<keyof ShortcutForm | null>(null);

  /**
   * handleKeyDown：按键监听，只拼接组合键到表单，不触发注册
   * @param event KeyboardEvent
   * @param field 作用字段名
   */
  function handleKeyDown(event: KeyboardEvent, field: keyof ShortcutForm) {
    // 组装键名数组
    const keys: string[] = [];
    if (event.ctrlKey) keys.push("Ctrl");
    if (event.altKey) keys.push("Alt");
    if (event.shiftKey) keys.push("Shift");

    const key = event.key.toUpperCase();
    if (!["CONTROL", "ALT", "SHIFT"].includes(key)) {
      keys.push(key);
    }

    // 更新表单并记录字段名
    if (keys.length > 0) {
      shortcutForm[field] = keys.join(" + ");
      pendingField.value = field;
    }
  }

  /**
   * submitShortcut：KeyUp 时统一提交到全局 Hook。
   * 提交后以 Store 的最终值回填（注册失败时 Hook 会回滚，表单随之还原）。
   * @param field 字段名
   */
  async function submitShortcut(field: keyof ShortcutForm) {
    if (pendingField.value === field) {
      await updateShortcut(field, shortcutForm[field]);
      shortcutForm[field] = settingStore.getShortcut(field) || defaultSettings[field];
      pendingField.value = null;
    }
  }

  /**
   * 下拉切换快捷键：无条件提交并以 Store 最终值回填。
   * @param field 字段名
   */
  async function handleKeyChange(field: keyof ShortcutForm) {
    await updateShortcut(field, shortcutForm[field]);
    shortcutForm[field] = settingStore.getShortcut(field) || defaultSettings[field];
  }

  /**
   * resetDefaults：恢复默认并更新 Store 与 Tauri 注册
   */
  async function resetDefaults() {
    Object.assign(shortcutForm, defaultSettings);
    // 恢复默认时也同步到全局 Hook
    await updateShortcut("sendMessage", defaultSettings.sendMessage);
    await updateShortcut("screenshot", defaultSettings.screenshot);
    //将Store 与 Tauri 注册同步
    shortcutForm.sendMessage = settingStore.getShortcut("sendMessage") || defaultSettings.sendMessage;
    shortcutForm.screenshot = settingStore.getShortcut("screenshot") || defaultSettings.screenshot;
    ElMessage.success(t("pages.settings.shortcut.messages.resetSuccess"));
  }
</script>

<style lang="scss" scoped>
  /* 容器与行布局 (保持不变) */
  .setting-container {
    border-radius: 8px;
    padding: 8px 20px;
    max-width: 400px;
    margin: 20px auto;
  }

  .form-row {
    display: flex;
    justify-content: space-between;
    align-items: center;

    &.footer-row {
      border-bottom: none;
      justify-content: space-between;
      padding-bottom: 8px;
    }
  }

  .row-label {
    font-size: 14px;
    color: var(--ui-text-primary);
    font-weight: 500;
  }

  .row-control {
    display: flex;
    justify-content: flex-end;
  }

  /* 1. Input 样式 */
  :deep(.custom-input) {
    width: 190px;
    box-sizing: border-box;
    margin: 0;
    .el-input__wrapper {
      box-shadow: 0 0 0 1px var(--ui-border-regular) inset; /* 灰色边框 */
      border-radius: 6px;
      padding: 0 8px;
      height: 32px;
      width: 100%;
      box-sizing: border-box;
      transition: all 0.3s;

      &:hover {
        box-shadow: 0 0 0 1px var(--ui-text-placeholder) inset;
      }
      &.is-focus {
        box-shadow: 0 0 0 1px var(--ui-color-primary) inset;
      }
    }

    .el-input__inner {
      text-align: center;
      font-size: 13px;
      color: var(--ui-text-regular);
    }

    .input-icon {
      color: var(--ui-text-secondary); /* 灰色图标 */
      cursor: pointer;
      &:hover {
        color: var(--ui-text-regular);
      }
    }
  }

  /* 2. Select 样式 */
  :deep(.custom-select) {
    width: 190px;
    box-sizing: border-box;
    margin: 0;
    vertical-align: middle;
    /* wrapper 对应 input 的 wrapper */
    .el-select__wrapper {
      box-shadow: 0 0 0 1px var(--ui-border-regular) inset; /* 灰色边框 */
      border-radius: 6px;
      min-height: 32px;
      height: 32px;
      width: 100%;
      box-sizing: border-box;
      padding: 0 8px;
      // background-color: #fff;
      transition: all 0.3s;

      &:hover {
        box-shadow: 0 0 0 1px var(--ui-text-placeholder) inset;
      }
      &.is-focused {
        box-shadow: 0 0 0 1px var(--ui-color-primary) inset;
      }
    }

    /* 选中的文字 */
    .el-select__selected-item {
      font-size: 13px;
      color: var(--ui-text-regular);
      text-align: center; /* 让文字居中 */
      /* 这里的 padding 可能需要根据是否显示 placeholder 调整，一般不用动 */
    }

    /* 下拉箭头图标 */
    .el-select__caret {
      color: var(--ui-text-secondary); /* 变成普通的灰色箭头 */
      font-size: 14px;
    }

    /* 去掉之前那个特殊的 suffix 背景颜色设置 */
    .el-select__suffix {
      background-color: transparent;
      padding: 0;
    }
  }

  /* 底部按钮 */
  :deep(.reset-btn) {
    background-color: var(--ui-bg-muted);
    border-color: var(--ui-bg-muted);
    color: var(--ui-text-primary);
    font-size: 13px;
    padding: 8px 16px;
    height: auto;
    border-radius: 4px;

    &:hover {
      background-color: var(--ui-border-regular);
      border-color: var(--ui-border-regular);
    }
  }
  .form-bottom {
    display: flex;
    justify-content: center;
  }
</style>
