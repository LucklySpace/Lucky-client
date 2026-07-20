import { resolveDeviceType } from "@/utils/deviceType";
import { ElMessage } from "element-plus";
import { CallLeaveReason, CallMediaType, CallResult, CallSessionState, CallType, ConnectionStatus, MessageContentType, MessageType, StoresEnum, type CallLeaveReasonValue, type CallStateFrame } from "@/constants";
import { AudioEnum, useAudioPlayer } from "@/hooks/useAudioPlayer";
import { useSettingStore } from "@/store/modules/setting";
import { useSystemClose } from "@/hooks/useSystem";
import { useWsClient } from "@/netcore/useWsClient";
import { useCallStore } from "@/store/modules/call";
import { useUserStore } from "@/store/modules/user";
import { resolveP2PEndAction } from "@/views/call/services/callTermination";
import { buildP2PRoomId, type RtcConnectionState } from "@/views/call/services/rtc";
import { LiveKitRoomClient } from "@/views/call/services/LiveKitRoom";
import { MeetRoomClient } from "@/views/call/services/meetRoom";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { storage } from "@/utils/Storage";

/**
 * 1:1 视频通话窗口的全部逻辑：信令上行 + /live 媒体 + 权威帧镜像 + 控制/收尾。
 * single.vue 只剩模板与样式，逻辑收拢在此，与群通话（group.vue + useMeeting）对称。
 * 返回值即模板绑定项（含 mainVideoRef/smallVideoRef 两个模板 ref）。
 */
