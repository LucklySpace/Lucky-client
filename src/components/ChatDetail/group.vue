<template>
  <el-scrollbar :height="chatHeight">
    <div class="group-container">
      <el-form :model="groupInfoData" labelPosition="top" @submit.prevent>
        <!-- 搜索群成员 -->
        <div class="search-section">
          <el-input v-model="ui.search" class="group-search" clearable
            :placeholder="$t('business.group.members.search')">
          </el-input>
        </div>

        <!-- 群成员网格 -->
        <div class="members-section">
          <div class="section-header">
            <span>{{ $t("business.group.members.title") }} ({{ filteredMembers.length }})</span>
          </div>
          <div class="members-grid">
            <div v-for="item in displayedMembers" :key="item.userId" class="member-item"
              @click="handleMemberClick(item)" @contextmenu.prevent="handleMemberContext($event, item)">
              <div class="avatar-wrapper">
                <Avatar class="member-avatar" :avatar="item.avatar" :name="item.name" :width="42" :borderRadius="6" />
              </div>
              <div class="member-name" :title="item.name">{{ resolveMemberName(item) }}</div>
            </div>
            <!-- 添加成员按钮 -->
            <div v-if="canInvite" class="member-item clickable" @click="handleInviteDialog">
              <div class="add-btn">
                <el-icon>
                  <Plus />
                </el-icon>
              </div>
              <div class="member-name">{{ $t("common.actions.add") }}</div>
            </div>
          </div>
          <div v-if="filteredMembers.length > 15" class="expand-btn-wrapper">
            <el-button link type="primary" @click="toggleExpand">
              {{ ui.members.expanded ? $t("business.group.members.collapse") : $t("business.group.members.viewMore") }}
            </el-button>
          </div>
        </div>

        <div class="section-divider"></div>

        <!-- 基本设置 -->
        <div class="settings-section">
          <!-- 改群名的权限是「群主或管理员」：后端 GroupServiceImpl.updateGroupInfo 走的是
               validateAdminPermission(isAdminRole)，此处若只放行群主会把管理员挡在前端。 -->
          <div class="setting-item" :class="{ clickable: hasAdminPermission }" @click="openGroupNameDialog">
            <span class="label">{{ $t("business.group.details.name") }}</span>
            <div class="content">
              <span class="value">{{ groupInfoData.name }}</span>
              <el-icon v-if="hasAdminPermission" class="arrow-icon">
                <ArrowRight />
              </el-icon>
            </div>
          </div>

          <div class="setting-item notice-item clickable" @click="openGroupNoticeDialog">
            <span class="label">{{ $t("business.group.details.notice") }}</span>
            <div class="content notice-content">
              <span class="value notice-text" :class="{ empty: !groupInfoData.notification }">{{
                groupInfoData.notification || $t("business.group.notice.empty")
              }}</span>
              <el-icon class="arrow-icon">
                <ArrowRight />
              </el-icon>
            </div>
          </div>
        </div>

        <div class="section-divider"></div>

        <!-- 群管理设置（仅管理员可见） -->
        <div v-if="hasAdminPermission" class="settings-section">
          <div class="section-title">{{ $t("business.group.management.sectionTitle") }}</div>

          <div class="setting-item clickable" @click="openMemberManagement">
            <span class="label">{{ $t("business.group.management.members") }}</span>
            <div class="content">
              <span class="value">{{ manageableMembers.length }}</span>
              <el-icon class="arrow-icon">
                <ArrowRight />
              </el-icon>
            </div>
          </div>

          <div class="setting-item clickable" @click="ui.dialogs.joinMode = true">
            <span class="label">{{ $t("business.group.management.joinMode") }}</span>
            <div class="content">
              <span class="value">{{ joinModeText }}</span>
              <el-icon class="arrow-icon">
                <ArrowRight />
              </el-icon>
            </div>
          </div>

          <div class="setting-item">
            <span class="label">{{ $t("business.group.management.muteAll") }}</span>
            <div class="content">
              <el-switch v-model="muteAllSwitch" class="custom-switch" @change="onMuteAllSwitchChange" />
            </div>
          </div>

          <div v-if="isOwner" class="setting-item clickable" @click="ui.dialogs.transferOwner = true">
            <span class="label">{{ $t("business.group.management.transferOwner") }}</span>
            <div class="content">
              <el-icon class="arrow-icon">
                <ArrowRight />
              </el-icon>
            </div>
          </div>
        </div>

        <div v-if="hasAdminPermission" class="section-divider"></div>

        <!-- 交互设置 -->
        <div class="settings-section">
          <div class="setting-item clickable" @click="switchHistoryMessage">
            <span class="label">{{ $t("pages.chat.toolbar.history") }}</span>
            <div class="content">
              <el-icon class="arrow-icon">
                <ArrowRight />
              </el-icon>
            </div>
          </div>

          <div class="setting-item">
            <span class="label">{{ $t("pages.chat.toolbar.mute") }}</span>
            <div class="content">
              <el-switch v-model="ui.switches.mute" class="custom-switch" />
            </div>
          </div>

          <div class="setting-item">
            <span class="label">{{ $t("pages.chat.toolbar.pin") }}</span>
            <div class="content">
              <el-switch v-model="ui.switches.top" class="custom-switch" />
            </div>
          </div>
        </div>

        <div class="section-divider"></div>

        <!-- 危险操作 -->
        <div class="danger-section">
          <div class="danger-item clickable" @click="handleClearGroupMessage">
            {{ $t("components.dialog.clearChat.title") }}
          </div>
          <div v-if="reportEnabled" class="danger-item clickable" @click="openReportGroup">
            {{ $t("risk.report.reportGroup") }}
          </div>
          <div class="danger-item clickable" @click="handleQuitGroup">
            {{ isOwner ? $t("business.group.actions.dissolve") : $t("business.group.actions.leave") }}
          </div>
        </div>
      </el-form>

      <!-- 举报群弹窗 -->
      <ReportDialog v-model="reportGroupVisible" targetType="GROUP" :targetId="reportGroupTargetId" />

      <!-- 邀请成员弹窗 -->
      <el-dialog v-model="ui.dialogs.invite" :destroyOnClose="true" class="invite-dialog"
        :title="$t('components.search.inviteMembers')" width="600px">
        <SelectContact @handleAddGroupMember="handleAddGroupMember" @handleClose="handleInviteDialog"></SelectContact>
      </el-dialog>

      <!-- 历史消息弹窗 -->
      <HistoryDialog :visible="ui.dialogs.history" :title="$t('pages.chat.toolbar.history')"
        @handleClose="toggleHistoryDialog" />

      <!-- 成员资料弹窗：群管理操作统一放到“群管理 > 成员管理” -->
      <el-dialog v-model="ui.dialogs.memberProfile" :title="$t('business.group.memberAction.profileTitle')" width="320px"
        class="member-profile-dialog">
        <div v-if="selectedMember" class="member-profile-content">
          <UserPopover :contact="selectedContact" :isMe="selectedIsMe" :groupRoleText="selectedMemberRoleText" />
        </div>
      </el-dialog>

      <!-- 成员管理弹窗 -->
      <el-dialog v-model="ui.dialogs.memberManagement" :title="$t('business.group.memberAction.dialogTitle')"
        width="600px" class="member-management-dialog" :destroyOnClose="true">
        <div class="member-management-content">
          <section class="management-member-panel">
            <el-input v-model="ui.managementSearch"
              :placeholder="$t('business.group.memberAction.searchPlaceholder')" clearable class="management-search">
              <template #prefix>
                <el-icon><SearchIcon /></el-icon>
              </template>
            </el-input>
            <el-scrollbar class="management-member-scroll">
              <div v-if="manageableMembers.length" class="management-member-list">
                <button v-for="member in manageableMembers" :key="member.userId" type="button"
                  class="management-member-item"
                  :class="{ selected: String(member.userId) === ui.selectedManagementMemberId }"
                  @click="selectManagementMember(member)">
                  <Avatar :avatar="member.avatar" :name="member.name" :width="36" :borderRadius="7" />
                  <span class="management-member-meta">
                    <span class="management-member-name">{{ resolveMemberName(member) }}</span>
                    <span class="management-member-role">
                      {{ getRoleText(member.role) }}
                      <template v-if="member.mute === GroupMuteStatus.MUTED.code">
                        · {{ $t("business.group.memberAction.mutedStatus") }}
                      </template>
                    </span>
                  </span>
                  <el-icon v-if="String(member.userId) === ui.selectedManagementMemberId" class="selected-icon">
                    <Check />
                  </el-icon>
                </button>
              </div>
              <el-empty v-else :description="$t('business.group.memberAction.noManageableMembers')" :imageSize="64" />
            </el-scrollbar>
          </section>

          <section class="management-action-panel">
            <template v-if="selectedManagementMember">
              <div class="selected-member-summary">
                <Avatar :avatar="selectedManagementMember.avatar" :name="selectedManagementMember.name" :width="48"
                  :borderRadius="9" />
                <div class="selected-member-meta">
                  <div class="selected-member-name">{{ resolveMemberName(selectedManagementMember) }}</div>
                  <div class="selected-member-role">{{ getRoleText(selectedManagementMember.role) }}</div>
                </div>
              </div>

              <div class="management-action-list">
                <div v-if="isOwner && selectedManagementMember.role !== GroupMemberRole.OWNER.code"
                  class="management-action-item">
                  <span class="action-title">{{ $t("business.group.memberAction.setAdmin") }}</span>
                  <el-switch :modelValue="selectedManagementMember.role === GroupMemberRole.ADMIN.code"
                    @change="handleSetAdmin" />
                </div>

                <div v-if="canMuteMember(selectedManagementMember)" class="management-action-item mute-action">
                  <span class="action-title">{{ $t("business.group.memberAction.mute") }}</span>
                  <span class="mute-controls">
                    <el-select v-if="selectedManagementMember.mute === GroupMuteStatus.NORMAL.code"
                      v-model="ui.muteDurationSec" size="small" class="management-mute-select">
                      <el-option v-for="opt in muteOptions" :key="opt.value" :label="opt.label" :value="opt.value" />
                    </el-select>
                    <el-switch :modelValue="selectedManagementMember.mute === GroupMuteStatus.MUTED.code"
                      @change="handleMuteMember" />
                  </span>
                </div>
              </div>

              <button v-if="canKickMember(selectedManagementMember)" type="button"
                class="management-danger-action" @click="handleKickMember">
                <el-icon><Delete /></el-icon>
                <span>{{ $t("business.group.memberAction.kick") }}</span>
              </button>
            </template>
            <el-empty v-else :description="$t('business.group.memberAction.selectMember')" :imageSize="80" />
          </section>
        </div>
        <!-- <template #footer>
          <el-button @click="ui.dialogs.memberManagement = false">
            {{ $t("business.group.buttons.cancel") }}
          </el-button>
          <el-button type="primary" @click="ui.dialogs.memberManagement = false">
            {{ $t("business.group.memberAction.done") }}
          </el-button>
        </template> -->
      </el-dialog>

      <el-dialog v-model="ui.dialogs.groupName" :title="$t('business.group.details.name')" width="360px"
        class="group-name-dialog">
        <el-input v-model="ui.edit.name.value" maxlength="30" showWordLimit />
        <template #footer>
          <el-button @click="ui.dialogs.groupName = false">{{ $t("business.group.buttons.cancel") }}</el-button>
          <el-button type="primary" @click="saveGroupName">{{ $t("business.group.buttons.confirm") }}</el-button>
        </template>
      </el-dialog>

      <el-dialog v-model="ui.dialogs.groupNotice" :title="$t('business.group.details.notice')" width="460px"
        class="group-notice-dialog">
        <div class="group-notice-panel">
          <el-input v-if="canEditNotice" v-model="ui.edit.notice.value" class="notice-editor" type="textarea" :rows="6"
            maxlength="200" showWordLimit resize="none" :placeholder="$t('business.group.notice.empty')" />
          <div v-else class="notice-view" :class="{ empty: !groupInfoData.notification }">
            {{ groupInfoData.notification || $t("business.group.notice.empty") }}
          </div>
        </div>
        <template #footer>
          <el-button v-if="canEditNotice" type="primary" @click="saveGroupNotice">
            {{ $t("business.group.buttons.confirm") }}
          </el-button>
          <el-button @click="ui.dialogs.groupNotice = false">{{ $t("business.group.buttons.cancel") }}</el-button>
        </template>
      </el-dialog>

      <!-- 移交群主弹窗 -->
      <el-dialog v-model="ui.dialogs.transferOwner" :title="$t('business.group.transferOwner.dialogTitle')"
        width="400px" class="transfer-dialog">
        <div class="transfer-content">
          <p class="transfer-tip">{{ $t("business.group.transferOwner.tip") }}</p>
          <el-scrollbar max-height="300px">
            <div class="transfer-list">
              <div v-for="member in transferableMembers" :key="member.userId" class="transfer-item"
                :class="{ selected: ui.selectedTransferMember === member.userId }"
                @click="ui.selectedTransferMember = member.userId">
                <Avatar :avatar="member.avatar" :name="member.name" :width="36" :borderRadius="6" />
                <span class="name">{{ resolveMemberName(member) }}</span>
                <el-icon v-if="ui.selectedTransferMember === member.userId" class="check-icon">
                  <Check />
                </el-icon>
              </div>
            </div>
          </el-scrollbar>
        </div>
        <template #footer>
          <el-button @click="ui.dialogs.transferOwner = false">{{ $t("business.group.buttons.cancel") }}</el-button>
          <el-button type="primary" :disabled="!ui.selectedTransferMember" @click="confirmTransferOwner">
            {{ $t("business.group.transferOwner.buttonConfirm") }}
          </el-button>
        </template>
      </el-dialog>

      <!-- 设置加入方式弹窗 -->
      <el-dialog v-model="ui.dialogs.joinMode" :title="$t('business.group.joinMode.dialogTitle')" width="340px"
        class="join-mode-dialog">
        <div class="join-mode-content">
          <div v-for="mode in joinModeOptions" :key="mode.value" class="mode-item"
            :class="{ selected: groupInfoData.joinMode === mode.value }" @click="handleJoinModeChange(mode.value)">
            <div class="mode-info">
              <div class="mode-label">{{ mode.label }}</div>
              <div class="mode-desc">{{ mode.desc }}</div>
            </div>
            <el-icon v-if="groupInfoData.joinMode === mode.value" class="check-icon">
              <Check />
            </el-icon>
          </div>
        </div>
      </el-dialog>

    </div>
  </el-scrollbar>
