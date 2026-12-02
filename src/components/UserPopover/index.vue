<template>
  <div class="user-profile-card no-select" role="region" aria-label="用户资料卡片">
    <!-- 头部信息：头像 + 名字 + 性别 -->
    <div v-if="hasContact" class="profile-header">
      <div class="avatar-box">
        <Avatar :avatar="avatarSrc" :name="safeName" :width="60" :borderRadius="10" />
      </div>
      <div class="basic-info">
        <div class="name-row">
          <span class="display-name" :title="safeName">{{ safeName }}</span>
          <el-icon v-if="genderIcon" :class="['gender-icon', genderClass]">
            <component :is="genderIcon" />
          </el-icon>
        </div>
        <div v-if="props.groupRoleText" class="role-text">{{ props.groupRoleText }}</div>
        <div v-else class="account-id">ID: {{ contact?.friendId || contact?.userId || '---' }}</div>
      </div>
    </div>

    <!-- 空状态 -->
    <div v-else class="profile-empty">
      <el-empty :imageSize="40" description="未选择联系人" />
    </div>

    <template v-if="hasContact">
      <div class="content-divider"></div>

      <!-- 详细资料列表 -->
      <div class="profile-details">
        <div v-if="canEditRemark" class="detail-item clickable" @click="handleStartEdit">
          <span class="label">{{ $t("business.profile.fields.remark") }}</span>
          <div class="value">
            <template v-if="!editingRemark">
              <span class="text-ellipsis">{{ displayRemark }}</span>
              <el-icon class="edit-icon">
                <Edit />
              </el-icon>
            </template>
            <el-input
v-else ref="remarkInputRef" v-model="remark" size="small" class="remark-input" @blur="saveRemark"
              @keyup.enter="saveRemark" @click.stop />
          </div>
        </div>

        <!-- 通用属性 -->
        <div v-for="item in displayInfo" :key="item.label" class="detail-item">
          <span class="label">{{ item.label }}</span>
          <span class="value text-ellipsis">{{ item.value }}</span>
        </div>
      </div>

      <!-- 底部操作栏：自己不显示操作 -->
      <div v-if="!isMe" class="profile-actions">
        <!-- 发消息 / 视频通话仅对好友开放 -->
        <template v-if="contact?.flag === 1">
          <el-button type="primary" class="action-btn" @click="handleSend">
            {{ $t("pages.contacts.actions.sendMessage") }}
          </el-button>
          <el-button class="action-btn" @click="handleCall">
            {{ $t("pages.contacts.actions.videoCall") }}
          </el-button>
        </template>
        <!-- 举报：任意非本人用户均可，受后端开关控制 -->
        <el-button
          v-if="reportEnabled && contact?.userId"
          class="action-btn action-btn--report"
          @click="openReport">
          {{ $t("common.actions.report") }}
        </el-button>
      </div>
    </template>

    <ReportDialog v-model="reportVisible" targetType="USER" :targetId="reportTargetId" />
  </div>
</template>

<script lang="ts" setup>
import defaultImg from "@/assets/avatar/default.jpg";
import Avatar from "@/components/Avatar/index.vue";
import ReportDialog from "@/components/Report/ReportDialog.vue";
import { MAX_REMARK_LEN } from "@/constants";
import { useFriendsStore } from "@/store/modules/friends";
import { clientConfig } from "@/utils/clientConfig";
import { Edit, Female, Male } from "@element-plus/icons-vue";
import { ElMessage } from "element-plus";
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

const { t } = useI18n();
const friendStore = useFriendsStore();

interface Contact {
  avatar?: string | null;
  name?: string | null;
  gender?: number | null;
  friendId?: string | null;
  userId?: string | null;
  location?: string | null;
  telephone?: string | null;
  flag?: number;
  /** 我给他设的备注（私有） */
  remark?: string | null;
  selfSignature?: string | null;
}

const props = withDefaults(
  defineProps<{
    contact?: Contact | null;
    isMe?: boolean;
    groupRoleText?: string | null;
  }>(),
  {
    isMe: false,
    groupRoleText: null
  }
);

const emit = defineEmits<{
  (e: "handleSend", payload: Contact): void;
  (e: "call", payload: Contact): void;
}>();

