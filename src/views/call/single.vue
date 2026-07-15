<template>
  <div class="video-call-header" data-tauri-drag-region>
    <System v-if="!isMacPlatform" @handleClose="handUp" />
  </div>

  <div class="video-call-container no-select" @mouseenter="showControls" @mouseleave="startHideControlsTimer">
    <!-- 主窗口视频画面 -->
    <div class="video-main">
      <video ref="mainVideoRef" autoplay></video>
    </div>

    <!-- 小窗口 -->
    <div class="video-small" @click="handleSwapVideos">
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

    <!-- 通话时间显示 -->
    <div class="call-timer">{{ formattedTime }}</div>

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
        <!-- 视频 -->
        <button
id="camera" :class="{ active: !cameraEnabled, 'with-slash': !cameraEnabled }" class="control-button"
          @click="toggleCamera">
          <i class="iconfont icon-shexiangtou_shiti"></i>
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
import api from "@/api/index";
import Avatar from "@/components/Avatar/index.vue";
import System from "@/components/System/index.vue";
import { CallLeaveReason, CallType, ConnectionStatus, StoresEnum, type CallLeaveReasonValue } from "@/constants";
import { useSystemClose } from "@/hooks/useSystem";
import { useCallStore } from "@/store/modules/call";
import { useUserStore } from "@/store/modules/user";
import { buildSignalingUrl } from "@/views/call/services/signaling";
import { buildP2PRoomId, createRtcProvider, type MediaSession, type RtcProvider } from "@/views/call/services/rtc";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";

const callStore = useCallStore();
const userStore = useUserStore();
const log = useLogger();
const { currPlatform } = useSystemClose();
const isMacPlatform = computed(() => currPlatform === "macos" || currPlatform === "ios");

/** refs & state */
// 媒体后端（连接时按下发的 mediaSession 选定：LiveKit / SRS，1:1 对后端无感）
let rtcProvider: RtcProvider | null = null;
const smallVideoRef = ref<HTMLVideoElement | null>(null);
const mainVideoRef = ref<HTMLVideoElement | null>(null);

const isMainSmallSwapped = ref(false);
const callEstablished = ref(false);

const microphoneEnabled = ref(true);
const speakerEnabled = ref(true);
const cameraEnabled = ref(true);

const controlsVisible = ref(true);
let hideControlsTimer: number | null = null;
const hideTime = 3000;

/** timer */
const callTime = ref(0);
let timer: number | null = null;

/** listener cleanup */
let unlistenCallLoadeds: UnlistenFn | null = null;
let unlistenCallLoaded: UnlistenFn | null = null;

/** 防重入 / 状态锁 */
let mediaStarted = false;
let hasStartedTimer = false;
let meetSocket: WebSocket | null = null;
let mediaConnecting: Promise<boolean> | null = null;

/** util: 安全调用 video.play() 防止浏览器阻塞 */
async function safePlayVideo(v?: HTMLVideoElement | null) {
  if (!v) return;
  try {
    // ensure playsinline for mobile / embedded
    v.setAttribute?.("playsinline", "true");
    await v.play();
  } catch (err) {
    // autoplay 可能被阻止，忽略错误
    log.debug("call", "视频自动播放失败", err);
  }
}

/** util: 开始/停止计时器 */
function startTimer() {
  if (hasStartedTimer) return;
  stopTimer();
  callTime.value = 0;
  timer = window.setInterval(() => (callTime.value += 1), 1000);
  hasStartedTimer = true;
}

function stopTimer() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  hasStartedTimer = false;
}

/** 格式化时间 */
const formattedTime = computed(() => {
  const mins = Math.floor(callTime.value / 60)
    .toString()
    .padStart(2, "0");
  const secs = (callTime.value % 60).toString().padStart(2, "0");
  return `${mins}:${secs}`;
});

/** 显示/隐藏控制区 */
function showControls() {
  controlsVisible.value = true;
  if (hideControlsTimer) {
    clearTimeout(hideControlsTimer);
    hideControlsTimer = null;
  }
}

function startHideControlsTimer() {
  if (hideControlsTimer) clearTimeout(hideControlsTimer as number);
  hideControlsTimer = window.setTimeout(() => {
    controlsVisible.value = false;
  }, hideTime);
}

