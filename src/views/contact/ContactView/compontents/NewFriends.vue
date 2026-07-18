<template>
  <div :aria-label="$t('business.friend.requests.list')" class="friend-requests no-select" role="region">
    <!-- 头部区域 -->
    <header class="friend-requests__header">
      <div class="friend-requests__header-left">
        <h2 class="friend-requests__title">{{ $t("business.friend.requests.title") }}</h2>
        <el-tag v-if="pendingCount > 0" class="friend-requests__count" round size="small">
          {{ pendingCount }}
        </el-tag>
      </div>
      <el-button :loading="isRefreshing" class="friend-requests__refresh" size="small" @click="refresh">
        <el-icon :size="15">
          <Refresh />
        </el-icon>
        <span>{{ $t("common.actions.refresh") }}</span>
      </el-button>
    </header>

    <!-- 列表主体 -->
    <main class="friend-requests__body">
      <el-scrollbar>
        <div v-if="!hasRequests" class="friend-requests__empty">
          <el-empty :description="$t('business.friend.requests.noRequests')" />
        </div>

        <transition-group v-else class="friend-requests__list" name="list" tag="ul">
          <li v-for="req in requests" :key="req.id" class="friend-requests__item" :class="getItemClass(req)">
            <!-- 用户头像 -->
            <Avatar :avatar="req.avatar || ''" :name="req.name" :width="44" :borderRadius="8" />

            <!-- 请求信息 -->
            <div class="friend-requests__info">
              <div class="friend-requests__name-row">
                <span class="friend-requests__name">{{ req.name || $t("common.status.unknown") }}</span>
                <span v-if="isPending(req)" class="friend-requests__pending">{{ PENDING.type }}</span>
              </div>
              <div class="friend-requests__message" :class="{ 'friend-requests__message--empty': !req.message }">
                {{ req.message || $t("business.friend.requests.defaultMessage") }}
              </div>
            </div>

            <!-- 操作区域 -->
            <div class="friend-requests__actions">
              <template v-if="isPending(req)">
                <el-button
                  :loading="isLoading(req.id, 'accept')"
                  size="small"
                  type="primary"
                  @click="handleApprove(req, ACCEPTED.code)"
                >
                  <el-icon :size="14">
                    <Check />
                  </el-icon>
                  <span>{{ $t("common.actions.accept") }}</span>
                </el-button>
                <el-button
                  :loading="isLoading(req.id, 'reject')"
                  size="small"
                  @click="handleApprove(req, REJECTED.code)"
                >
                  <el-icon :size="14">
                    <Close />
                  </el-icon>
                  <span>{{ $t("common.actions.reject") }}</span>
                </el-button>
              </template>

              <div v-else class="friend-requests__status" :class="getStatusClass(req)">
                <el-icon v-if="isAccepted(req)">
                  <CircleCheck />
                </el-icon>
                <el-icon v-else>
                  <CircleClose />
                </el-icon>
                <span v-if="isAccepted(req)">
                  {{ $t("business.friend.status.accepted") }}
                </span>
                <span v-else>
                  {{ $t("business.friend.status.rejected") }}
                </span>
              </div>
            </div>
          </li>
        </transition-group>
      </el-scrollbar>
    </main>
  </div>
</template>

<script lang="ts" setup>
  import Avatar from "@/components/Avatar/index.vue";
  import { FriendRequestStatus } from "@/constants";
  import { useFriendsStore } from "@/store/modules/friends";
  import { Check, CircleCheck, CircleClose, Close, Refresh } from "@element-plus/icons-vue";
  import { ElMessage } from "element-plus";
  import { computed, reactive, ref } from "vue";
  import { useI18n } from "vue-i18n";

  // ===================== 类型定义 =====================

  interface FriendRequest {
    id: string;
    name?: string;
    avatar?: string;
    message?: string;
    approveStatus?: number;
  }

  type ActionType = "accept" | "reject";

  // ===================== 常量 & Store =====================

  const { t } = useI18n();
  const { PENDING, ACCEPTED, REJECTED } = FriendRequestStatus;
  const friendStore = useFriendsStore();
  const log = useLogger();

  // ===================== 状态变量 =====================

  const isRefreshing = ref(false);
  const loadingMap = reactive<Record<string, Partial<Record<ActionType, boolean>>>>({});

  // ===================== 计算属性 =====================

  /** 请求列表 */
  const requests = computed<FriendRequest[]>(() => friendStore.newFriends || []);

  /** 是否有请求 */
  const hasRequests = computed(() => requests.value.length > 0);

  /** 待处理计数 */
  const pendingCount = computed(() => requests.value.filter(isPending).length);

  // ===================== 辅助函数 =====================

  const isPending = (req: FriendRequest) => req.approveStatus === PENDING.code;
  const isAccepted = (req: FriendRequest) => req.approveStatus === ACCEPTED.code;

  const getStatusClass = (req: FriendRequest): string =>
    isAccepted(req) ? "friend-requests__status--accepted" : "friend-requests__status--rejected";

  const getItemClass = (req: FriendRequest): string =>
    isPending(req) ? "friend-requests__item--pending" : "friend-requests__item--done";

  const isLoading = (id: string, action: ActionType): boolean => loadingMap[id]?.[action] ?? false;

  // ===================== 核心操作 =====================

  /** 刷新列表 */
  const refresh = async () => {
    if (isRefreshing.value) return;
    isRefreshing.value = true;
    try {
      await friendStore.loadNewFriends();
      ElMessage.success(t("business.friend.requests.syncSuccess"));
    } catch {
      ElMessage.error(t("business.friend.requests.syncFailed"));
    } finally {
      isRefreshing.value = false;
    }
  };

  /** 处理审批 */
  const handleApprove = async (req: FriendRequest, status: number) => {
    if (!req?.id || !isPending(req)) return;

    const isAccept = status === ACCEPTED.code;
    const action: ActionType = isAccept ? "accept" : "reject";

    if (!loadingMap[req.id]) loadingMap[req.id] = {};
    loadingMap[req.id]![action] = true;

    try {
      await friendStore.handleApproveContact(req, status);

      if (isAccept) {
        // 同意后刷新联系人列表
        await friendStore.loadContacts();
      }

      ElMessage.success(isAccept ? ACCEPTED.type : REJECTED.type);
    } catch (err) {
      log.error("contact", "同意联系人请求失败", err);
      ElMessage.error(t("business.friend.requests.actionFailed"));
    } finally {
      if (loadingMap[req.id]) loadingMap[req.id]![action] = false;
    }
  };