</template>

<script lang="ts" setup>
import Avatar from "@/components/Avatar/index.vue";
import HistoryDialog from "@/components/History/index.vue";
import ReportDialog from "@/components/Report/ReportDialog.vue";
import SelectContact from "@/components/SelectContact/index.vue";
import UserPopover from "@/components/UserPopover/index.vue";
import { Events, GroupJoinMode, GroupMemberRole, GroupMuteStatus, MessageType } from "@/constants";
import { clientConfig } from "@/utils/clientConfig";
import { resolveMemberName } from "@/utils/displayName";
import type Chats from "@/database/entity/Chats";
import { globalEventBus } from "@/hooks/useEventBus";
import { useChatStore } from "@/store/modules/chat";
import { useFriendsStore } from "@/store/modules/friends";
import { useGroupStore, type GroupMember } from "@/store/modules/group";
import { Search as SearchIcon } from "@element-plus/icons-vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

const { t: $t } = useI18n();
const chatStore = useChatStore();
const friendStore = useFriendsStore();
const groupStore = useGroupStore();
const emit = defineEmits(["handleQuitGroup", "handleClearGroupMessage"]);

// ==================== 状态管理 ====================
const ui = reactive({
  search: "",
  managementSearch: "",
  members: { expanded: false },
  dialogs: {
    invite: false,
    history: false,
    memberProfile: false,
    memberManagement: false,
    transferOwner: false,
    joinMode: false,
    groupName: false,
    groupNotice: false,
  },
  edit: {
    name: { editing: false, value: "" },
    notice: { editing: false, value: "" },
  },
  switches: {} as any,
  selectedTransferMember: "",
  selectedManagementMemberId: "",
  muteDurationSec: 2592000,
});