/** 交换主/辅画面（只是切换 element.srcObject） */
function handleSwapVideos() {
  if (!callEstablished.value || !mainVideoRef.value || !smallVideoRef.value) return;
  const mainStream = mainVideoRef.value.srcObject;
  mainVideoRef.value.srcObject = smallVideoRef.value.srcObject;
  smallVideoRef.value.srcObject = mainStream;
  isMainSmallSwapped.value = !isMainSmallSwapped.value;
}

/** 发送消息封装（保证 await） */
async function sendCallMessage(payload: any) {
  try {
    await api.SendCallMessage({ message: payload });
  } catch (err) {
    log.error("call", "发送通话消息失败", err);
  }
}

/** 1:1 确定性房间号（与后端 p2pRoomId 同口径）。 */
function currentRoomId() {
  return buildP2PRoomId(userStore.userId, callStore.friendInfo.id);
}

/** 房间花名册（1:1 固定为本人 + 对端），驱动 SRS 订阅；LiveKit 空转。 */
function syncRoster() {
  rtcProvider?.syncRoster([String(userStore.userId), String(callStore.friendInfo.id)]);
}

/**
 * 连接媒体：连 im-meet /meet 加入 P2P 房间，收到 mediaSession 后按 provider 选实现并连接。
 * 取代旧的 connectLiveKit（LiveKit 专用）+ SRS publish/pull 兜底，1:1 与多人共用同一套 provider。
 */
function connectMedia(localVideo?: HTMLVideoElement | null, remoteVideo?: HTMLVideoElement | null) {
  if (rtcProvider) {
    return Promise.resolve(true);
  }
  if (mediaConnecting) {
    return mediaConnecting;
  }
  mediaConnecting = new Promise<boolean>(resolve => {
    const roomId = currentRoomId();
    const self = String(userStore.userId);
    let settled = false;
    const settle = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    const attachRemote = (stream: MediaStream) => {
      if (remoteVideo) {
        remoteVideo.srcObject = stream;
        void safePlayVideo(remoteVideo);
      }
    };

    window.setTimeout(() => settle(false), 8000);

    // 信令地址要带 token（im-live 握手鉴权），取 token 是异步的，故整段放进 IIFE
    void (async () => {
      const wsUrl = await buildSignalingUrl(() => userStore.getAccess()).catch(err => {
        log.warn("call", "获取信令地址失败", err);
        return null;
      });
      if (!wsUrl) {
        log.warn("call", "缺少登录令牌，无法连接信令服务");
        settle(false);
        return;
      }

      try {
        meetSocket = new WebSocket(wsUrl);
        meetSocket.onopen = () => {
          const userInfo = userStore.userInfo ?? {};
          meetSocket?.send(JSON.stringify({
            type: "join",
            roomId,
            userId: self,
            // 决定通话记录气泡显示摄像机还是听筒（目前 1:1 只有视频通话）
            mediaType: "video",
            user: {
              userId: self,
              name: userInfo.name,
              avatar: userInfo.avatar,
              muted: !microphoneEnabled.value,
              cameraOn: cameraEnabled.value,
              role: "participant"
            }
          }));
        };
        meetSocket.onmessage = async event => {
          let msg: any;
          try {
            msg = JSON.parse(event.data);
          } catch {
            return;
          }
          // 对端加入 → 刷新花名册（SRS 据此订阅其流）
          if (msg?.type === "join" || msg?.type === "update") {
            syncRoster();
            return;
          }
          if (msg?.type === "leave") {
            callStore.state = ConnectionStatus.CONNECTION_LOST.code;
            return;
          }
          if (msg?.type !== "mediaSession" || !msg.mediaSession || rtcProvider) {
            return;
          }
          try {
            const provider = createRtcProvider(msg.mediaSession as MediaSession);
            rtcProvider = provider;
            provider.on("remoteTrack", (_identity, stream) => attachRemote(stream));
            provider.on("participantLeft", () => {
              callStore.state = ConnectionStatus.CONNECTION_LOST.code;
            });
            await provider.connect(msg.mediaSession as MediaSession, { localVideo, video: cameraEnabled.value });
            provider.attachLocalVideo(localVideo);
            syncRoster();
            settle(true);
          } catch (err) {
            log.error("call", "连接媒体后端失败", err);
            settle(false);
          }
        };
        meetSocket.onerror = err => {
          log.warn("call", "meet socket 错误", err);
          settle(false);
        };
      } catch (err) {
        log.warn("call", "创建 meet socket 失败", err);
        settle(false);
      }
    })();
  }).finally(() => {
    mediaConnecting = null;
  });
  return mediaConnecting;
}