export function useSingleCall() {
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
  let rtcClient: LiveKitRoomClient | null = null;
  const smallVideoRef = ref<HTMLVideoElement | null>(null);
  const mainVideoRef = ref<HTMLVideoElement | null>(null);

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
  const { playLoop, stopLoop, play: playAlert } = useAudioPlayer();
  let ringbackOn = false;

  function startRingback() {
    if (ringbackOn) return;
    try {
      if (useSettingStore().notification.media) {
        playLoop(AudioEnum.RINGBACK_ALERT);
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
      stopLoop(AudioEnum.RINGBACK_ALERT);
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
  /** im-live /live 房间信令客户端（1:1：无心跳、无重连；线协议与多人共用 MeetRoomClient）。 */
  let meetClient: MeetRoomClient | null = null;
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
  }

  /**
   * 上行一条通话信令（WS VIDEO_MESSAGE(1002)，与 mobile 一致）。尽力而为，可靠性由状态机超时兜底。
   * 必须 await：等 Rust 出站队列确认入队再销毁窗口，否则挂断会与 WebView destroy 竞态丢 HANGUP/CANCEL。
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
    if (rtcClient) {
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

      // 房间里出现对端（非自己）= 真正接通。以房间事件为准，比单条 RTC_ACCEPT 更可靠
      // （抗消息丢失/乱序），与 lucky-mobile 的 participants 驱动一致。join 与 update 同处理。
      const markConnectedIfPeerPresent = (msg: any) => {
        const roster: string[] = Array.isArray(msg?.userIds) ? msg.userIds.map(String) : [];
        const joinerId = String(msg?.userId ?? msg?.user?.userId ?? "");
        const peerPresent = roster.some(id => id && id !== self) || (joinerId !== "" && joinerId !== self);
        if (peerPresent) markConnected();
      };

      // /live 房间信令统一走 MeetRoomClient（与多人通话共用一份线协议实现）。
      meetClient = new MeetRoomClient({
        getAccess: () => userStore.getAccess(),
        roomId,
        identity: () => self,
        profile: () => {
          const userInfo = callStore.selfInfo ?? userStore.userInfo ?? {};
          return {
            userId: self,
            name: userInfo.name,
            avatar: userInfo.avatar,
            muted: !microphoneEnabled.value,
            cameraOn: cameraEnabled.value,
            role: "participant"
          };
        },
        // 决定通话记录气泡显示摄像机还是听筒（目前 1:1 只有视频通话）
        mediaType: "video",
        handlers: {
          onJoin: markConnectedIfPeerPresent,
          onUpdate: markConnectedIfPeerPresent,
          onLeave: async () => {
            // 私聊房间只有两人：任意一方离房即代表本通话结束。旧逻辑只改状态、不收尾，
            // 对端窗口和 LiveKit 连接会继续存活，表现为“对方挂了但我这里没挂断”。
            callStore.state = ConnectionStatus.CONNECTION_LOST.code;
            await closeCallWindow(CallLeaveReason.HANGUP);
          },
          onMediaSession: async session => {
            if (rtcClient) return; // 媒体只连一次
            try {
              const client = new LiveKitRoomClient();
              rtcClient = client;
              await client.connect(session, {
                localVideo,
                video: cameraEnabled.value,
                onRemoteStream: (_identity, stream) => attachRemote(stream),
                onParticipantLeft: () => {
                  callStore.state = ConnectionStatus.CONNECTION_LOST.code;
                  void closeCallWindow(CallLeaveReason.HANGUP);
                },
                onConnectionState: handleMediaConnectionState
              });
              client.attachLocalVideo(localVideo);
              settle(true);
            } catch (err) {
              log.error("call", "连接媒体后端失败", err);
              settle(false);
            }
          },
          // 传输层错误（缺 token / socket 故障）：媒体连不上即失败；单条脏帧走 onParseError 不致命
          onError: err => {
            log.warn("call", "meet socket 错误", err);
            settle(false);
          },
          onParseError: err => log.debug("call", "解析 /live 消息失败（忽略）", err)
        }
      });
      void meetClient.connect().then(ok => {
        if (!ok) {
          log.warn("call", "缺少登录令牌或无法连接信令服务");
          settle(false);
        }
      });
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
   * 呼叫超时看门狗——权威模式下唯一的本地兜底。
   *
   * 振铃(35s)/接通(15s)超时都由 im-live 统一裁决并下发 ENDED（正常无应答走服务端 ENDED 帧），
   * 本地不再各设定时器；只留这一个「长时间收不到任何权威帧」的看门狗防挂死：先发 STATE_SYNC
   * 拉快照自救（断线重连丢帧的自救），宽限后仍无帧才收尾。不回发任何意图——真相在服务端。
   */
  const STATE_WATCHDOG_MS = 45000;
  const STATE_SYNC_GRACE_MS = 8000;
  let stateWatchdog: number | null = null;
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

  /** 标记「已接通」（幂等）：以权威帧 ACTIVE 为准，清看门狗、停回铃、起计时、播接通音。 */
  function markConnected() {
    clearStateWatchdog();
    stopRingbackSafe();
    if (callStore.state === ConnectionStatus.CONNECTED.code) return;
    callStore.state = ConnectionStatus.CONNECTED.code;
    callPhase.value = "connected";
    callEstablished.value = true;
    playAlert(AudioEnum.CONNECTED_ALERT); // 接通提示音（双方，通话窗仍在）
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
      clearStateWatchdog();
      stopRingbackSafe();
      try { stopLoop(AudioEnum.HOLD_ALERT); } catch { /* noop */ }
      callStore.state = ConnectionStatus.CANCELLED.code;
      try {
        rtcClient?.disconnect();
      } catch (err) {
        log.warn("call", "关闭媒体连接失败", err);
      } finally {
        rtcClient = null;
      }
      stopTimer();
      try {
        // 先发 leave（reason 供 im-live 落通话记录气泡口径），再关连接
        meetClient?.send({ type: "leave", roomId: currentRoomId(), userId: selfUserId(), reason });
        meetClient?.close();
        meetClient = null;
      } catch {
        meetClient = null;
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

  /** 首次加入媒体房间（幂等）。返回 false=连接失败，调用方负责收尾（failMedia）。 */
  async function ensureMediaStarted(): Promise<boolean> {
    if (mediaStarted) return true;
    mediaStarted = true;
    return connectMedia(smallVideoRef.value, mainVideoRef.value);
  }

  /** 媒体连接失败收尾：置 ERROR 并按失败结束通话。 */
  async function failMedia() {
    callStore.state = ConnectionStatus.ERROR.code;
    await failed();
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
        // 回铃音只在收到服务端首个 INVITING/RINGING 帧时起（对方确实在被邀请/振铃），而非拨出瞬间——
        // 否则后端无响应时会空响到看门狗超时。仅主叫、未接通时循环，ESTABLISHING/收尾即停。
        if (!callEstablished.value && callInitiatorId === selfUserId()) {
          startRingback();
        }
        armStateWatchdog();
        // 先收到 INVITING，证明服务端已经创建权威会话，再加入媒体房间。旧流程在发 701
        // 之前先 join；join 事件会因会话尚不存在而丢失，关闭窗口后还会留下 35 秒占线。
        if (!(await ensureMediaStarted())) {
          ElMessage.error("无法连接媒体服务，请稍后重试");
          await failMedia();
          return;
        }
        break;
      case CallSessionState.ESTABLISHING: {
        stopRingbackSafe(); // 对方已接，回铃音停
        if (!callEstablished.value) {
          callPhase.value = "connecting";
        }
        armStateWatchdog();
        // 被叫以 ESTABLISHING 为媒体启动点；主叫若漏了前置帧也在这里补连。
        if (!(await ensureMediaStarted())) {
          await failMedia();
          return;
        }
        if (callStore.state !== ConnectionStatus.CONNECTED.code) {
          callStore.state = ConnectionStatus.CONNECTING.code;
        }
        break;
      }
      case CallSessionState.ACTIVE:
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

  /**
   * 处理主窗口转发进来的 call-loaded 事件。
   *
   * 权威模式下只有两类：710 权威帧（驱动全部状态），以及被叫点「接听」时主窗口发来的 701
   * （触发本窗口回 702 并连媒体）。旧 relay 的 702-706 下行在权威模式不再下发，故不再处理。
   */
  async function handleMessage(videoMessage: any) {
    if (!videoMessage || typeof videoMessage.type !== "number") return;
    if (videoMessage.type === CallType.RTC_CALL_STATE.code) {
      await applyCallState(videoMessage.data as CallStateFrame);
      return;
    }
    if (videoMessage.type === CallType.RTC_START_VIDEO_CALL.code) {
      // 被叫接听：先回 702 让服务端进入 ESTABLISHING（控制面先于媒体面，避免媒体已进房而
      // 控制面仍停在 INVITING 的倒挂），再加入媒体房间；此后 UI 全由权威帧驱动。
      callStore.friendInfo.id = videoMessage.data.fromId ?? callStore.friendInfo.id;
      callInitiatorId = String(callStore.friendInfo.id); // 被叫：原主叫是对方
      callPhase.value = "connecting";
      stopRingbackSafe();
      await accept();
      if (!(await ensureMediaStarted())) {
        ElMessage.error("无法连接媒体服务，请稍后重试");
        await failMedia();
      }
    }
  }

  /** 语音模式（对齐微信「切到语音」）：本地关摄像头 + 头像 UI；由权威帧驱动（enterVoiceMode）。 */
  const voiceMode = ref(false);

  function enterVoiceMode() {
    voiceMode.value = true;
    if (cameraEnabled.value) {
      cameraEnabled.value = false;
      void rtcClient?.setCameraEnabled(false).catch(err => log.warn("call", "语音模式关摄像头失败", err));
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
    void rtcClient?.setCameraEnabled(cameraEnabled.value).catch(err => log.warn("call", "切换摄像头失败", err));
  }

  function toggleMicrophone() {
    microphoneEnabled.value = !microphoneEnabled.value;
    void rtcClient?.setMicEnabled(microphoneEnabled.value).catch(err => log.warn("call", "切换麦克风失败", err));
  }

  /** 扬声器：本地静音远端画面的音频输出（不影响对端）。 */
  function toggleSpeaker() {
    speakerEnabled.value = !speakerEnabled.value;
    if (mainVideoRef.value) {
      mainVideoRef.value.muted = !speakerEnabled.value;
    }
  }

  /** LiveKit 网络抖动：reconnecting 时提示「网络异常」并播提示音，恢复(connected)即复位。 */
  let networkAlerted = false;
  function handleMediaConnectionState(state: RtcConnectionState) {
    if (state === "reconnecting" && !networkAlerted) {
      networkAlerted = true;
      playAlert(AudioEnum.NETWORK_ALERT);
      ElMessage.warning("网络异常，正在重连…");
    } else if (state === "connected") {
      networkAlerted = false;
    }
  }

  /**
   * 通话保持（客户端本地）：静音本端音视频 + 循环播放保持音，恢复时还原并播恢复音。
   * 说明：当前无 hold 协议，**不通知对端**——对端仅表现为你静音/无画面。将来加信令可让对端显示「对方保持中」。
   */
  const onHold = ref(false);
  let micBeforeHold = true;
  let camBeforeHold = true;
  function toggleHold() {
    if (!callEstablished.value) return;
    if (!onHold.value) {
      onHold.value = true;
      micBeforeHold = microphoneEnabled.value;
      camBeforeHold = cameraEnabled.value;
      if (microphoneEnabled.value) toggleMicrophone();
      if (!voiceMode.value && cameraEnabled.value) toggleCamera();
      try {
        playLoop(AudioEnum.HOLD_ALERT);
      } catch {
        /* noop */
      }
    } else {
      onHold.value = false;
      try {
        stopLoop(AudioEnum.HOLD_ALERT);
      } catch {
        /* noop */
      }
      if (micBeforeHold && !microphoneEnabled.value) toggleMicrophone();
      if (!voiceMode.value && camBeforeHold && !cameraEnabled.value) toggleCamera();
      playAlert(AudioEnum.RESUME_ALERT);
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
        // 回铃音改由首个 INVITING/RINGING 权威帧触发（见 applyCallState），不在拨出瞬间起。
        armStateWatchdog();  // 兜底：服务端一直无帧则自救/收尾（振铃/接通定时器已并入看门狗）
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
    clearStateWatchdog();
    stopRingbackSafe();
    try { stopLoop(AudioEnum.HOLD_ALERT); } catch { /* noop */ }
    stopTimer();
    try {
      rtcClient?.disconnect();
    } catch (err) {
      /* noop */
    } finally {
      rtcClient = null;
    }
    try {
      meetClient?.close();
      meetClient = null;
    } catch {
      meetClient = null;
    }
  });

  return {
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
  };
}
