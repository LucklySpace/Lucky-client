<template>
  <div :aria-label="$t('pages.contacts.info.title')" class="contact-detail" role="region">
    <!-- 联系人卡片 -->
    <el-card v-if="hasFriend" :body-style="{ padding: '0' }" class="contact-detail__card" shadow="never">
      <!-- 头部：头像 + 基本信息 -->
      <header class="contact-detail__header">
        <div class="contact-detail__avatar no-select">
          <Avatar :avatar="friendInfo.avatar || ' '" :name="friendInfo.name" :width="72" :borderRadius="8" />
        </div>

        <div class="contact-detail__meta">
          <div class="contact-detail__name-row">
            <span class="contact-detail__name">{{ friendInfo.name }}</span>
            <svg v-if="friendInfo.gender === 1" aria-hidden="true" class="contact-detail__gender no-select">
              <use xlink:href="#icon-nanxing" />
            </svg>
            <svg v-else-if="friendInfo.gender === 0" aria-hidden="true" class="contact-detail__gender no-select">
              <use xlink:href="#icon-nvxing" />
            </svg>
          </div>
          <div v-if="friendInfo.friendId" class="contact-detail__id">
            {{ $t("pages.contacts.info.idLabel") }} {{ friendInfo.friendId }}
          </div>
        </div>
      </header>

      <!-- 详细信息 -->
      <div class="contact-detail__info">
        <InfoRow v-if="friendInfo.name" :label="$t('pages.contacts.info.remarkLabel')">
          <template v-if="!isEditingRemark">
            <span class="contact-detail__remark" @click="startEditRemark">
              {{ remark || friendInfo.name }}
            </span>
            <el-icon class="contact-detail__edit-icon">
              <Edit />
            </el-icon>
          </template>
          <el-input
            v-else
            v-model="remark"
            size="small"
            class="contact-detail__remark-input"
            @keyup.enter="saveRemark"
            @blur="cancelEdit"
          />
        </InfoRow>

        <InfoRow v-if="friendInfo.name" :label="$t('pages.contacts.info.nicknameLabel')">
          {{ friendInfo.name }}
        </InfoRow>

        <InfoRow v-if="friendInfo.location" :label="$t('pages.contacts.info.regionLabel')">
          {{ friendInfo.location }}
        </InfoRow>

        <div v-if="friendInfo.selfSignature" class="contact-detail__signature">
          <span class="contact-detail__signature-label">{{ $t('pages.contacts.info.signatureLabel') }}</span>
          <span class="contact-detail__signature-text">{{ friendInfo.selfSignature }}</span>
        </div>
      </div>

      <!-- 操作按钮 -->
      <div class="contact-detail__actions">
        <el-button type="primary" @click="handleSendMessage">
          {{ $t("pages.contacts.actions.sendMessage") }}
        </el-button>
        <el-button @click="handleCall">
          {{ $t("pages.contacts.actions.videoCall") }}
        </el-button>
      </div>
    </el-card>

    <!-- 空状态 -->
    <div v-else class="contact-detail__empty">{{ $t("pages.contacts.empty.noSelection") }}</div>
  </div>
</template>

<script lang="ts" setup>
import Avatar from "@/components/Avatar/index.vue";
import { MAX_REMARK_LEN, MessageType } from "@/constants";
import { useCallStore } from "@/store/modules/call";
import { useChatStore } from "@/store/modules/chat";
import { useMessageStore } from "@/store/modules/message";
import { useFriendsStore } from "@/store/modules/friends";
import { ElMessage } from "element-plus";
import { computed, h, ref, watch } from "vue";
import { useRouter } from "vue-router";

// ========================= 类型定义 =========================
interface Friend {
  avatar?: string;
  name?: string;
  gender?: number;
  friendId?: string;
  location?: string;
  selfSignature?: string;
  /** 我给他设的备注（私有） */
  remark?: string;
}

// ========================= 内联组件 =========================
const InfoRow = (props: { label: string }, { slots }: { slots: any }) => {
  return h("div", { class: "contact-detail__row" }, [
    h("strong", { class: "no-select" }, props.label),
    h("span", { class: "contact-detail__row-value" }, slots.default?.()),
  ]);
};

// ========================= Store & Router =========================
const { t } = useI18n();
const router = useRouter();
const chatStore = useChatStore();
const messageStore = useMessageStore();
const friendStore = useFriendsStore();
const callStore = useCallStore();

// ========================= Computed =========================
const friendInfo = computed<Friend>(() => friendStore.shipInfo ?? {});
const hasFriend = computed(() => friendInfo.value && Object.keys(friendInfo.value).length > 0);

// ========================= 备注编辑 =========================
const remark = ref("");
const isEditingRemark = ref(false);

watch(
  friendInfo,
  (info) => {
    remark.value = info?.remark ?? "";
  },
  { immediate: true }
);

const startEditRemark = () => {
  if (hasFriend.value) isEditingRemark.value = true;
};

const cancelEdit = () => {
  remark.value = friendInfo.value?.remark ?? "";
  isEditingRemark.value = false;
};

