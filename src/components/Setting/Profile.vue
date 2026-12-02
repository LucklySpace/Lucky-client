<template>
  <div class="profile-container">
    <!-- 表单部分 -->
    <el-form :model="profileForm" class="profile-form" label-width="80px">
      <el-row :gutter="20" align="middle">
        <el-col :span="6">
          <div class="avatar-section">
            <el-upload ref="uploadRef" :before-upload="handleFileChange" :on-success="handleAvatarSuccess"
              :show-file-list="false" accept="image/*" class="avatar-uploader">
              <div class="avatar-wrap">
                <!-- 统一使用封装的头像组件 -->
                <div class="avatar-img">
                  <Avatar :avatar="userAvatar" :name="profileForm.name || userStore.userInfo?.name" :width="100"
                    :border-radius="8" />
                  <!-- 覆盖层图标：在 avatar 上方显示 -->
                  <div class="avatar-mask" title="更换头像">
                    <!-- 如果你使用 Element Plus 图标组件（推荐），请在 script 中 import 并用 <el-icon> 包裹 -->
                    <el-icon class="camera-icon">
                      <Camera />
                    </el-icon>
                    <!-- 或者用字体图标：<i class="iconfont icon-camera" /> -->
                  </div>
                </div>
              </div>
            </el-upload>
          </div>
        </el-col>

        <el-col :span="18">
          <el-form-item :label="$t('business.profile.fields.nickname')">
            <el-input v-model="profileForm.name" :placeholder="$t('business.profile.placeholder.nickname')" />
          </el-form-item>

          <el-form-item :label="$t('business.profile.fields.birthday')">
            <el-date-picker v-model="profileForm.birthday" :clearable="true" format="YYYY-MM-DD"
              value-format="YYYY-MM-DD" :placeholder="$t('business.profile.placeholder.birthday')"
              placement="bottom-start" type="date" />
          </el-form-item>

          <el-form-item :label="$t('business.profile.fields.sex.label')">
            <el-radio-group v-model="profileForm.gender">
              <el-radio :value="1">{{ $t("business.profile.fields.sex.male") }}</el-radio>
              <el-radio :value="0">{{ $t("business.profile.fields.sex.female") }}</el-radio>
            </el-radio-group>
          </el-form-item>
        </el-col>
      </el-row>

      <el-row :gutter="20" align="middle">
        <el-col :span="24">
          <el-form-item :label="$t('business.profile.fields.address')">
            <el-input v-model="profileForm.location" :placeholder="$t('business.profile.placeholder.address')" />
          </el-form-item>

          <el-form-item :label="$t('business.profile.fields.mobile')">
            <el-input v-model="profileForm.phone" :placeholder="$t('business.profile.placeholder.mobile')" />
          </el-form-item>

          <el-form-item :label="$t('business.profile.fields.signature')">
            <el-input v-model="profileForm.selfSignature" :placeholder="$t('business.profile.placeholder.signature')"
              :rows="2" resize="none" type="textarea" />
          </el-form-item>
        </el-col>

        <!-- 操作按钮 -->
        <el-col :span="24" class="actions">
          <el-button type="primary" @click="handleSubmit">{{ $t("business.profile.buttons.save") }} </el-button>
        </el-col>
      </el-row>

      <!-- <el-form-item>
                <el-button type="primary" @click="handleSubmit">保存修改</el-button>
            </el-form-item> -->
    </el-form>
  </div>
</template>

<script lang="ts" setup>
import Avatar from "@/components/Avatar/index.vue";
import { useUserStore } from "@/store/modules/user";
import { getAvatarUploadPath, getPersistableAvatarUrl, isEphemeralAvatarUrl } from "@/utils/avatar";
import { Camera } from "@element-plus/icons-vue";
import { ElMessage } from "element-plus";
import { useI18n } from "vue-i18n";

const { t } = useI18n();
const userStore = useUserStore();
const userAvatar = ref("");
const persistedAvatar = ref("");
const localAvatarPreview = ref("");
const uploadRef = ref();

const revokeLocalAvatarPreview = () => {
  if (isEphemeralAvatarUrl(localAvatarPreview.value)) {
    URL.revokeObjectURL(localAvatarPreview.value);
  }
  localAvatarPreview.value = "";
};

// 表单数据
const profileForm = ref({
  name: "",
  gender: 1,
  birthday: "",
  location: "",
  phone: "",
  selfSignature: ""
});

const handleAvatarSuccess = () => {
  uploadRef.value.submit();
};