const muteDurationKeys: Record<number, string> = {
  600: "10m",
  3600: "1h",
  43200: "12h",
  86400: "1d",
  259200: "3d",
  604800: "7d",
  2592000: "30d",
};
const muteOptions = computed(() =>
  [600, 3600, 43200, 86400, 259200, 604800, 2592000].map(value => ({
    value,
    label: $t(`business.group.muteDurations.${muteDurationKeys[value]}`),
  }))
);

const selectedMember = ref<GroupMember | null>(null);
const selectedContact = ref<any>(null);
const selectedMemberRoleText = computed(() =>
  selectedMember.value ? getRoleText(selectedMember.value.role) : ""
);
const selectedIsMe = computed(() =>
  selectedMember.value ? String(selectedMember.value.userId) === String(groupStore.getOwnerId) : false
);
const chatHeight = computed(() => window.innerHeight - 60);

const groupInfoData = reactive<{
  name: string;
  notification: string;
  joinMode: number;
}>({
  name: "",
  notification: "",
  joinMode: GroupJoinMode.APPROVAL.code as number,
});

// ==================== 权限计算 ====================
const isOwner = computed(() => groupStore.getIsOwner);
const hasAdminPermission = computed(() => groupStore.getHasAdminPermission);
const canEditNotice = computed(() => groupStore.getHasAdminPermission);
// 所有成员都可邀请
const canInvite = computed(() => true);

