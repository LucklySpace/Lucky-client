<template>
  <el-dialog
    :modelValue="modelValue"
    :title="$t('risk.report.title')"
    class="report-dialog no-select"
    width="440px"
    :closeOnClickModal="false"
    destroyOnClose
    @update:modelValue="onVisibleChange"
  >
    <el-form :model="form" labelPosition="top" @submit.prevent>
      <el-form-item :label="$t('risk.report.reason')">
        <el-select
          v-model="form.reason"
          class="report-dialog__select"
          :placeholder="$t('risk.report.reasonPlaceholder')"
        >
          <el-option v-for="opt in reasonOptions" :key="opt.value" :label="opt.label" :value="opt.value" />
        </el-select>
      </el-form-item>

      <el-form-item :label="$t('risk.report.description')">
        <el-input
          v-model="form.description"
          type="textarea"
          :rows="4"
          maxlength="500"
          showWordLimit
          resize="none"
          :placeholder="$t('risk.report.descriptionPlaceholder')"
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="close">{{ $t("common.actions.cancel") }}</el-button>
      <el-button type="primary" :loading="submitting" @click="submit">{{ $t("risk.report.ok") }}</el-button>
    </template>
  </el-dialog>
</template>

<script lang="ts" setup>
import api from "@/api";
import type { ReportReason, ReportTargetType } from "@/types/risk";
import { ElMessage } from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

const { t } = useI18n();

const props = defineProps<{
  modelValue: boolean;
  targetType: ReportTargetType;
  targetId: string;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
}>();

/** 与后端 reason 枚举逐值对齐。 */
const REPORT_REASONS: ReportReason[] = [
  "SPAM",
  "FRAUD",
  "HARASSMENT",
  "ILLEGAL_CONTENT",
  "IMPERSONATION",
  "OTHER",
];

const reasonOptions = computed(() =>
  REPORT_REASONS.map((value) => ({ value, label: t(`risk.report.reasons.${value}`) }))
);

const form = ref<{ reason: ReportReason | ""; description: string }>({ reason: "", description: "" });
const submitting = ref(false);

// 每次打开重置表单（destroyOnClose 已卸载重建，这里再兜一层防复用残留）
watch(
  () => props.modelValue,
  (visible) => {
    if (visible) form.value = { reason: "", description: "" };
  }
);

const close = () => emit("update:modelValue", false);
const onVisibleChange = (visible: boolean) => emit("update:modelValue", visible);

/** 纯数字 requestId：请求拦截器会规范化 requestId，非数字串会被丢弃。 */
const buildRequestId = () => `${Date.now()}${Math.floor(Math.random() * 1_000_000)}`;

const submit = async () => {
  if (!form.value.reason) {
    ElMessage.warning(t("risk.report.reasonRequired"));
    return;
  }
  if (!props.targetId) return;

  submitting.value = true;
  try {
    const description = form.value.description.trim();
    // 硬错误码（401/403…）由响应拦截器统一弹 ElMessage 并 reject，这里只兜成功提示，避免重复弹
    const res = await api.CreateReport({
      requestId: buildRequestId(),
      targetType: props.targetType,
      targetId: String(props.targetId),
      reason: form.value.reason,
      ...(description ? { description } : {}),
    });
    if (res == null) return; // 业务失败：拦截器已按码处理
    ElMessage.success(t("risk.report.success"));
    close();
  } catch {
    // 硬错误码已由拦截器提示，这里静默
  } finally {
    submitting.value = false;
  }
};
</script>

<style lang="scss" scoped>
.report-dialog__select {
  width: 100%;
}
</style>