const saveRemark = async () => {
  const trimmed = remark.value.trim();
  const id = friendInfo.value?.friendId;

  if (!id) return;

  if (!trimmed) {
    ElMessage.warning(t("common.errors.remark.empty"));
    return;
  }

  if (trimmed.length > MAX_REMARK_LEN) {
    ElMessage.error(t("common.errors.remark.tooLong", { max: MAX_REMARK_LEN }));
    return;
  }

  try {
    await friendStore.updateFriendRemark(id, trimmed);
    isEditingRemark.value = false;
  } catch {
    ElMessage.error(t("common.errors.saveFailed"));
  }
};

// ========================= 操作方法 =========================
const navigateToChat = async (friend: Friend, messageType: number) => {
  if (!friend) return;

  await chatStore.handleChangeCurrentChatByTarget(friend, messageType);
  messageStore.handleResetMessage();
  await messageStore.handleGetMessageList(chatStore.currentChat);
  router.push("/message");
};

const handleSendMessage = () => {
  navigateToChat(friendInfo.value, MessageType.SINGLE_MESSAGE.code);
};

const handleCall = async () => {
  await navigateToChat(friendInfo.value, MessageType.SINGLE_MESSAGE.code);
  callStore.handleCreateCallMessage?.();
};
</script>

<style lang="scss" scoped>
.contact-detail {
  min-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px 48px;
  box-sizing: border-box;
  background: var(--ui-bg-page);
  user-select: none;

  :deep(input),
  :deep(textarea),
  :deep([contenteditable="true"]) {
    user-select: text;
  }

  &__card {
    width: 560px;
    max-width: calc(100% - 32px);
    overflow: hidden;
    background: var(--ui-bg-surface);
    border: 1px solid var(--ui-border-light);
    border-radius: var(--ui-radius-md);
    box-shadow: 0 10px 28px rgba(15, 23, 42, 0.04);
  }

  &__header {
    display: grid;
    grid-template-columns: 72px minmax(0, 1fr);
    gap: 18px;
    align-items: center;
    padding: 22px 28px 20px;
    border-bottom: 1px solid var(--ui-border-light);
  }

  &__avatar {
    width: 72px;
    height: 72px;
  }

  &__meta {
    min-width: 0;
  }

  &__name-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  &__name {
    font-size: 20px;
    font-weight: 600;
    color: var(--ui-text-primary);
    line-height: 28px;
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &__gender {
    width: 17px;
    height: 17px;
    opacity: 0.78;
  }

  &__id {
    margin-top: 8px;
    color: var(--ui-text-secondary);
    font-size: 14px;
    line-height: 20px;
  }

  &__info {
    padding: 18px 28px 0;
  }

  &__row {
    display: grid;
    grid-template-columns: 76px minmax(0, 1fr);
    column-gap: 22px;
    align-items: center;
    min-height: 36px;
    font-size: 14px;
    color: var(--ui-text-primary);

    strong {
      color: var(--ui-text-secondary);
      font-weight: 500;
      text-align: right;
    }
  }

  &__row-value {
    min-width: 0;
    color: var(--ui-text-primary);
    overflow-wrap: anywhere;
  }

  &__remark {
    cursor: pointer;
    color: var(--ui-text-primary);

    &:hover {
      color: var(--content-active-color, #409eff);
    }
  }

  &__edit-icon {
    font-size: 13px;
    color: var(--ui-text-secondary);
    margin-left: 6px;
    vertical-align: -2px;
  }

  &__remark-input {
    max-width: 260px;
  }

  &__signature {
    display: grid;
    grid-template-columns: 76px minmax(0, 1fr);
    column-gap: 22px;
    margin-top: 8px;
    padding: 12px 0;
    font-size: 14px;

    &-label {
      color: var(--ui-text-secondary);
      font-weight: 500;
      text-align: right;
    }

    &-text {
      display: block;
      max-width: 100%;
      color: var(--ui-text-regular);
      font-style: italic;
      line-height: 22px;
      overflow-wrap: anywhere;
    }
  }

  &__actions {
    display: flex;
    justify-content: flex-end;
    gap: 12px;
    padding: 18px 28px 24px;

    .el-button {
      min-width: 126px;
      height: 36px;
      border-radius: 6px;
      font-weight: 500;
    }
  }

  &__empty {
    color: #8b8b8b;
    font-size: 14px;
    text-align: center;
    padding: 18px;
  }
}

@media (max-width: 520px) {
  .contact-detail {
    padding: 24px 16px;

    &__card {
      width: 100%;
      max-width: none;
    }

    &__header {
      grid-template-columns: 64px minmax(0, 1fr);
      gap: 16px;
      padding: 22px 20px 20px;
    }

    &__info {
      padding: 18px 20px 0;
    }

    &__row,
    &__signature {
      grid-template-columns: 68px minmax(0, 1fr);
      column-gap: 14px;
    }

    &__actions {
      justify-content: center;
      padding: 20px;

      .el-button {
        min-width: 108px;
      }
    }
  }
}
</style>