// ==================== 举报群 ====================
const reportEnabled = computed(() => clientConfig.reportEnabled());
const reportGroupVisible = ref(false);
const reportGroupTargetId = computed(() => String(chatStore.currentChat?.toId ?? ""));
const openReportGroup = () => {
  reportGroupVisible.value = true;
};

// ==================== 成员列表 ====================
const filteredMembers = computed(() => {
  const members = groupStore.getMemberList;
  const q = ui.search.trim().toLowerCase();
  if (!q) return members;
  return members.filter((m: any) =>
    [m?.friendRemark, m?.groupNickname, m?.name].some(
      (v) => String(v ?? "").toLowerCase().includes(q)
    )
  );
});

const displayedMembers = computed(() =>
  ui.members.expanded ? filteredMembers.value : filteredMembers.value.slice(0, 14)
);

// 可移交群主的成员列表（排除自己）
const transferableMembers = computed(() => {
  const ownerId = groupStore.getOwnerId;
  return groupStore.getMemberList.filter(m => m.userId !== ownerId);
});

// ==================== 群设置相关 ====================
const joinModeOptions = computed(() => [
  {
    value: GroupJoinMode.FREE.code,
    label: $t("business.group.joinMode.options.free.label"),
    desc: $t("business.group.joinMode.options.free.desc"),
  },
  {
    value: GroupJoinMode.APPROVAL.code,
    label: $t("business.group.joinMode.options.approval.label"),
    desc: $t("business.group.joinMode.options.approval.desc"),
  },
  {
    value: GroupJoinMode.FORBIDDEN.code,
    label: $t("business.group.joinMode.options.forbidden.label"),
    desc: $t("business.group.joinMode.options.forbidden.desc"),
  },
]);

const joinModeText = computed(() => {
  const mode = joinModeOptions.value.find(m => m.value === groupInfoData.joinMode);
  return mode?.label || $t("business.group.joinMode.defaultLabel");
});

const muteAllSwitch = computed({
  get: () => groupStore.getIsMuteAll,
  set: () => { },
});

// ==================== 成员操作权限判断 ====================
// 群主可操作非群主，管理员仅可操作普通成员
const canOperateMember = (member: GroupMember) => {
  if (!member || member.userId === groupStore.getOwnerId) return false;
  const currentRole = groupStore.getCurrentRole;
  if (currentRole === GroupMemberRole.OWNER.code) return member.role !== GroupMemberRole.OWNER.code;
  if (currentRole === GroupMemberRole.ADMIN.code) return member.role === GroupMemberRole.MEMBER.code;
  return false;
};
const canKickMember = (member: GroupMember) => canOperateMember(member);
const canMuteMember = (member: GroupMember) => canOperateMember(member);

const manageableMembers = computed(() => {
  const q = ui.managementSearch.trim().toLowerCase();
  return groupStore.getMemberList.filter(member => {
    if (!canOperateMember(member)) return false;
    if (!q) return true;
    return [member.friendRemark, member.groupNickname, member.name].some(value =>
      String(value ?? "").toLowerCase().includes(q)
    );
  });
});

const selectedManagementMember = computed(() =>
  groupStore.getMemberList.find(
    member => String(member.userId) === ui.selectedManagementMemberId && canOperateMember(member)
  ) ?? null
);

const getRoleText = (role?: number) => {
  const roleTextMap: Record<number, string> = {
    [GroupMemberRole.OWNER.code]: $t("business.group.roles.owner"),
    [GroupMemberRole.ADMIN.code]: $t("business.group.roles.admin")
  };
  return roleTextMap[role ?? -1] || $t("business.group.roles.member");
};

// ==================== 事件处理 ====================
const onBusGroupRenamed = (payload: any) => {
  if (payload && chatStore.currentChat
    && (String(payload.groupId) === String(chatStore.currentChat.toId)
      || String(payload.chatId) === String(chatStore.currentChat.chatId))) {
    nextTick(() => {
      groupInfoData.name = payload.groupName ?? groupInfoData.name;
    });
  }
};

const onBusChatChanged = (payload: any) => {
  if (payload && chatStore.currentChat && String(payload.chatId) === String(chatStore.currentChat.chatId)) {
    nextTick(() => {
      if (payload.name !== undefined) groupInfoData.name = payload.name;
      if (payload.notification !== undefined) groupInfoData.notification = payload.notification || "";
    });
  }
};