</script>

<style lang="scss" scoped>
  .friend-requests {
    height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--ui-bg-page);
    overflow: hidden;

    &__header {
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 14px 24px;
      background: var(--ui-bg-surface);
      border-bottom: 1px solid var(--ui-border-light);
      z-index: 10;

      &-left {
        display: flex;
        align-items: center;
        gap: 12px;
      }
    }

    &__title {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      color: var(--ui-text-primary);
      line-height: 26px;
    }

    &__count {
      height: 20px;
      padding: 0 7px;
      font-size: 12px;
      font-weight: 500;
    }

    &__refresh {
      height: 32px;
      padding: 0 12px;
      color: var(--ui-text-regular);
      border-color: var(--ui-border-regular);
      border-radius: var(--ui-radius-sm);
      font-weight: 400;

      .el-icon {
        margin-right: 5px;
      }
    }

    &__body {
      flex: 1;
      min-height: 0;
    }

    &__empty {
      padding-top: 88px;
    }

    &__list {
      display: flex;
      flex-direction: column;
      gap: 0;
      width: min(720px, calc(100% - 56px));
      margin: 24px auto;
      padding: 0;
      overflow: hidden;
      background: var(--ui-bg-surface);
      border: 1px solid var(--ui-border-light);
      border-radius: var(--ui-radius-md);
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.035);
      list-style: none;
    }

    &__item {
      display: flex;
      align-items: center;
      gap: 14px;
      min-height: 76px;
      padding: 14px 18px;
      background: var(--ui-bg-surface);
      border-bottom: 1px solid var(--ui-border-light);
      transition: background-color 0.16s ease;

      &:last-child {
        border-bottom: 0;
      }

      &:hover {
        background: var(--ui-bg-muted);
      }

      &--pending {
        position: relative;

        &::before {
          content: "";
          position: absolute;
          left: 0;
          top: 16px;
          bottom: 16px;
          width: 3px;
          background: var(--content-active-color, #409eff);
          border-radius: 0 999px 999px 0;
        }
      }

      &--done {
        .friend-requests__name,
        .friend-requests__message {
          color: #8a929c;
        }
      }
    }

    &__info {
      flex: 1;
      min-width: 0;
    }

    &__name-row {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    &__name {
      min-width: 0;
      font-size: 15px;
      font-weight: 500;
      color: var(--ui-text-primary);
      line-height: 22px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    &__pending {
      flex-shrink: 0;
      height: 20px;
      padding: 0 7px;
      color: var(--content-active-color, #409eff);
      font-size: 12px;
      line-height: 20px;
      background: #ecf5ff;
      border-radius: 999px;
    }

    &__message {
      margin-top: 4px;
      font-size: 13px;
      color: var(--ui-text-secondary);
      line-height: 20px;
      display: -webkit-box;
      -webkit-line-clamp: 1;
      line-clamp: 1;
      -webkit-box-orient: vertical;
      overflow: hidden;

      &--empty {
        color: #a0a7b0;
        font-style: italic;
      }
    }

    &__actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;

      .el-button {
        height: 32px;
        min-width: 72px;
        padding: 0 12px;
        border-radius: 6px;
        font-size: 13px;
        font-weight: 400;

        .el-icon {
          margin-right: 4px;
        }
      }
    }

    &__status {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 72px;
      justify-content: flex-end;
      font-size: 13px;
      font-weight: 400;

      &--accepted {
        color: #4f8f38;
      }

      &--rejected {
        color: #8a929c;
      }

      .el-icon {
        font-size: 15px;
      }
    }
  }

  @media (max-width: 720px) {
    .friend-requests {
      &__header {
        padding: 16px 20px;
      }

      &__list {
        width: 100%;
        margin: 0;
        border-width: 1px 0;
        border-radius: 0;
        box-shadow: none;
      }

      &__item {
        padding: 13px 16px;
      }

      &__actions {
        .el-button {
          min-width: 60px;
          padding: 0 10px;
        }
      }
    }
  }

  // 列表动画
  .list-enter-active,
  .list-leave-active {
    transition: all 0.4s ease;
  }

  .list-enter-from,
  .list-leave-to {
    opacity: 0;
    transform: translateX(30px);
  }

  .list-move {
    transition: transform 0.4s ease;
  }
</style>
