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
import { resolveDeviceType } from "@/utils/deviceType";
import { ElMessage } from "element-plus";
import Avatar from "@/components/Avatar/index.vue";
import System from "@/components/System/index.vue";
import { CallLeaveReason, CallMediaType, CallResult, CallSessionState, CallType, ConnectionStatus, MessageContentType, MessageType, StoresEnum, type CallLeaveReasonValue, type CallStateFrame } from "@/constants";
import { AudioEnum, useAudioPlayer } from "@/hooks/useAudioPlayer";
import { useSettingStore } from "@/store/modules/setting";
import { useSystemClose } from "@/hooks/useSystem";
import { useWsClient } from "@/netcore/useWsClient";
import { useCallStore } from "@/store/modules/call";
import { useUserStore } from "@/store/modules/user";
import { buildSignalingUrl } from "@/views/call/services/signaling";
import { resolveP2PEndAction } from "@/views/call/services/callTermination";
import { buildP2PRoomId, createRtcProvider, type MediaSession, type RtcProvider } from "@/views/call/services/rtc";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { storage } from "@/utils/Storage";

const callStore = useCallStore();
const userStore = useUserStore();
const log = useLogger();
// 通话信令走 WS 上行（与消息链路一致，不再用 HTTP）。通话窗口共用主进程 Rust netcore 连接，
// send 只是 invoke 命令、路由到同一条连接，无需本窗口自建 WS。
const { send: wsSend } = useWsClient();
const { currPlatform } = useSystemClose();
const isMacPlatform = computed(() => currPlatform === "macos" || currPlatform === "ios");

/** refs & state */
// 媒体后端（LiveKit，连接时由下发的 mediaSession 提供参数）
let rtcProvider: RtcProvider | null = null;
const smallVideoRef = ref<HTMLVideoElement | null>(null);
const mainVideoRef = ref<HTMLVideoElement | null>(null);

const isMainSmallSwapped = ref(false);
const callEstablished = ref(false);

/**
 * 接通前的阶段文案（对齐主流 IM）：呼叫中 → 对方振铃中（RINGING 帧驱动）→ 接通中。
 * 接通后模板切回通话时长。
 */
type CallPhase = "calling" | "ringing" | "connecting" | "connected";
const callPhase = ref<CallPhase>("calling");
const phaseText = computed(() => {
  switch (callPhase.value) {
    case "ringing": return "对方振铃中…";
    case "connecting": return "接通中…";
    case "connected": return "";
    default: return "正在呼叫…";
  }
});

/** 主叫回铃音：呼叫/振铃期间循环播放，对方接受（ESTABLISHING）或任何收尾即停。 */
const { playLoop: playRingback, stopLoop: stopRingback } = useAudioPlayer();
let ringbackOn = false;

function startRingback() {
  if (ringbackOn) return;
  try {
    if (useSettingStore().notification.media) {
      playRingback(AudioEnum.ONCALL_ALERT);
      ringbackOn = true;
    }
  } catch (err) {
    log.debug("call", "回铃音播放失败(忽略)", err);
  }
}

function stopRingbackSafe() {
  if (!ringbackOn) return;
  ringbackOn = false;
  try {
    stopRingback(AudioEnum.ONCALL_ALERT);
  } catch {
    /* noop */
  }
}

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
let unlistenCloseRequested: UnlistenFn | null = null;

/** 防重入 / 状态锁 */
let mediaStarted = false;
let hasStartedTimer = false;
let meetSocket: WebSocket | null = null;
let mediaConnecting: Promise<boolean> | null = null;
/** 所有收尾入口共享同一个 Promise，防止 ENDED、媒体离开和按钮挂断并发重复销毁。 */
let closePromise: Promise<void> | null = null;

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

/** 发送一条通话信令（WS 上行 VIDEO_MESSAGE(1002)，与 mobile / 消息链路一致）。
 *
 * 信封 `{ code:1002, requestId, deviceType, data:<payload> }`，服务端解码 data 为 IMVideoMessage，
 * 与原 HTTP `/media/video` 归到同一 `messageService.sendVideoMessage`。尽力而为，可靠性由状态机的
 * 振铃/接通超时兜底（不等业务 ACK）。但必须等 Rust 原生出站队列确认入队后才能销毁
 * 通话子窗口，否则挂断按钮会与 WebView destroy 竞态，偶发丢失 HANGUP/CANCEL。
 */