const onBusGroupNoticeChanged = (payload: any) => {
  if (!payload) return;
  const currentChat = chatStore.currentChat;
  const currentChatId = currentChat?.chatId;
  const currentGroupId = currentChat?.toId;
  const targetChatId = payload.chatId;
  const targetGroupId = payload.groupId;
  if (!currentChatId && !currentGroupId) return;
  if (targetChatId && currentChatId && String(targetChatId) !== String(currentChatId)) return;
  if (!targetChatId && targetGroupId && currentGroupId && String(targetGroupId) !== String(currentGroupId)) return;
  nextTick(() => {
    if (payload.content !== undefined) groupInfoData.notification = payload.content || "";
  });
};

function updateGroupInfoData() {
  const currentChat = chatStore.currentChat;
  if (currentChat && currentChat.chatType === MessageType.GROUP_MESSAGE.code) {
    groupInfoData.name = currentChat.name ?? "";
    groupInfoData.notification = (currentChat as any).notification || "";
    groupInfoData.joinMode = groupStore.info?.applyJoinType ?? GroupJoinMode.APPROVAL.code;
  }
}

watch(
  () => [
    chatStore.currentChat?.chatId,
    chatStore.currentChat?.toId,
    chatStore.currentChat?.name,
    (chatStore.currentChat as any)?.notification,
    groupStore.info?.applyJoinType,
  ],
  updateGroupInfoData,
  { immediate: true }
);

onMounted(() => {
  updateGroupInfoData();
  globalEventBus.on(Events.GROUP_RENAMED as any, onBusGroupRenamed as any);
  globalEventBus.on(Events.CHAT_CHANGED as any, onBusChatChanged as any);
  globalEventBus.on(Events.GROUP_NOTICE_CHANGED as any, onBusGroupNoticeChanged as any);
});

onUnmounted(() => {
  globalEventBus.off(Events.GROUP_RENAMED as any, onBusGroupRenamed as any);
  globalEventBus.off(Events.CHAT_CHANGED as any, onBusChatChanged as any);
  globalEventBus.off(Events.GROUP_NOTICE_CHANGED as any, onBusGroupNoticeChanged as any);
});

// ==================== 成员操作 ====================
const toggleExpand = () => {
  ui.members.expanded = !ui.members.expanded;
};

const handleInviteDialog = () => {
  ui.dialogs.invite = !ui.dialogs.invite;
};

// 当前群 ID 统一读取
const getCurrentGroupId = () => {
  const id = chatStore.currentChat?.toId;
  return id ? String(id) : "";
};

const handleAddGroupMember = async (arr: any) => {
  if (!arr?.length) return;
  const groupId = getCurrentGroupId();
  if (!groupId) return;

  await groupStore.inviteMembers({
    groupId,
    memberIds: arr.map((id: string | number) => String(id)),
  });
  ui.dialogs.invite = false;
  ElMessage.success($t("business.group.messages.inviteSent"));
};

const buildMemberContact = (member: GroupMember) => ({
  userId: member.userId,
  friendId: member.userId,
  name: resolveMemberName(member),
  avatar: member.avatar,
  // 这里要的是「我给他的好友备注」——此前误填了群昵称（alias 一词两义留下的坑）
  remark: member.friendRemark,
  flag: 0
});

// 群成员基础信息 + 好友详情合并
const loadMemberContact = async (member: GroupMember) => {
  selectedContact.value = buildMemberContact(member);
  try {
    const detail = await friendStore.handleGetContactInfo(member.userId);
    if (detail) selectedContact.value = { ...selectedContact.value, ...detail };
  } catch {
    selectedContact.value = buildMemberContact(member);
  }
};

const handleMemberClick = async (member: GroupMember) => {
  selectedMember.value = member;
  await loadMemberContact(member);
  ui.dialogs.memberProfile = true;
};

const handleMemberContext = (event: MouseEvent, member: GroupMember) => {
  event.preventDefault();
  handleMemberClick(member);
};

const openMemberManagement = () => {
  ui.managementSearch = "";
  ui.selectedManagementMemberId = manageableMembers.value[0]
    ? String(manageableMembers.value[0].userId)
    : "";
  ui.dialogs.memberManagement = true;
};

const selectManagementMember = (member: GroupMember) => {
  ui.selectedManagementMemberId = String(member.userId);
};

const handleSetAdmin = async () => {
  const member = selectedManagementMember.value;
  if (!member) return;
  const groupId = getCurrentGroupId();
  if (!groupId) return;

  const isCurrentAdmin = member.role === GroupMemberRole.ADMIN.code;
  const newRole = isCurrentAdmin ? GroupMemberRole.MEMBER.code : GroupMemberRole.ADMIN.code;

  const result = await groupStore.setAdmin({
    groupId,
    targetUserId: member.userId,
    role: newRole as number,
  });

  if (result) {
    ElMessage.success(
      isCurrentAdmin ? $t("business.group.messages.adminCanceled") : $t("business.group.messages.adminSet")
    );
  }
};

const handleMuteMember = async () => {
  const member = selectedManagementMember.value;
  if (!member) return;
  const groupId = getCurrentGroupId();
  if (!groupId) return;

  const isMuted = member.mute === GroupMuteStatus.MUTED.code;

  const result = await groupStore.muteMember({
    groupId,
    targetUserId: member.userId,
    mute: (isMuted ? GroupMuteStatus.NORMAL.code : GroupMuteStatus.MUTED.code) as number,
    muteDuration: isMuted ? 0 : ui.muteDurationSec,
  });

  if (result) {
    ElMessage.success(
      isMuted ? $t("business.group.messages.unmuteSuccess") : $t("business.group.messages.muteSuccess")
    );
  }
};

