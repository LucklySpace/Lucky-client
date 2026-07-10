<template>
  <div class="group-detail" role="region">
    <!-- 群组卡片 -->
    <el-card v-if="hasGroup" :body-style="{ padding: '0' }" class="group-detail__card" shadow="never">
      <!-- 头部：头像 + 基本信息 -->
      <header class="group-detail__header">
        <div class="group-detail__avatar no-select">
          <Avatar
            :avatar="avatarSrc || ' '"
            :name="displayName"
            :width="72"
            :borderRadius="8"
            backgroundColor="#ffb36b"
          />
        </div>

        <div class="group-detail__meta">
          <div class="group-detail__name">{{ displayName }}</div>
          <div class="group-detail__summary">
            <span v-if="groupInfo.groupId" class="group-detail__id">ID: {{ groupInfo.groupId }}</span>
            <span class="group-detail__tag">{{ groupTypeText }}</span>
          </div>
        </div>
      </header>

      <!-- 详细信息 -->
      <div class="group-detail__info">
        <div class="group-detail__row">
          <strong class="no-select">{{ $t("business.group.info.memberCount") }}</strong>
          <span>{{ groupInfo.memberCount ?? $t("common.status.unknown") }}</span>
        </div>

        <div v-if="groupInfo.description" class="group-detail__row">
          <strong class="no-select">{{ $t("business.group.info.description") }}</strong>
          <span>{{ groupInfo.description }}</span>
        </div>

        <div v-if="groupNotice" class="group-detail__row">
          <strong class="no-select">{{ $t("business.group.details.notice") }}</strong>
          <span>{{ groupNotice }}</span>
        </div>
      </div>

      <!-- 操作按钮 -->
      <div class="group-detail__actions">
        <el-button type="primary" @click="handleEnterGroup">
          {{ $t("business.group.actions.enter") }}
        </el-button>
      </div>
    </el-card>

    <!-- 空状态 -->
    <div v-else class="group-detail__empty">{{ $t("business.group.empty.noSelection") }}</div>
  </div>
</template>

<script lang="ts" setup>
import Avatar from "@/components/Avatar/index.vue";
import { MessageType } from "@/constants";
import { useChatStore } from "@/store/modules/chat";
import { useMessageStore } from "@/store/modules/message";
import { useFriendsStore } from "@/store/modules/friends";
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";

// ========================= 类型定义 =========================
interface Group {
  groupId?: string;
  ownerId?: string;
  groupType?: number;
  groupName?: string;
  avatar?: string;
  memberCount?: number;
  description?: string;
}

// ========================= Store & Router =========================
const { t } = useI18n();
const router = useRouter();
const chatStore = useChatStore();
const messageStore = useMessageStore();
const friendStore = useFriendsStore();

// ========================= Computed =========================
const groupInfo = computed<Group>(() => friendStore.shipInfo ?? {});

const relatedChat = computed(() => {
  const gid = groupInfo.value?.groupId;
  if (!gid) return null;
  return chatStore.chatList.find((c) => String(c.chatId) === String(gid)) ?? null;
});

const displayName = computed(() =>
  relatedChat.value?.name ?? groupInfo.value.groupName ?? ""
);

const hasGroup = computed(() =>
  groupInfo.value && Object.keys(groupInfo.value).length > 0 && Boolean(groupInfo.value.groupId)
);

const avatarSrc = ref<string | undefined>();

watch(
  () => [relatedChat.value?.avatar, groupInfo.value.avatar],
  () => {
    avatarSrc.value = relatedChat.value?.avatar ?? groupInfo.value.avatar;
  },
  { immediate: true }
);

const groupTypeText = computed(() => {
  const typeMap: Record<number, string> = {
    1: t("business.group.type.normal"),
    2: t("business.group.type.private"),
  };
  return typeMap[groupInfo.value.groupType ?? 0] ?? t("business.group.type.default");
});

const groupNotice = computed(() =>
  ((relatedChat.value as any)?.notification ?? "").trim()
);

// ========================= 操作方法 =========================
const handleEnterGroup = async () => {
  const group = groupInfo.value;
  if (!group) return;

  await chatStore.handleChangeCurrentChatByTarget(group, MessageType.GROUP_MESSAGE.code);
  messageStore.handleResetMessage();
  await messageStore.handleGetMessageCount();
  await messageStore.handleGetMessageList(chatStore.currentChat);
  router.push("/message");
};
</script>

<style lang="scss" scoped>
.group-detail {
  min-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px 48px;
  box-sizing: border-box;
  background: var(--ui-bg-page);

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

  &__summary {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
    color: var(--ui-text-secondary);
    font-size: 14px;
    line-height: 20px;
  }

  &__id {
    color: var(--ui-text-secondary);
  }

  &__tag {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 8px;
    color: var(--ui-text-regular);
    font-size: 12px;
    background: var(--ui-bg-muted);
    border: 1px solid var(--ui-border-light);
    border-radius: 999px;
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

    span {
      min-width: 0;
      overflow-wrap: anywhere;
    }
  }

  &__actions {
    display: flex;
    justify-content: flex-end;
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
  .group-detail {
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

    &__row {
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