async function sendCallMessage(payload: any) {
  await wsSend({
    code: MessageType.VIDEO_MESSAGE.code,
    requestId: String(payload?.messageTempId ?? `call-${payload?.type}-${Date.now()}`),
    deviceType: resolveDeviceType(),
    data: payload
  });
}

/** 自己的真实 userId。通话窗是独立 Tauri 窗口、其 userStore 未 hydrate（userId 为空），
 *  直接用会把房间号/ fromId 算成 `p2p--<对端>`（两端各算各的、进不到同一房间 → peak=1、没画面）。
 *  真实 id 优先取本窗口已水合状态，其次取登录持久化，最后才回退通话快照。 */
function selfUserId(): string {
  return String(userStore.userId || storage.get<string>("userId", "") || callStore.selfInfo?.userId || "");
}

/** 1:1 确定性房间号（与后端 p2pRoomId 同口径）。 */
function currentRoomId() {
  return buildP2PRoomId(selfUserId(), callStore.friendInfo.id);
}

/**
 * 连接媒体：连 im-live /live 加入 P2P 房间，收到 mediaSession 后连 LiveKit
 * （订阅由 SDK 自动托管）。1:1 与多人共用同一套 provider。
 */
function connectMedia(localVideo?: HTMLVideoElement | null, remoteVideo?: HTMLVideoElement | null) {
  if (rtcProvider) {
    return Promise.resolve(true);
  }
  if (mediaConnecting) {
    return mediaConnecting;
  }
  mediaConnecting = new Promise<boolean>(resolve => {
    let settled = false;
    const settle = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const self = selfUserId();
    const peer = String(callStore.friendInfo.id ?? "");
    if (!self || !peer) {
      log.warn("call", "通话双方身份不完整，取消连接媒体服务", { self, peer });
      settle(false);
      return;
    }
    const roomId = currentRoomId();

    const attachRemote = (stream: MediaStream) => {
      if (remoteVideo) {
        remoteVideo.srcObject = stream;
        void safePlayVideo(remoteVideo);
      }
    };

    // 媒体接通超时（与 lucky-mobile 对齐：15s）
    window.setTimeout(() => settle(false), 15000);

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
          const userInfo = callStore.selfInfo ?? userStore.userInfo ?? {};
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
          // 对端加入 → 驱动「已接通」状态
          if (msg?.type === "join" || msg?.type === "update") {
            // 房间里出现对端（非自己）= 真正接通。以房间事件为准，比单条 RTC_ACCEPT 更可靠
            // （抗消息丢失/乱序），与 lucky-mobile 的 participants 驱动一致。
            const roster: string[] = Array.isArray(msg?.userIds) ? msg.userIds.map(String) : [];
            const joinerId = String(msg?.userId ?? msg?.user?.userId ?? "");
            const peerPresent = roster.some(id => id && id !== self) || (joinerId !== "" && joinerId !== self);
            if (peerPresent) markConnected();
            return;
          }
          if (msg?.type === "leave") {
            // 私聊房间只有两人：任意一方离房即代表本通话结束。旧逻辑只改状态、不收尾，
            // 对端窗口和 LiveKit 连接会继续存活，表现为“对方挂了但我这里没挂断”。
            callStore.state = ConnectionStatus.CONNECTION_LOST.code;
            await closeCallWindow(CallLeaveReason.HANGUP);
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
              void closeCallWindow(CallLeaveReason.HANGUP);
            });
            await provider.connect(msg.mediaSession as MediaSession, { localVideo, video: cameraEnabled.value });
            provider.attachLocalVideo(localVideo);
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

/**
 * 通话发起方 userId（记录视角）。主叫=自己；被叫回接受/拒绝时须回填**原主叫**，
 * 否则对端把「已取消/未接」渲染成错误视角。与 lucky-mobile 的 initiatorId 语义一致。
 */
let callInitiatorId = "";

/**
 * 构建通话信令载荷——与 lucky-mobile `_buildCallSignal` **逐字段对齐**。
 *
 * 后端 `VideoMessageSendDto.message` 带 `@Valid`，级联校验 IMessage 的
 * messageTempId/messageContentType/messageTime/messageBody（均必填）；此前 client 只发
 * `{fromId,toId,roomId,type}`，字段不全导致后端处理与 mobile 不一致 → 跨端信令对不上
 * （状态错乱/接不上/挂断不同步）。这里补齐全套，两端上行结构一致。
 */
function buildCallPayload(type: number, opts?: { callResult?: number }) {
  const now = Date.now();
  const fromId = selfUserId();
  return {
    fromId,
    toId: String(callStore.friendInfo.id),
    roomId: currentRoomId(),
    type,
    messageType: MessageType.VIDEO_MESSAGE.code,
    messageContentType: MessageContentType.CALL_RECORD.code,
    messageTempId: `call-${type}-${now}-${fromId}`,
    messageTime: now,
    messageBody: {
      callMediaType: CallMediaType.VIDEO.code,
      initiatorId: callInitiatorId || fromId,
      ...(opts?.callResult != null ? { callResult: opts.callResult } : {})
    }
  };
}

/** 发起（A -> B） */
async function call() {
  callInitiatorId = selfUserId(); // 主叫是自己
  await sendCallMessage(buildCallPayload(CallType.RTC_START_VIDEO_CALL.code));
}

/** 接受（B -> A） */
async function accept() {
  await sendCallMessage(buildCallPayload(CallType.RTC_ACCEPT.code));
}

async function replyFailed() {
  await sendCallMessage(buildCallPayload(CallType.RTC_FAILED.code, { callResult: CallResult.NO_ANSWER.code }));
}

async function replyCancelOrHangUp(isHangup = false, resultOverride?: number) {
  const type = isHangup ? CallType.RTC_HANGUP.code : CallType.RTC_CANCEL.code;
  const callResult =
    resultOverride ?? (isHangup ? CallResult.COMPLETED.code : CallResult.CANCELED.code);
  await sendCallMessage(buildCallPayload(type, { callResult }));
}

/**
 * 振铃超时（与 lucky-mobile 对齐：35s）。
 *
 * 主叫发起后若对方一直不接，原来会永远停在"呼叫中"。这里超时未接通即按「取消」收尾，
 * 避免挂死。接通（CONNECTED）时会清除本定时器；所有关闭路径都经 closeCallWindow 一并清除。
 */
const RING_TIMEOUT_MS = 35000;
const CONNECT_TIMEOUT_MS = 15000;
let ringTimer: number | null = null;
let connectTimer: number | null = null;

/**
 * 阶段2 权威模式：收到首帧 call.state 即认定服务端接管了呼叫超时（振铃 35s / 接通 15s
 * 都由 im-live 统一裁决并下发 ENDED），本地两个定时器随即撤销；只留一个「长时间收不到
 * 任何帧」的看门狗兜底 UI（不发任何意图——真相在服务端，本地只负责别挂死）。
 */
let serverAuthoritative = false;
const STATE_WATCHDOG_MS = 45000;
const STATE_SYNC_GRACE_MS = 8000;
let stateWatchdog: number | null = null;
/** 看门狗两段式自救：首次到期先发 STATE_SYNC 拉权威快照（断线重连丢帧的自救），宽限后仍无帧才收尾。 */
let stateSyncTried = false;
/** call.state 乱序防护游标（seq 按 callId 单调，换 callId 重置）。 */
let stateFrameCallId = "";
let stateFrameSeq = 0;

function clearStateWatchdog() {
  if (stateWatchdog !== null) {
    clearTimeout(stateWatchdog);
    stateWatchdog = null;
  }
}

function armStateWatchdog(delayMs: number = STATE_WATCHDOG_MS) {
  clearStateWatchdog();
  stateWatchdog = window.setTimeout(async () => {
    stateWatchdog = null;
    if (callStore.state === ConnectionStatus.CONNECTED.code) return;
    if (!stateSyncTried) {
      // 第一段：向服务端要一次权威快照（重发不递增 seq，客户端游标天然幂等）
      stateSyncTried = true;
      log.warn("call", "权威状态帧长时间未更新，请求 STATE_SYNC 自救");
      await sendCallMessage(buildCallPayload(CallType.RTC_STATE_SYNC.code));
      armStateWatchdog(STATE_SYNC_GRACE_MS);
      return;
    }
    log.warn("call", "STATE_SYNC 后仍无帧，本地兜底关闭通话窗口");
    callStore.state = ConnectionStatus.ERROR.code;
    await closeCallWindow(CallLeaveReason.CANCEL);
  }, delayMs);
}

function clearRingTimer() {
  if (ringTimer !== null) {
    clearTimeout(ringTimer);
    ringTimer = null;
  }
}

function clearConnectTimer() {
  if (connectTimer !== null) {
    clearTimeout(connectTimer);
    connectTimer = null;
  }
}

function armRingTimer() {
  if (serverAuthoritative) return; // 超时归服务端裁决，本地不再武装
  clearRingTimer();
  ringTimer = window.setTimeout(async () => {
    ringTimer = null;
    if (callStore.state === ConnectionStatus.CONNECTED.code) return;
    log.info("call", "振铃超时，对方无应答，自动取消");
    try {
      await replyCancelOrHangUp(false, CallResult.NO_ANSWER.code); // RTC_CANCEL + 无应答
    } finally {
      await closeCallWindow(CallLeaveReason.CANCEL);
    }
  }, RING_TIMEOUT_MS);
}

/**
 * 进入「接通中」：对方已接受、等待房间媒体就绪。撤销振铃超时、启动接通超时。
 * 与 lucky-mobile 状态机一致（accept → connecting）。
 */
function markConnecting() {
  clearRingTimer();
  stopRingbackSafe();
  if (callStore.state === ConnectionStatus.CONNECTED.code) return;
  callPhase.value = "connecting";
  clearConnectTimer();
  if (serverAuthoritative) return; // 超时归服务端裁决，本地不再武装接通定时器
  connectTimer = window.setTimeout(async () => {
    connectTimer = null;
    if (callStore.state === ConnectionStatus.CONNECTED.code) return;
    log.warn("call", "接通超时，媒体未就绪，结束通话");
    callStore.state = ConnectionStatus.ERROR.code;
    await failed();
  }, CONNECT_TIMEOUT_MS);
}

/**
 * 标记「已接通」（幂等）。
 *
 * 与 lucky-mobile 一致：接通以**房间里出现对端**为准。已是 CONNECTED 则直接返回，
 * 不重复启动计时器。清除振铃/接通两个超时。
 */
function markConnected() {
  clearRingTimer();
  clearConnectTimer();
  stopRingbackSafe();
  if (callStore.state === ConnectionStatus.CONNECTED.code) return;
  callStore.state = ConnectionStatus.CONNECTED.code;
  callPhase.value = "connected";
  callEstablished.value = true;
  startTimer();
}

/**
 * 关闭本地资源并退出窗口。
 *
 * reason 会随 leave 报文带给 im-live：通话记录气泡靠它区分"已取消"（主叫放弃）和"已拒绝"
 * （被叫拒接）——服务端只看得到"没人接就散了"，分不出是谁放弃的。
 */
async function closeCallWindow(reason: CallLeaveReasonValue = CallLeaveReason.HANGUP) {
  if (closePromise) return closePromise;
  closePromise = (async () => {
    clearRingTimer();
    clearConnectTimer();
    clearStateWatchdog();
    stopRingbackSafe();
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
        JSON.stringify({ type: "leave", roomId: currentRoomId(), userId: selfUserId(), reason })
      );
      meetSocket?.close();
      meetSocket = null;
    } catch {
      meetSocket = null;
    }
    try {
      // destroy 强杀：close() 是请求式（触发 close-requested 协商），异常场景会留下幽灵窗口；
      // 信令/媒体收尾在上面已完成，窗口没有理由不立刻消亡
      const w = await getCurrentWindow();
      await w.destroy();
    } catch (err) {
      log.warn("call", "销毁窗口失败", err);
    }
  })();
  return closePromise;
}

