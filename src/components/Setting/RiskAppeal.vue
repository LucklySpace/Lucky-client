<template>
  <div class="risk-appeal">
    <header class="risk-appeal__head">
      <span class="risk-appeal__title">{{ $t("risk.appeal.title") }}</span>
      <el-button link :loading="loading" @click="load">
        {{ $t("common.actions.refresh") }}
      </el-button>
    </header>

    <p class="risk-appeal__hint">{{ $t("risk.appeal.hint") }}</p>

    <el-empty v-if="!loading && !punishments.length" :description="$t('risk.appeal.empty')" />

    <ul v-else class="risk-appeal__list">
      <li v-for="item in punishments" :key="item.id" class="punishment">
        <div class="punishment__main">
          <div class="punishment__name">
            <span class="punishment__type">{{ item.punishmentType || $t("risk.punishment.unknownType") }}</span>
            <el-tag size="small" :type="statusTagType(item.appealStatus)">
              {{ $t(`risk.status.${item.appealStatus}`) }}
            </el-tag>
          </div>
          <div class="punishment__meta">
            {{ $t("risk.punishment.action") }}: {{ item.action || $t("common.status.unknown") }}
          </div>
          <div class="punishment__meta">
            {{ $t("risk.punishment.reason") }}: {{ item.reason || $t("common.status.unknown") }}
          </div>
          <div class="punishment__meta">{{ expireText(item) }}</div>
        </div>

        <el-button
          v-if="item.appealStatus === 'NONE'"
          link
          type="primary"
          @click="openAppeal(item)">
          {{ $t("risk.appeal.action") }}
        </el-button>
      </li>
    </ul>

    <!-- 申诉理由弹窗 -->
    <el-dialog
      v-model="appealVisible"
      :title="$t('risk.appeal.dialogTitle')"
      width="440px"
      :closeOnClickModal="false"
      destroyOnClose>
      <el-input
        v-model="appealReason"
        type="textarea"
        :rows="4"
        maxlength="500"
        showWordLimit
        resize="none"
        :placeholder="$t('risk.appeal.reasonPlaceholder')" />
      <template #footer>
        <el-button @click="appealVisible = false">{{ $t("common.actions.cancel") }}</el-button>
        <el-button type="primary" :loading="submitting" @click="submitAppeal">
          {{ $t("risk.appeal.ok") }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script lang="ts" setup>
import api from "@/api";
import { logger } from "@/hooks/useLogger";
import type { AppealStatus, Punishment } from "@/types/risk";
import { ElMessage } from "element-plus";
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";

const { t } = useI18n();

const punishments = ref<Punishment[]>([]);
const loading = ref(false);

const appealVisible = ref(false);
const appealReason = ref("");
const submitting = ref(false);
const currentPunishment = ref<Punishment | null>(null);

/** 拉我收到的处罚列表（响应拦截器已解包为裸数组）。 */
const load = async () => {
  loading.value = true;
  try {
    const list = await api.GetMyPunishments();
    punishments.value = Array.isArray(list) ? list : [];
  } catch (e) {
    logger.warn("risk", "获取处罚列表失败", e);
    ElMessage.error(t("risk.appeal.loadFailed"));
  } finally {
    loading.value = false;
  }
};

/** 纯数字 requestId：请求拦截器会规范化 requestId，非数字串会被丢弃。 */
const buildRequestId = () => `${Date.now()}${Math.floor(Math.random() * 1_000_000)}`;

const openAppeal = (item: Punishment) => {
  currentPunishment.value = item;
  appealReason.value = "";
  appealVisible.value = true;
};

const submitAppeal = async () => {
  const reason = appealReason.value.trim();
  if (!reason) {
    ElMessage.warning(t("risk.appeal.reasonRequired"));
    return;
  }
  const item = currentPunishment.value;
  if (!item) return;

  submitting.value = true;
  try {
    // 硬错误码由响应拦截器统一弹 ElMessage 并 reject，这里只兜成功提示
    const res = await api.CreateAppeal({
      requestId: buildRequestId(),
      punishmentId: String(item.id),
      reason,
    });
    if (res == null) return; // 业务失败：拦截器已按码处理
    ElMessage.success(t("risk.appeal.success"));
    appealVisible.value = false;
    await load();
  } catch {
    // 硬错误码已由拦截器提示，这里静默
  } finally {
    submitting.value = false;
  }
};

const statusTagType = (status: AppealStatus): "info" | "warning" | "success" | "danger" => {
  switch (status) {
    case "PENDING":
      return "warning";
    case "APPROVED":
      return "success";
    case "REJECTED":
      return "danger";
    default:
      return "info";
  }
};

const expireText = (item: Punishment): string => {
  const ms = Number(item.expireTimeEpochMillis);
  if (item.expireTimeEpochMillis == null || !ms || Number.isNaN(ms)) {
    return t("risk.punishment.permanent");
  }
  return t("risk.punishment.expireAt", {
    time: new Date(ms).toLocaleString(undefined, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }),
  });
};

onMounted(load);
</script>

<style lang="scss" scoped>
.risk-appeal {
  padding: 26px;
}

.risk-appeal__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.risk-appeal__title {
  font-size: 16px;
  font-weight: 600;
}

.risk-appeal__hint {
  margin: 4px 0 16px;
  font-size: 12px;
  color: var(--content-message-font-color);
}

.risk-appeal__list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.punishment {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 8px;
  border-bottom: 1px solid var(--border-color, #eee);
}

.punishment__main {
  flex: 1;
  min-width: 0;
}

.punishment__name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  font-weight: 500;
}

.punishment__type {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.punishment__meta {
  margin-top: 4px;
  font-size: 12px;
  color: var(--content-message-font-color);
  word-break: break-word;
}
</style>