const hasContact = computed(() => !!props.contact && (!!props.contact.name || !!props.contact.userId));
const avatarSrc = computed(() => props.contact?.avatar || defaultImg);
const safeName = computed(() => props.contact?.name || "未知用户");
const canEditRemark = computed(() => !props.isMe && props.contact?.flag === 1);
const displayRemark = computed(() => remark.value || safeName.value);

const remark = ref("");
const editingRemark = ref(false);
const remarkInputRef = ref();

watch(() => props.contact, (val) => {
  if (val) remark.value = val.remark ?? "";
}, { immediate: true });

const genderIcon = computed(() => {
  if (props.contact?.gender === 1) return Male;
  if (props.contact?.gender === 0) return Female;
  return null;
});

const genderClass = computed(() => ({
  'is-male': props.contact?.gender === 1,
  'is-female': props.contact?.gender === 0
}));

const displayInfo = computed(() => {
  const list = [
    { label: t("business.profile.fields.nickname"), value: props.contact?.name },
    { label: t("business.profile.fields.telephone"), value: props.contact?.telephone },
    { label: t("business.profile.fields.signature"), value: props.contact?.selfSignature },
    { label: t("business.profile.fields.address"), value: props.contact?.location },
  ];
  return list.filter(i => !!i.value);
});

const handleStartEdit = () => {
  if (!canEditRemark.value) return;
  editingRemark.value = true;
  nextTick(() => remarkInputRef.value?.focus());
};

const saveRemark = async () => {
  if (!editingRemark.value) return;
  const next = remark.value.trim();
  if (!next) {
    ElMessage.warning(t("common.errors.remark.empty"));
    remark.value = props.contact?.remark ?? "";
    editingRemark.value = false;
    return;
  }
  if (next.length > MAX_REMARK_LEN) {
    ElMessage.error(t("common.errors.remark.tooLong", { max: MAX_REMARK_LEN }));
    return;
  }

  try {
    if (props.contact?.friendId && next !== props.contact.remark) {
      await friendStore.updateFriendRemark(props.contact.friendId, next);
      ElMessage.success("备注已更新");
    }
    editingRemark.value = false;
  } catch (e) {
    editingRemark.value = false;
  }
};

const handleSend = () => emit("handleSend", props.contact!);
const handleCall = () => emit("call", props.contact!);

// 举报：受后端开关控制，目标为该用户
const reportEnabled = computed(() => clientConfig.reportEnabled());
const reportVisible = ref(false);
const reportTargetId = computed(() => String(props.contact?.userId ?? ""));
const openReport = () => {
  reportVisible.value = true;
};
</script>

<style lang="scss" scoped>
.user-profile-card {
  width: 100%;
  max-width: 280px;
  // background-color: #fff;
  border-radius: 8px;
  overflow: hidden;
}

.profile-header {
  padding: 10px;
  display: flex;
  gap: 16px;
  align-items: center;

  .avatar-box {
    flex-shrink: 0;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.05);
    border-radius: 10px;
    overflow: hidden;
  }

  .basic-info {
    flex: 1;
    min-width: 0;

    .name-row {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 4px;

      .display-name {
        font-size: 16px;
        font-weight: 600;
        color: var(--content-font-color);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .gender-icon {
        font-size: 14px;

        &.is-male {
          color: #1e80ff;
        }

        &.is-female {
          color: #f53f3f;
        }
      }
    }

    .account-id {
      font-size: 12px;
      color: #86909c;
    }

    .role-text {
      font-size: 12px;
      color: #86909c;
    }
  }
}

.profile-empty {
  padding: 30px 0;
}

.content-divider {
  height: 1px;
  background-color: #f2f3f5;
  margin: 0 20px;
}

.profile-details {
  padding: 10px;

  .detail-item {
    display: flex;
    padding: 6px 0;
    font-size: 13px;
    line-height: 1.5;

    &.clickable {
      cursor: pointer;

      &:hover .edit-icon {
        opacity: 1;
      }
    }

    .label {
      width: 70px;
      color: var(--content-font-color);
      flex-shrink: 0;
    }

    .value {
      flex: 1;
      color: var(--content-font-color);
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 4px;

      .edit-icon {
        font-size: 12px;
        color: #1e80ff;
        opacity: 0;
        transition: opacity 0.2s;
      }

      .remark-input {
        width: 100%;
      }
    }
  }
}

.profile-actions {
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;

  .action-btn {
    width: 100%;
    margin: 0;
    height: 36px;
    border-radius: 6px;
    font-weight: 500;
  }
}

.text-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