const handleKickMember = async () => {
  const member = selectedManagementMember.value;
  if (!member) return;

  await ElMessageBox.confirm(
    $t("business.group.confirm.kickMessage", {
      name: resolveMemberName(member),
    }),
    $t("business.group.confirm.kickTitle"),
    {
      confirmButtonText: $t("business.group.buttons.confirm"),
      cancelButtonText: $t("business.group.buttons.cancel"),
      type: "warning",
    }
  );

  const groupId = getCurrentGroupId();
  if (!groupId) return;

  const result = await groupStore.kickMember({
    groupId,
    targetUserId: member.userId,
  });

  if (result) {
    ElMessage.success($t("business.group.messages.kickSuccess"));
    const nextMember = manageableMembers.value.find(item => String(item.userId) !== String(member.userId));
    ui.selectedManagementMemberId = nextMember ? String(nextMember.userId) : "";
  }
};

// ==================== 群设置操作 ====================
const handleJoinModeChange = async (mode: number) => {
  const groupId = getCurrentGroupId();
  if (!groupId) return;

  const result = await groupStore.setJoinMode(groupId, mode);
  if (result) {
    groupInfoData.joinMode = mode;
    ElMessage.success($t("business.group.messages.joinModeUpdated"));
    ui.dialogs.joinMode = false;
  }
};

const onMuteAllSwitchChange = (val: string | number | boolean) => {
  handleMuteAllChange(Boolean(val));
};

const handleMuteAllChange = async (value: boolean) => {
  const groupId = getCurrentGroupId();
  if (!groupId) return;

  const muteStatus = value ? GroupMuteStatus.MUTED.code : GroupMuteStatus.NORMAL.code;
  const result = await groupStore.setMuteAll(groupId, muteStatus as number);
  if (result) {
    ElMessage.success(value ? $t("business.group.messages.muteAllOn") : $t("business.group.messages.muteAllOff"));
  }
};

const confirmTransferOwner = async () => {
  if (!ui.selectedTransferMember) return;

  const member = transferableMembers.value.find(m => m.userId === ui.selectedTransferMember);
  if (!member) return;

  await ElMessageBox.confirm(
    $t("business.group.confirm.transferMessage", { name: resolveMemberName(member) }),
    $t("business.group.confirm.transferTitle"),
    {
      confirmButtonText: $t("business.group.buttons.confirm"),
      cancelButtonText: $t("business.group.buttons.cancel"),
      type: "warning",
    }
  );

  const groupId = getCurrentGroupId();
  if (!groupId) return;

  const result = await groupStore.transferOwner({
    groupId,
    targetUserId: ui.selectedTransferMember,
  });

  if (result) {
    ElMessage.success($t("business.group.transferOwner.success"));
    ui.dialogs.transferOwner = false;
    ui.selectedTransferMember = "";
  }
};

const updateGroupInfo = async (payload: { groupName?: string; notification?: string }) => {
  const currentChat = chatStore.currentChat;
  const chatId = currentChat?.chatId;
  const groupId = currentChat?.toId;
  if (!currentChat || currentChat.chatType !== MessageType.GROUP_MESSAGE.code || !groupId) {
    ElMessage.warning($t("business.group.empty.noSelection"));
    return false;
  }
  try {
    const result = await groupStore.updateGroupInfo({ groupId: String(groupId), ...payload }, chatId);
    if (result) {
      if (payload.groupName !== undefined) groupInfoData.name = payload.groupName;
      if (payload.notification !== undefined) groupInfoData.notification = payload.notification;
      await chatStore.handleUpdateChatMeta(
        { chatId, toId: groupId, chatType: MessageType.GROUP_MESSAGE.code },
        {
          ...(payload.groupName !== undefined ? { name: payload.groupName } : {}),
          ...(payload.notification !== undefined ? { notification: payload.notification } : {}),
        }
      );
      ElMessage.success($t("business.group.messages.groupInfoUpdated"));
    }
    return result;
  } catch (e) {
    ElMessage.error($t("business.group.messages.updateFailed"));
    return false;
  }
};

const openGroupNameDialog = () => {
  // 与后端一致：群主或管理员均可改群名（GroupServiceImpl.updateGroupInfo → validateAdminPermission）
  if (!hasAdminPermission.value) {
    ElMessage.warning($t("business.group.messages.onlyOwnerRename"));
    return;
  }
  ui.edit.name.value = groupInfoData.name;
  ui.dialogs.groupName = true;
};

const saveGroupName = async () => {
  const nextName = ui.edit.name.value.trim();
  if (!nextName || nextName === groupInfoData.name) {
    ui.dialogs.groupName = false;
    return;
  }
  await updateGroupInfo({ groupName: nextName });
  ui.dialogs.groupName = false;
};

const openGroupNoticeDialog = () => {
  const groupId = getCurrentGroupId();
  if (!groupId) {
    ElMessage.warning($t("business.group.empty.noSelection"));
    return;
  }
  ui.edit.notice.value = groupInfoData.notification || "";
  ui.dialogs.groupNotice = true;
};

const saveGroupNotice = async () => {
  if (!canEditNotice.value) return;
  const nextNotice = ui.edit.notice.value.trim();
  if (nextNotice === (groupInfoData.notification || "").trim()) {
    ui.dialogs.groupNotice = false;
    return;
  }
  const ok = await updateGroupInfo({ notification: nextNotice });
  if (ok) ui.dialogs.groupNotice = false;
};

// ==================== 其他操作 ====================
const switchHistoryMessage = () => (ui.dialogs.history = true);
const toggleHistoryDialog = () => (ui.dialogs.history = !ui.dialogs.history);