// 上传文件
const handleFileChange = async (file: File) => {
  if (file.size > 1024 * 1024 * 2) {
    ElMessage.error(t("business.profile.messages.avatarTooLarge"));
    return false;
  }
  if (file.type.indexOf("image") === -1) {
    ElMessage.error(t("business.profile.messages.notImage"));
    return false;
  }
  revokeLocalAvatarPreview();
  localAvatarPreview.value = URL.createObjectURL(file);
  userAvatar.value = localAvatarPreview.value;
  try {
    const res = await userStore.uploadAvatar(file);
    const path = getAvatarUploadPath(res);
    if (path) {
      persistedAvatar.value = path;
      userAvatar.value = path;
      revokeLocalAvatarPreview();
      // 选完立即生效（与移动端统一的主流 IM 设计）：上传成功即提交资料，
      // 不再等「保存」——此前不点保存就关窗，头像上传了却没绑定到资料。
      const committed = await userStore.updateAvatar(path);
      if (committed) {
        ElMessage.success(t("business.profile.messages.avatarUpdated"));
      } else {
        // 提交失败：预览与暂存都回退到权威值，后续「保存」不会把失败的头像偷偷带上
        persistedAvatar.value = getPersistableAvatarUrl(userStore.userInfo.avatar as string) ?? "";
        userAvatar.value = persistedAvatar.value;
        ElMessage.error(t("business.profile.messages.updateFailed"));
      }
      return false;
    }
    userAvatar.value = persistedAvatar.value || userStore.userInfo.avatar || "";
    revokeLocalAvatarPreview();
    ElMessage.error(t("business.profile.messages.uploadFailed"));
  } catch {
    userAvatar.value = persistedAvatar.value || userStore.userInfo.avatar || "";
    revokeLocalAvatarPreview();
    ElMessage.error(t("business.profile.messages.uploadFailed"));
  }
  return false;
};

// 提交表单
const handleSubmit = async () => {
  try {
    // 更新用户信息
    await userStore.updateUserInfo({
      ...profileForm.value,
      avatar: getPersistableAvatarUrl(persistedAvatar.value) || getPersistableAvatarUrl(userStore.userInfo.avatar)
    });
    ElMessage.success(t("business.profile.messages.updateSuccess"));
  } catch (error) {
    ElMessage.error(t("business.profile.messages.updateFailed"));
  }
};

const init = () => {
  profileForm.value = {
    name: userStore.userInfo?.name ?? "",
    gender: Number(userStore.userInfo?.gender ?? 1),
    birthday: String(userStore.userInfo?.birthday ?? ""),
    location: String(userStore.userInfo?.location ?? ""),
    phone: String(userStore.userInfo?.phone ?? ""),
    selfSignature: String(userStore.userInfo?.selfSignature ?? "")
  };
  persistedAvatar.value = getPersistableAvatarUrl(userStore.userInfo?.avatar as string) ?? "";
  userAvatar.value = persistedAvatar.value;
};

// 初始化表单数据
onMounted(() => {
  init();
});

onBeforeUnmount(() => {
  revokeLocalAvatarPreview();
});
</script>

<style lang="scss" scoped>
.profile-container {
  padding: 15px 5px;

  .avatar-section {
    display: flex;
    justify-content: center;
    margin-bottom: 8px;

    .el-avatar {
      cursor: pointer;
    }
  }

  .profile-form {
    max-width: 500px;
    margin: 0 auto;
  }

  .avatar-img {
    width: 100px;
    height: 100px;
    position: absolute;
    inset: 0;
  }

  .avatar-uploader {
    display: inline-flex;
    width: 100px;
    height: 100px;
    line-height: 0;
  }

  .avatar-wrap {
    position: relative;
    flex: 0 0 100px;
    width: 100px;
    height: 100px;
    border-radius: 8px;
    /* 保持和 Avatar 组件一致的圆角 */
    overflow: hidden;
    /* 确保蒙层不溢出 */

    /* 鼠标悬停时触发蒙层显示 */
    &:hover .avatar-mask {
      opacity: 1;
    }
  }

  /* 蒙层样式设计 */
  .avatar-mask {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background-color: rgba(0, 0, 0, 0.6);
    /* 黑色半透明背景 */
    backdrop-filter: blur(1px);
    /* 可选：轻微的高斯模糊效果 */
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: #fff;
    opacity: 0;
    /* 默认隐藏 */
    transition: all 0.3s ease;
    /* 丝滑过渡动画 */
    z-index: 10;

    .camera-icon {
      font-size: 20px;
      margin-bottom: 2px;
    }
  }
}
</style>