/** 挂断按钮：已接通=挂断，未接通=取消（两者在会话里留下的记录文案不同） */
async function handUp() {
  const connected = callEstablished.value || callStore.state === ConnectionStatus.CONNECTED.code;
  // 主叫在接通前是“取消”；被叫进入通话窗意味着已经接听，即使尚处 ESTABLISHING，
  // 也必须发双方均有权执行的 HANGUP。旧代码按 CONNECTING 一律发 CANCEL，后端会以
  // “仅主叫可取消”拒绝被叫，导致被叫本地关窗而主叫和房间继续存活。
  const action = resolveP2PEndAction({
    established: callEstablished.value,
    connected,
    initiatorId: callInitiatorId,
    selfId: selfUserId()
  });
  const cancelBeforeAnswered = action === "cancel";
  try {
    await replyCancelOrHangUp(!cancelBeforeAnswered);
  } catch (err) {
    // 本端仍应立即退出；媒体 leave 会作为第二条独立收敛路径结束服务端会话。
    log.warn("call", "挂断控制信令发送失败，继续执行本地离房", err);
  } finally {
    await closeCallWindow(cancelBeforeAnswered ? CallLeaveReason.CANCEL : CallLeaveReason.HANGUP);
  }
}

/** 失败处理 */
async function failed() {
  await replyFailed();
  await closeCallWindow();
}