/** 发起（A -> B） */
async function call() {
  const payload = {
    fromId: userStore.userId,
    toId: callStore.friendInfo.id,
    roomId: currentRoomId(),
    type: CallType.RTC_START_VIDEO_CALL.code
  };
  await sendCallMessage(payload);
}

/** 接受（B -> A） */
async function accept() {
  const payload = {
    fromId: userStore.userId,
    toId: callStore.friendInfo.id,
    roomId: currentRoomId(),
    type: CallType.RTC_ACCEPT.code
  };
  await sendCallMessage(payload);
}

async function replyFailed() {
  const payload = {
    fromId: userStore.userId,
    toId: callStore.friendInfo.id,
    type: CallType.RTC_FAILED.code
  };
  await sendCallMessage(payload);
}

async function replyCancelOrHangUp(isHangup = false) {
  const type = isHangup ? CallType.RTC_HANGUP.code : CallType.RTC_CANCEL.code;
  const payload = {
    fromId: userStore.userId,
    toId: callStore.friendInfo.id,
    type
  };
  await sendCallMessage(payload);
}

/**
 * 关闭本地资源并退出窗口。
 *
 * reason 会随 leave 报文带给 im-live：通话记录气泡靠它区分"已取消"（主叫放弃）和"已拒绝"
 * （被叫拒接）——服务端只看得到"没人接就散了"，分不出是谁放弃的。
 */
async function closeCallWindow(reason: CallLeaveReasonValue = CallLeaveReason.HANGUP) {
  callStore.state = ConnectionStatus.CANCELLED.code;
  try {
    rtcProvider?.disconnect();
  } catch (err) {
    log.warn("call", "关闭媒体连接失败", err);
  } finally {
    rtcProvider = null;
  }
  stopTimer();
  try {
    meetSocket?.send(
      JSON.stringify({ type: "leave", roomId: currentRoomId(), userId: String(userStore.userId), reason })
    );
    meetSocket?.close();
    meetSocket = null;
  } catch {
    meetSocket = null;
  }
  try {
    const w = await getCurrentWindow();
    await w.close();
  } catch (err) {
    log.warn("call", "关闭窗口失败", err);
  }
}

/** 挂断按钮：已接通=挂断，未接通=取消（两者在会话里留下的记录文案不同） */
async function handUp() {
  const connected = callStore.state === ConnectionStatus.CONNECTED.code;
  try {
    if (connected) {
      await replyCancelOrHangUp(true); // HANDUP
    } else if (callStore.state === ConnectionStatus.CONNECTING.code) {
      await replyCancelOrHangUp(false); // CANCEL
    }
  } finally {
    await closeCallWindow(connected ? CallLeaveReason.HANGUP : CallLeaveReason.CANCEL);
  }
}

/** 失败处理 */
async function failed() {
  await replyFailed();
  await closeCallWindow();
}

/** 处理收到的 call-loaded 事件 payload */
async function handleMessage(videoMessage: any) {
  if (!videoMessage || typeof videoMessage.type !== "number") return;
  const handlers: Record<number, () => Promise<void>> = {
    [CallType.RTC_START_VIDEO_CALL.code]: async () => {
      // B 收到 A 的通话请求：加入同一房间（本地小窗、远端主窗），再回接受
      callStore.friendInfo.id = videoMessage.data.fromId ?? callStore.friendInfo.id;

      if (!mediaStarted) {
        mediaStarted = true;
        await connectMedia(smallVideoRef.value, mainVideoRef.value);
      }
      await accept();

      callStore.state = ConnectionStatus.CONNECTED.code;
      callEstablished.value = true;
      startTimer();
    },
    [CallType.RTC_ACCEPT.code]: async () => {
      // A 收到 B 的接受：媒体已在发起时连接（本地小窗、远端主窗），对端就位后刷新订阅
      callStore.friendInfo.id = videoMessage.data.fromId ?? callStore.friendInfo.id;
      syncRoster();
      callStore.state = ConnectionStatus.CONNECTED.code;
      callEstablished.value = true;
      startTimer();
    },
    [CallType.RTC_REJECT.code]: async () => {
      // 我是主叫，对方拒接：带 reject 离开，会话里留下"对方已拒绝"
      callStore.state = ConnectionStatus.CONNECTION_REFUSED.code;
      await closeCallWindow(CallLeaveReason.REJECT);
    },
    [CallType.RTC_FAILED.code]: async () => {
      callStore.state = ConnectionStatus.ERROR.code;
      await failed();
    },
    [CallType.RTC_CANCEL.code]: async () => {
      // 我是被叫，对方在我接听前取消了
      callStore.state = ConnectionStatus.CANCELLED.code;
      await closeCallWindow(CallLeaveReason.CANCEL);
    },
    [CallType.RTC_HANGUP.code]: async () => {
      callStore.state = ConnectionStatus.CONNECTION_LOST.code;
      await closeCallWindow();
    }
  };
  const handler = handlers[videoMessage.type];
  if (handler) {
    await handler();
  }
}