const currentItem = computed(() => {
  const { currentChat } = chatStore;
  const chatId = currentChat?.chatId;
  return chatId ? chatStore.getChatById(chatId) : null;
});

const top = computed({
  get: () => currentItem.value?.isTop === 1,
  set: () => {
    if (currentItem.value) chatStore.handlePinChat(currentItem.value as Chats);
  },
});

const messageMute = computed({
  get: () => currentItem.value?.isMute === 1,
  set: () => {
    if (currentItem.value) chatStore.handleMuteChat(currentItem.value as Chats);
  },
});

ui.switches = { top, mute: messageMute };

const handleClearGroupMessage = () => {
  ElMessageBox.confirm($t("business.group.confirm.clearChat"), $t("business.group.confirm.tip"), {
    confirmButtonText: $t("business.group.buttons.confirm"),
    cancelButtonText: $t("business.group.buttons.cancel"),
    type: "warning",
  })
    .then(() => emit("handleClearGroupMessage"))
    .catch(() => { });
};

const handleQuitGroup = () => {
  const title = isOwner.value
    ? $t("business.group.confirm.dissolveTitle")
    : $t("business.group.confirm.quitTitle");
  const msg = isOwner.value
    ? $t("business.group.confirm.dissolveMessage")
    : $t("business.group.confirm.quitMessage");
  ElMessageBox.confirm(msg, title, {
    confirmButtonText: $t("business.group.buttons.confirm"),
    cancelButtonText: $t("business.group.buttons.cancel"),
    type: "warning",
  })
    .then(() => emit("handleQuitGroup"))
    .catch(() => { });
};
</script>

<style lang="scss" scoped>
.group-container {
  height: 100%;
  background-color: #f8f9fa;
}

.search-section {
  padding: 15px 20px;
  background-color: #fff;

  .group-search {
    :deep(.el-input__wrapper) {
      background-color: #f0f2f5;
      box-shadow: none;
      border-radius: 8px;

      &.is-focus {
        background-color: #fff;
        box-shadow: 0 0 0 1px #409eff inset;
      }
    }
  }
}

.members-section {
  padding: 10px;
  background-color: #fff;

  .section-header {
    font-size: 14px;
    color: #888;
    margin-bottom: 15px;
    padding-left: 5px;
  }

  .members-grid {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 15px 10px;

    .member-item {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      cursor: pointer;

      .avatar-wrapper {
        position: relative;
      }

      .member-name {
        font-size: 12px;
        color: #666;
        width: 100%;
        text-align: center;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .add-btn {
        width: 42px;
        height: 42px;
        border: 1px dashed #ccc;
        border-radius: 6px;
        display: flex;
        align-items: center;
        justify-content: center;
        color: #999;
        font-size: 20px;
        transition: all 0.2s;

        &:hover {
          border-color: #409eff;
          color: #409eff;
        }

      }
    }
  }

  .expand-btn-wrapper {
    text-align: center;
    margin-top: 15px;
  }
}

.section-divider {
  height: 12px;
  background-color: #f0f2f5;
}

.settings-section {
  background-color: #fff;

  .section-title {
    padding: 12px 16px 8px;
    font-size: 13px;
    color: #999;
  }

  .setting-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 12px 16px;
    border-bottom: 1px solid #f0f2f5;
    min-height: 30px;

    &:last-child {
      border-bottom: none;
    }

    &.clickable {
      cursor: pointer;

      &:active {
        background-color: #f5f5f5;
      }
    }

    .label {
      font-size: 14px;
      color: #333;
      white-space: nowrap;
    }

    .content {
      display: flex;
      align-items: center;
      gap: 8px;
      color: #888;
      font-size: 14px;
      max-width: 60%;
      text-align: right;

      &.notice-content {
        flex: 1;
        min-width: 0;
        max-width: 68%;
        justify-content: flex-end;
      }

      .value {
        overflow: hidden;
        text-overflow: ellipsis;
        display: -webkit-box;
        -webkit-line-clamp: 1;
        line-clamp: 1;
        -webkit-box-orient: vertical;

        &.notice-text {
          display: block;
          max-width: 100%;
          white-space: nowrap;
          -webkit-line-clamp: initial;
          line-clamp: initial;
          text-align: right;
          line-height: 1.4;

          &.empty {
            color: #a8abb2;
          }
        }
      }

      .arrow-icon {
        font-size: 14px;
        color: #ccc;
        flex-shrink: 0;
      }
    }
  }
}

.group-notice-panel {
  .notice-editor {
    :deep(.el-textarea__inner) {
      min-height: 132px !important;
      padding: 12px 14px;
      border-radius: 8px;
      line-height: 1.65;
      color: #30343b;
      box-shadow: 0 0 0 1px #dcdfe6 inset;
      resize: none;

      &:focus {
        box-shadow: 0 0 0 1px #409eff inset;
      }
    }
  }

  .notice-view {
    min-height: 132px;
    padding: 14px 16px;
    border: 1px solid #eceff3;
    border-radius: 8px;
    background: #fafbfc;
    color: #30343b;
    line-height: 1.7;
    white-space: pre-wrap;
    word-break: break-word;

    &.empty {
      color: #9aa1ad;
    }
  }
}

.danger-section {
  background-color: #fff;

  .danger-item {
    padding: 14px 20px;
    text-align: center;
    font-size: 15px;
    color: #ff4d4f;
    border-bottom: 1px solid #f0f2f5;
    cursor: pointer;

    &:last-child {
      border-bottom: none;
    }

    &:active {
      background-color: #fff1f0;
    }
  }
}