/**
 * 应用服务端权威状态帧（阶段2）：本地状态是它的镜像。
 * ESTABLISHING 确保媒体在连，ACTIVE 即接通，ENDED 只收尾不再回发任何意图
 * （谁赢谁输已由状态机裁决，重复上报只会撞 ended 被拒）。
 */
async function applyCallState(frame: CallStateFrame) {
  // seq 可能以字符串到达（proto 链路 Long→string），主窗口已归一化；这里兜底再归一次
  if (frame) frame.seq = Number(frame.seq);
  if (!frame?.callId || !Number.isFinite(frame.seq) || frame.seq <= 0) return;
  // 帧归属：只镜像本窗口这通电话（roomId 由双方身份确定）。忙线即拒等场景主窗口
  // 可能误转外部通话的帧，别的通话的 ENDED 绝不能把本通话拆了。
  if (frame.roomId !== currentRoomId()) return;
  if (frame.callId === stateFrameCallId && frame.seq <= stateFrameSeq) return; // 旧帧丢弃
  if (frame.callId !== stateFrameCallId) {
    stateFrameCallId = frame.callId;
  }
  stateFrameSeq = frame.seq;

  if (!serverAuthoritative) {
    serverAuthoritative = true;
    clearRingTimer();
    clearConnectTimer();
  }
  stateSyncTried = false; // 有帧进来 = 链路活着，自救额度恢复

  // 通话中切到语音（任一方发起，帧为准）：关摄像头、切语音 UI；CDR/气泡随帧落语音口径
  if (frame.mediaType === "voice" && !voiceMode.value) {
    enterVoiceMode();
  }

  switch (frame.sessionState) {
    case CallSessionState.INVITING:
    case CallSessionState.RINGING:
      // 主叫视角：对方振铃中；超时收敛交服务端，本地只喂看门狗
      if (frame.sessionState === CallSessionState.RINGING && !callEstablished.value) {
        callPhase.value = "ringing";
      }
      armStateWatchdog();
      // 先收到 INVITING，证明服务端已经创建权威会话，再加入媒体房间。旧流程在发 701
      // 之前先 join；join 事件会因会话尚不存在而丢失，关闭窗口后还会留下 35 秒占线。
      if (!mediaStarted) {
        mediaStarted = true;
        const mediaReady = await connectMedia(smallVideoRef.value, mainVideoRef.value);
        if (!mediaReady) {
          ElMessage.error("无法连接媒体服务，请稍后重试");
          callStore.state = ConnectionStatus.ERROR.code;
          await failed();
          return;
        }
      }
      break;
    case CallSessionState.ESTABLISHING: {
      stopRingbackSafe(); // 对方已接，回铃音停
      if (!callEstablished.value) {
        callPhase.value = "connecting";
      }
      armStateWatchdog();
      if (!mediaStarted) {
        // 被叫以 ESTABLISHING 为媒体启动点；主叫若漏了前置帧也在这里补连。
        mediaStarted = true;
        const mediaReady = await connectMedia(smallVideoRef.value, mainVideoRef.value);
        if (!mediaReady) {
          callStore.state = ConnectionStatus.ERROR.code;
          await failed();
          return;
        }
      }
      if (callStore.state !== ConnectionStatus.CONNECTED.code) {
        callStore.state = ConnectionStatus.CONNECTING.code;
      }
      break;
    }
    case CallSessionState.ACTIVE:
      clearStateWatchdog();
      markConnected();
      break;
    case CallSessionState.ENDED: {
      clearStateWatchdog();
      // /live 的 leave 只是媒体面收尾；CDR/气泡口径已由状态机落定，reason 仅作观测
      const leaveReason: Record<number, CallLeaveReasonValue> = {
        [CallResult.COMPLETED.code]: CallLeaveReason.HANGUP,
        [CallResult.CANCELED.code]: CallLeaveReason.CANCEL,
        [CallResult.REJECTED.code]: CallLeaveReason.REJECT,
        [CallResult.NO_ANSWER.code]: CallLeaveReason.TIMEOUT,
        [CallResult.FAILED.code]: CallLeaveReason.HANGUP
      };
      await closeCallWindow(leaveReason[frame.endReason ?? -1] ?? CallLeaveReason.HANGUP);
      break;
    }
  }
}

