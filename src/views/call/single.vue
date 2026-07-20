<template>
  <div class="video-call-header" data-tauri-drag-region>
    <System v-if="!isMacPlatform" @handleClose="handUp" />
  </div>

  <div class="video-call-container no-select" @mouseenter="showControls" @mouseleave="startHideControlsTimer">
    <!-- 主窗口视频画面 -->
    <div class="video-main">
      <video ref="mainVideoRef" autoplay></video>
    </div>

    <!-- 语音模式：头像占满主区（切到语音后不再有画面） -->
    <div v-if="voiceMode" class="video-background voice-main">
      <img :src="callStore.getFriendAvatar" class="background-image lazy-img" />
      <Avatar
:avatar="callStore.getFriendAvatar" :name="callStore.friendInfo?.name" :width="80" :borderRadius="8"
        class="user-avatar" />
      <div class="blur-layer"></div>
    </div>

    <!-- 小窗口（语音模式下无画面，不占位） -->
    <div v-show="!voiceMode" class="video-small" @click="handleSwapVideos">
      <!-- 小窗口显示用户头像  -->
      <div v-if="!callEstablished" class="video-background">
        <img :src="callStore.getFriendAvatar" class="background-image lazy-img" />
        <Avatar
:avatar="callStore.getFriendAvatar" :name="callStore.friendInfo?.name" :width="60" :borderRadius="5"
          class="user-avatar" />
        <div class="blur-layer"></div>
      </div>
      <video ref="smallVideoRef" autoplay muted></video>
    </div>

    <!-- 通话状态 / 时间显示（接通前显示阶段文案，接通后显示时长） -->
    <div class="call-timer">{{ callEstablished ? formattedTime : phaseText }}</div>

    <!-- 控制按钮 -->
    <div :class="{ hidden: !controlsVisible }" class="controls">
      <div class="button-group">
        <!-- 麦克风 -->
        <button
id="microphone" :class="{ active: !microphoneEnabled, 'with-slash': !microphoneEnabled }"
          class="control-button" @click="toggleMicrophone">
          <i class="iconfont icon-maikefeng"></i>
        </button>
        <!-- 声音 -->
        <button
id="speaker" :class="{ active: !speakerEnabled, 'with-slash': !speakerEnabled }" class="control-button"
          @click="toggleSpeaker">
          <i class="iconfont icon-yangshengqi"></i>
        </button>
        <!-- 视频（语音模式下无摄像头可控） -->
        <button
v-if="!voiceMode" id="camera" :class="{ active: !cameraEnabled, 'with-slash': !cameraEnabled }"
          class="control-button" @click="toggleCamera">
          <i class="iconfont icon-shexiangtou_shiti"></i>
        </button>
        <!-- 切到语音（对齐微信）：双方同步降级，仅视频模式可见 -->
        <button
v-if="!voiceMode" id="switch-voice" class="control-button" title="切到语音"
          @click="switchToVoice">
          <i class="iconfont icon-dianhua"></i>
        </button>
        <!-- 通话保持 / 恢复（接通后可用） -->
        <button
v-if="callEstablished" id="hold" :class="{ active: onHold }" class="control-button hold-btn"
          :title="onHold ? '恢复通话' : '通话保持'" @click="toggleHold">
          {{ onHold ? "▶" : "⏸" }}
        </button>
      </div>
      <div class="hang-up-button">
        <!-- 挂断 -->
        <button id="hang-up" class="control-button hang-up" @click="handUp">
          <i class="iconfont icon-guaduan"></i>
        </button>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import Avatar from "@/components/Avatar/index.vue";
import System from "@/components/System/index.vue";
import { useSingleCall } from "@/views/call/services/useSingleCall";

// 全部 1:1 通话逻辑收拢在 useSingleCall（与群通话 group.vue + useMeeting 对称）；本文件只剩视图。
const {
  callStore,
  isMacPlatform,
  mainVideoRef,
  smallVideoRef,
  callEstablished,
  voiceMode,
  controlsVisible,
  microphoneEnabled,
  speakerEnabled,
  cameraEnabled,
  phaseText,
  formattedTime,
  showControls,
  startHideControlsTimer,
  handleSwapVideos,
  toggleMicrophone,
  toggleSpeaker,
  toggleCamera,
  switchToVoice,
  onHold,
  toggleHold,
  handUp
} = useSingleCall();
</script>

<style lang="scss" scoped>
.video-call-header {
  position: relative;
  height: 36px;
  background-color: #f2f2f2;
  flex: 0 0 36px;
}

.video-call-container {
  width: 100%;
  height: calc(100vh - 36px);
  position: relative;
  background: rgba(12, 18, 30, 0.72);

  .video-main {
    width: 100%;
    height: 100%;
    overflow: hidden;

    video {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
  }

  .call-timer {
    position: absolute;
    top: 10px;
    left: 50%;
    transform: translateX(-50%);
    color: #fff;
    font-size: 15px;
  }

  // 语音模式：头像层盖住主画面区
  .voice-main {
    position: absolute;
    inset: 0;
    z-index: 1;
  }

  .video-background {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    justify-content: center;
    align-items: center;

    .background-image {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      filter: blur(5px); // 添加模糊效果
    }

    .blur-layer {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(170, 158, 158, 0.384);
    }

    .user-avatar {
      width: 60px;
      height: 60px;
      border-radius: 5px;
      border: 2px solid #fff;
      z-index: 1; // 确保头像在最上面
    }
  }

  .video-small {
    position: absolute;
    top: 10px;
    right: 10px;
    width: 240px;
    height: 160px;
    background-color: #fff;
    border: 2px solid #ccc;
    overflow: hidden;
    cursor: pointer;

    video {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
  }

  .controls {
    position: absolute;
    bottom: 45px;
    left: 50%;
    display: flex;
    flex-direction: column;
    align-items: center;
    opacity: 1;
    transform: translateX(-50%);
    transition: opacity 1s ease, transform 1s ease;

    i {
      font-size: 25px;
      transform: translateY(-1px);
      pointer-events: none;
      /* 确保斜线不会阻断图标交互 */
    }

    .button-group {
      display: flex;
      flex-direction: row;
      align-items: center;
      justify-content: center;
      margin-bottom: 5px;

      .control-button {
        appearance: none;
        outline: none;
        border: none;
        background: #f1eded;
        color: #635858;
        font-size: 16px;
        border-radius: 50%;
        width: 50px;
        height: 50px;
        margin: 0 20px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;

        &:hover {
          transform: translateY(-3px) scale(1.02);
          background: rgba(255, 255, 255, 0.09);
        }

        &.active {
          background: rgba(255, 255, 255, 0.06);
          color: #fff;
        }

        &.hold-btn {
          font-size: 22px;
          line-height: 1;
        }
      }
    }

    .hang-up-button {
      margin-top: 10px;

      button {
        background-color: #e05b5b; // 红色背景
        border: none; // 移除边框
        color: white; // 文字颜色
        cursor: pointer; // 鼠标悬停手型
        border-radius: 50%; // 圆形按钮
        width: 50px; // 按钮宽度
        height: 50px; // 按钮高度
      }

      i {
        font-size: 10px; // 按钮图标大小
      }
    }
  }
}
</style>