/** 控制摄像头 听筒 麦克风  */
function toggleCamera() {
  cameraEnabled.value = !cameraEnabled.value;
  void rtcProvider?.setCameraEnabled(cameraEnabled.value).catch(err => log.warn("call", "切换摄像头失败", err));
}

function toggleMicrophone() {
  microphoneEnabled.value = !microphoneEnabled.value;
  void rtcProvider?.setMicEnabled(microphoneEnabled.value).catch(err => log.warn("call", "切换麦克风失败", err));
}

/** 扬声器：本地静音远端画面的音频输出（不影响对端）。 */
function toggleSpeaker() {
  speakerEnabled.value = !speakerEnabled.value;
  if (mainVideoRef.value) {
    mainVideoRef.value.muted = !speakerEnabled.value;
  }
}

/** init: 注册监听并发送 call-ready */
onMounted(async () => {
  // 注册两个监听（call-loadeds 由主窗口发起用来触发推流并发送 call 请求）
  try {
    unlistenCallLoadeds = await listen("call-loadeds", async () => {
      // 进入连接流程（A 发起）：先加入房间连接媒体（本地小窗、远端主窗），再向对端发起
      callStore.state = ConnectionStatus.CONNECTING.code;

      if (!mediaStarted) {
        mediaStarted = true;
        await connectMedia(smallVideoRef.value, mainVideoRef.value);
      }
      await call();
    });

    unlistenCallLoaded = await listen("call-loaded", async e => {
      // 处理接收消息
      await handleMessage(e.payload);
    });

    // 标记窗口已准备好（主窗口会等待这个事件）
    // 使用 nextTick 确保 DOM 元素已挂载
    await nextTick();

    emit("call-ready", { label: StoresEnum.CALL });
  } catch (err) {
    log.error("call", "注册通话事件监听失败", err);
  }
});

/** 清理监听与资源 */
onBeforeUnmount(async () => {
  try {
    if (unlistenCallLoadeds) {
      await unlistenCallLoadeds();
      unlistenCallLoadeds = null;
    }
    if (unlistenCallLoaded) {
      await unlistenCallLoaded();
      unlistenCallLoaded = null;
    }
  } catch (err) {
    log.warn("call", "取消事件监听失败", err);
  }

  // 停止计时器并释放媒体
  stopTimer();
  try {
    rtcProvider?.disconnect();
  } catch (err) {
    /* noop */
  } finally {
    rtcProvider = null;
  }
  try {
    meetSocket?.close();
    meetSocket = null;
  } catch {
    meetSocket = null;
  }
});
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

        /* ========== 斜线样式（当 with-slash class 存在时显示） ========== */
        // &.with-slash::after {
        //   /* 用伪元素绘制一条穿过图标的斜线 */
        //   content: "";
        //   position: absolute;
        //   left: 50%;
        //   top: 50%;
        //   /* 线的长度、粗细可调整；这里使用长度为 90% 的对角线 */
        //   width: 2px;
        //   height: 50%;
        //   /* 旋转成斜线（-45deg 或 45deg 可选） */
        //   transform: translate(-50%, -50%) rotate(30deg);
        //   transform-origin: center;
        //   /* 颜色与透明度（可按主题调整） */
        //   background: rgba(255, 255, 255, 0.9);
        //   /* 不影响点击事件 */
        //   pointer-events: none;
        //   border-radius: 2px;
        //   box-shadow: 0 1px 0 rgba(0, 0, 0, 0.15);
        //   /* 轻微内缩避免挤边 */
        //   margin: 0 2px;
        // }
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