/** 处理收到的 call-loaded 事件 payload */
async function handleMessage(videoMessage: any) {
  if (!videoMessage || typeof videoMessage.type !== "number") return;
  const handlers: Record<number, () => Promise<void>> = {
    [CallType.RTC_CALL_STATE.code]: async () => {
      await applyCallState(videoMessage.data as CallStateFrame);
    },
    // 语音(700)来电与视频同一接听流程（桌面端统一按视频 UI 渲染）
    [CallType.RTC_START_AUDIO_CALL.code]: async () => {
      await handlers[CallType.RTC_START_VIDEO_CALL.code]();
    },
    [CallType.RTC_START_VIDEO_CALL.code]: async () => {
      // B 收到 A 的通话请求：先回接受，再加入媒体房间。这样服务端先进入
      // ESTABLISHING，不会出现媒体已进房但控制面仍停在 INVITING 的倒挂状态。
      callStore.friendInfo.id = videoMessage.data.fromId ?? callStore.friendInfo.id;
      callInitiatorId = String(callStore.friendInfo.id); // 被叫：原主叫是对方

      await accept();
      markConnecting();

      if (!mediaStarted) {
        mediaStarted = true;
        const mediaReady = await connectMedia(smallVideoRef.value, mainVideoRef.value);
        if (!mediaReady) {
          ElMessage.error("无法连接媒体服务，请稍后重试");
          callStore.state = ConnectionStatus.ERROR.code;
          await failed();
          return;
        }
      }
    },
    [CallType.RTC_ACCEPT.code]: async () => {
      // 旧 relay 兼容路径：若没有 call.state 帧启动媒体，在收到 ACCEPT 后补连。
      callStore.friendInfo.id = videoMessage.data.fromId ?? callStore.friendInfo.id;
      markConnecting();
      if (!mediaStarted) {
        mediaStarted = true;
        const mediaReady = await connectMedia(smallVideoRef.value, mainVideoRef.value);
        if (!mediaReady) {
          ElMessage.error("无法连接媒体服务，请稍后重试");
          callStore.state = ConnectionStatus.ERROR.code;
          await failed();
        }
      }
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

/** 语音模式（对齐微信「切到语音」）：本地关摄像头 + 头像 UI；由权威帧驱动（enterVoiceMode）。 */
const voiceMode = ref(false);

function enterVoiceMode() {
  voiceMode.value = true;
  if (cameraEnabled.value) {
    cameraEnabled.value = false;
    void rtcProvider?.setCameraEnabled(false).catch(err => log.warn("call", "语音模式关摄像头失败", err));
  }
}

/** 发起「切到语音」（712）：只发意图，本地状态等权威帧统一切换（对端同步降级）。 */
async function switchToVoice() {
  if (voiceMode.value) return;
  await sendCallMessage(buildCallPayload(CallType.RTC_SWITCH_TO_VOICE.code));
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
      // A 发起：先发 701 创建权威会话；收到 INVITING 后 applyCallState 再启动媒体。
      // 这保证控制面先于媒体面，避免 join 事件落在会话创建之前。
      callStore.state = ConnectionStatus.CONNECTING.code;
      await call();
      // 主叫回铃音（对方接受或收尾即停）；发起后启动振铃超时兜底（权威模式下首帧会撤掉）
      startRingback();
      armRingTimer();
    });

    unlistenCallLoaded = await listen("call-loaded", async e => {
      // 处理接收消息
      await handleMessage(e.payload);
    });

    // 原生红点关闭 = 挂断：拦下请求、走与「挂断按钮」同一条控制链路（先上报意图再 destroy）。
    // 程序侧收尾一律 destroy（不触发 close-requested），此处不会重入，无需防重标志。
    unlistenCloseRequested = await getCurrentWindow().onCloseRequested(async event => {
      event.preventDefault();
      await handUp();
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
    if (unlistenCloseRequested) {
      await unlistenCloseRequested();
      unlistenCloseRequested = null;
    }
  } catch (err) {
    log.warn("call", "取消事件监听失败", err);
  }

  // 停止计时器并释放媒体
  clearRingTimer();
  clearConnectTimer();
  clearStateWatchdog();
  stopRingbackSafe();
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