.custom-switch {
  --el-switch-on-color: #409eff;
}

// 弹窗样式
:deep(.invite-dialog),
:deep(.member-profile-dialog),
:deep(.member-management-dialog),
:deep(.transfer-dialog),
:deep(.join-mode-dialog),
:deep(.group-notice-dialog) {
  .el-dialog__body {
    padding-top: 20px !important;
  }
}

:deep(.invite-dialog .el-dialog__body) {
  padding: 18px 28px 20px !important;
}

:deep(.group-notice-dialog .el-dialog__footer) {
  .el-button {
    min-width: 82px;
    height: 34px;
    border-radius: 6px;
    font-weight: 400;
  }
}

// 成员管理弹窗
:deep(.member-management-dialog) {
  max-width: calc(100vw - 32px);
  border-radius: 10px;

  .el-dialog__header {
    // padding: 20px 24px 14px;
    border-bottom: 1px solid #ebeef2;
  }

  .el-dialog__body {
    padding: 0 !important;
  }

  .el-dialog__footer {
    // padding: 14px 24px 18px;
    border-top: 1px solid #ebeef2;

    .el-button {
      min-width: 82px;
      height: 34px;
      border-radius: 6px;
      font-weight: 400;
    }
  }
}

.member-management-content {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  height: min(360px, 62vh);
  min-height: 320px;
}

.management-member-panel {
  display: flex;
  min-width: 0;
  flex-direction: column;
  padding: 16px 14px;
  border-right: 1px solid #ebeef2;
  background: #fff;
}

.management-search {
  margin-bottom: 12px;

  :deep(.el-input__wrapper) {
    min-height: 36px;
    border-radius: 8px;
    background: #f7f8fa;
    box-shadow: 0 0 0 1px #e2e6ec inset;

    &.is-focus {
      background: #fff;
      box-shadow: 0 0 0 1px #409eff inset;
    }
  }
}

.management-member-scroll {
  flex: 1;
  min-height: 0;
}

.management-member-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.management-member-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 54px;
  padding: 8px 9px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.18s ease;

  &:hover {
    background: #f7f8fa;
  }

  &.selected {
    border-color: #d9eaff;
    background: #f2f7ff;
  }

  .management-member-meta {
    display: flex;
    min-width: 0;
    flex: 1;
    flex-direction: column;
    gap: 2px;
  }

  .management-member-name {
    overflow: hidden;
    color: #303133;
    font-size: 13px;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .management-member-role {
    color: #909399;
    font-size: 11px;
  }

  .selected-icon {
    flex-shrink: 0;
    color: #409eff;
    font-size: 15px;
  }
}

.management-action-panel {
  position: relative;
  display: flex;
  min-width: 0;
  flex-direction: column;
  padding: 20px 22px 16px;
}

.selected-member-summary {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-bottom: 16px;
  border-bottom: 1px solid #ebeef2;

  .selected-member-name {
    color: #303133;
    font-size: 16px;
    font-weight: 600;
  }

  .selected-member-role {
    margin-top: 3px;
    color: #909399;
    font-size: 13px;
  }
}

.management-action-list {
  padding-top: 8px;
}

.management-action-item {
  width: 100%;
  min-height: 52px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 8px 2px;
  border: 0;
  border-bottom: 1px solid #f0f2f5;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;

  .action-title {
    color: #303133;
    font-size: 14px;
    font-weight: 400;
  }
}

.mute-controls {
  display: flex;
  align-items: center;
  gap: 10px;
}

.management-mute-select {
  width: 94px;
  flex-shrink: 0;
}

.management-danger-action {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  margin-top: auto;
  padding: 14px 2px 2px;
  border: 0;
  border-top: 1px solid #f0f2f5;
  border-radius: 0;
  background: transparent;
  color: #f56c6c;
  font: inherit;
  cursor: pointer;

  &:hover {
    color: #f04444;
  }
}

// 移交群主弹窗
.transfer-content {
  .transfer-tip {
    color: #999;
    font-size: 13px;
    margin-bottom: 16px;
  }

  .transfer-list {
    .transfer-item {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 12px;
      cursor: pointer;
      border-radius: 6px;
      transition: background-color 0.2s;

      &:hover {
        background-color: #f5f5f5;
      }

      &.selected {
        background-color: #ecf5ff;
      }

      .name {
        flex: 1;
        font-size: 14px;
        color: #333;
      }

      .check-icon {
        color: #409eff;
        font-size: 18px;
      }
    }
  }
}

// 加入方式弹窗
.join-mode-content {
  .mode-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 12px;
    cursor: pointer;
    border-radius: 8px;
    transition: background-color 0.2s;
    margin-bottom: 8px;

    &:last-child {
      margin-bottom: 0;
    }

    &:hover {
      background-color: #f5f5f5;
    }

    &.selected {
      background-color: #ecf5ff;
    }

    .mode-info {
      .mode-label {
        font-size: 14px;
        color: #333;
        font-weight: 500;
      }

      .mode-desc {
        font-size: 12px;
        color: #999;
        margin-top: 4px;
      }
    }

    .check-icon {
      color: #409eff;
      font-size: 18px;
    }
  }
}

@media (max-width: 680px) {
  .member-management-content {
    grid-template-columns: 1fr;
    height: auto;
    min-height: 0;
    max-height: 72vh;
  }

  .management-member-panel {
    height: 190px;
    border-right: 0;
    border-bottom: 1px solid #ebeef2;
  }

  .management-action-panel {
    min-height: 240px;
    padding: 18px;
  }
}
</style>
