import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emit } from "@tauri-apps/api/event";
import type { Participant } from "@/types/env";
import { createRtcProvider, type MediaSession, type RtcProvider } from "@/views/call/services/rtc";

/**
 * useMeeting - 会议核心逻辑（provider 无感版）。
 *
 * 职责切分：
 * - **信令**：连 im-meet 的 /meet WebSocket（join/leave/update/heartbeat/signal + 重连）。
 * - **媒体**：加入房间后服务端下发 {@link MediaSession}，据此用 {@link createRtcProvider}
 *   选出 LiveKit / SRS 实现，所有推流/订阅/开关麦克风摄像头/屏幕共享都走统一的 {@link RtcProvider}。
 *   房间花名册（谁在房间）由信令驱动，经 {@link RtcProvider.syncRoster} 通知 provider 增量订阅。
 *
 * 客户端对具体媒体后端无感；1:1 与多人共用本 composable（房间号不同而已）。
 */
export default function useMeeting(options: { callStore: any; userStore: any }) {
  const { callStore, userStore } = options;
  const log = useLogger();

  // ----------------- 媒体后端（连接时按下发的 mediaSession 选定） -----------------
  let rtcProvider: RtcProvider | null = null;

  // participants: key = userId -> Participant
  const participantsMap = ref<Map<string, Participant>>(new Map());
  const participantsList = computed(() => Array.from(participantsMap.value.values()));

  // video 元素引用 Map: key = userId -> HTMLVideoElement
  const videoRefs = ref<Map<string, HTMLVideoElement>>(new Map());

  // 聊天
  const messages = ref<{ userId: string; body: string }[]>([]);
  const newMessage = ref("");
  const isChatCollapsed = ref(true);

  // 当前用户 / 房间
  const currUserId = String(userStore.userId);
  const currRoomId = callStore.roomId;

  // WebSocket / 心跳 / 重连
  let socket: WebSocket | null = null;
  let heartbeatTimer: number | null = null;
  let reconnectAttempts = 0;
  const maxReconnectAttempts = 10;
  const heartbeatIntervalMs = 5000;
  const initialReconnectDelayMs = 1000;

  // 控制区自动隐藏
  const showControls = ref(true);
  const hideTimer = ref<number | null>(null);
  const isMuted = ref(false); // false => 正在发送音频
  const isVideoOff = ref(false); // false => 摄像头开启
  const isScreenSharing = ref(false);

  // ----------------- 工具 -----------------
  function isSocketOpen() {
    return socket && socket.readyState === WebSocket.OPEN;
  }

  function sendWebSocketMessage(payload: Record<string, any>) {
    if (!isSocketOpen()) return;
    try {
      socket!.send(JSON.stringify(payload));
    } catch (err) {
      log.error("call-meeting", "发送 WebSocket 消息失败", err);
    }
  }

  /** 当前房间花名册（含本人），驱动 SRS 增量订阅；LiveKit 下空转。 */
  function syncRoster() {
    const ids = [currUserId, ...participantsMap.value.keys()];
    rtcProvider?.syncRoster([...new Set(ids)]);
  }

  // ----------------- 自动隐藏 controls -----------------
  function clearHideTimer() {
    if (hideTimer.value) {
      clearTimeout(hideTimer.value);
      hideTimer.value = null;
    }
  }

  function resetHideTimer() {
    clearHideTimer();
    hideTimer.value = window.setTimeout(() => {
      showControls.value = false;
      hideTimer.value = null;
    }, 5000) as unknown as number;
  }

  function onUserActivity() {
    if (!showControls.value) showControls.value = true;
    resetHideTimer();
  }

  function onUserEnter() {
    showControls.value = true;
    clearHideTimer();
  }

  function onUserLeave() {
    resetHideTimer();
  }

  function onControlsEnter() {
    clearHideTimer();
  }

  function onControlsLeave() {
    resetHideTimer();
  }

  // ----------------- 本地音视频控制（统一走 provider） -----------------
  async function setLocalAudioEnabled(enabled: boolean) {
    try {
      await rtcProvider?.setMicEnabled(enabled);
    } catch (e) {
      log.debug("call-meeting", "麦克风切换失败", e);
    }
  }

  async function setLocalVideoEnabled(enabled: boolean) {
    try {
      await rtcProvider?.setCameraEnabled(enabled);
    } catch (e) {
      log.debug("call-meeting", "摄像头切换失败", e);
    }
  }

  async function toggleMute() {
    isMuted.value = !isMuted.value;
    await setLocalAudioEnabled(!isMuted.value);
    showControls.value = true;
    const user = participantsMap.value.get(currUserId);
    if (user) {
      user.muted = isMuted.value;
      sendWebSocketMessage({ type: "update", roomId: currRoomId, userId: currUserId, user });
    }
    resetHideTimer();
  }

  async function toggleVideo() {
    isVideoOff.value = !isVideoOff.value;
    await setLocalVideoEnabled(!isVideoOff.value);
    showControls.value = true;
    const user = participantsMap.value.get(currUserId);
    if (user) {
      user.cameraOn = !isVideoOff.value;
      sendWebSocketMessage({ type: "update", roomId: currRoomId, userId: currUserId, user });
    }
    resetHideTimer();
  }

  async function toggleScreen() {
    const next = !isScreenSharing.value;
    try {
      await rtcProvider?.setScreenEnabled(next);
      isScreenSharing.value = next;
      const user = participantsMap.value.get(currUserId);
      if (user) {
        user.screenShareOn = next;
        sendWebSocketMessage({ type: "update", roomId: currRoomId, userId: currUserId, user });
      }
    } catch (e) {
      log.warn("call-meeting", "屏幕共享切换失败", e);
    }
  }

  // ----------------- DOM / Video -----------------
  async function safePlayVideo(video?: HTMLVideoElement | null) {
    if (!video) return;
    try {
      video.setAttribute?.("playsinline", "true");
      await video.play();
    } catch (err) {
      log.debug("call-meeting", "视频自动播放失败", err);
    }
  }

  /** setRef - 组件层把 video 元素登记进来（:ref="el => setRef(el, userId)"）。 */
  function setRef(el: Element | null | any, userId: string) {
    if (!(el instanceof HTMLVideoElement)) return;
    videoRefs.value.set(userId, el);
    attachStreamToVideo(userId, el);
  }

  /** 把 provider 提供的本地/远端流挂到对应 video。 */
  function attachStreamToVideo(userId: string, video: HTMLVideoElement) {
    if (!rtcProvider) return;
    if (userId === currUserId) {
      rtcProvider.attachLocalVideo(video);
      return;
    }
    const stream = participantsMap.value.get(userId)?.stream ?? rtcProvider.getRemoteStream(userId);
    if (stream instanceof MediaStream) {
      video.srcObject = stream;
      void safePlayVideo(video);
    }
  }

  function normalizeServerUser(raw: any): Participant {
    if (!raw) return null as any;
    const userId = raw.userId ?? raw.user?.id;
    const name = raw.name ?? `用户-${userId}`;
    const avatar = raw.avatar ?? raw.user?.avatar;
    const muted = raw.muted ?? false;
    const cameraOn = raw.cameraOn ?? false;
    const screenShareOn = raw.screenShareOn ?? false;
    const role = (raw.role ?? raw.user?.role ?? "participant") as "host" | "participant";
    const connectionState = (raw.connectionState ?? "connected") as "connected" | "reconnecting" | "disconnected";
    const stream = raw.stream ?? null;

    return {
      userId: String(userId),
      name,
      avatar,
      isLocal: String(userId) === currUserId,
      muted,
      cameraOn,
      screenShareOn,
      role,
      connectionState,
      stream
    } as Participant;
  }

  function upsertParticipant(pRaw: any) {
    if (!pRaw || !pRaw.userId) return;
    if (String(pRaw.userId) === currUserId) return;
    const p = normalizeServerUser(pRaw);
    const existing = participantsMap.value.get(p.userId) ?? ({} as Participant);
    const merged = { ...existing, ...p, isLocal: p.userId === currUserId } as Participant;
    participantsMap.value.set(p.userId, merged);
  }

  /** 用户加入：登记到 map 并刷新花名册（provider 据此订阅）。 */
  function handleUserJoin(user: Participant) {
    if (!user?.userId) return;
    participantsMap.value.set(user.userId, user);
    syncRoster();
  }

  /** 用户离开：释放该用户的远端资源并从 map 移除。 */
  function handleUserLeave(userId: string) {
    if (!userId) return;
    participantsMap.value.delete(userId);
    videoRefs.value.delete(userId);
    syncRoster();
  }

  // ----------------- WS 消息解析 -----------------
  function handleServerMessage(evt: MessageEvent) {
    try {
      const msg = JSON.parse(evt.data);
      const messageHandlers: Record<string, () => void> = {
        join: () => {
          if (Array.isArray(msg.users)) {
            for (const u of msg.users) {
              if (u) handleUserJoin(normalizeServerUser(u));
            }
          }
        },
        leave: () => handleUserLeave(String(msg.userId)),
        update: () => upsertParticipant(msg.user),
        signal: () => messages.value.push({ userId: msg.userId, body: msg.body }),
        // 统一媒体会话：按 provider 选实现并连接（取代旧的 livekit 专用分支 + SRS 兜底）
        mediaSession: () => void connectMedia(msg.mediaSession)
      };
      const handler = messageHandlers[msg.type];
      if (handler) {
        handler();
      } else {
        log.debug("call-meeting", "未知 WebSocket 消息", msg);
      }
    } catch (err) {
      log.error("call-meeting", "解析 WebSocket 消息失败", err);
    }
  }

  /** 收到媒体会话描述符：选 provider、连接、挂本地流、订阅现有花名册。 */
  async function connectMedia(session: MediaSession | undefined | null) {
    if (!session?.provider) {
      log.warn("call-meeting", "媒体会话缺少 provider，忽略");
      return;
    }
    if (rtcProvider) {
      return; // 已连接
    }
    try {
      const provider = createRtcProvider(session);
      rtcProvider = provider;

      provider.on("remoteTrack", (identity, stream) => {
        const existing = participantsMap.value.get(identity);
        participantsMap.value.set(identity, {
          ...(existing ?? normalizeServerUser({ userId: identity })),
          stream,
          connectionState: "connected"
        } as Participant);
        const video = videoRefs.value.get(identity);
        if (video) {
          video.srcObject = stream;
          void safePlayVideo(video);
        }
      });

      provider.on("participantLeft", identity => handleUserLeave(identity));

      provider.on("connectionState", state => {
        const local = participantsMap.value.get(currUserId);
        if (local) local.connectionState = state;
      });

      await provider.connect(session, {
        localVideo: videoRefs.value.get(currUserId),
        video: !isVideoOff.value
      });

      const local = participantsMap.value.get(currUserId);
      if (local) local.stream = provider.getLocalStream();

      // 连接完成后，把已在房间的成员纳入订阅
      syncRoster();
    } catch (err) {
      log.error("call-meeting", "连接媒体后端失败", err);
      rtcProvider = null;
    }
  }

  // ----------------- 心跳与重连 -----------------
  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = window.setInterval(() => {
      if (isSocketOpen()) {
        sendWebSocketMessage({ type: "heartbeat", roomId: currRoomId, userId: currUserId });
      }
    }, heartbeatIntervalMs) as unknown as number;
  }

  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function scheduleReconnect() {
    reconnectAttempts++;
    if (reconnectAttempts > maxReconnectAttempts) {
      log.error("call-meeting", "重连尝试次数达到上限，停止重连");
      return;
    }
    const delay = initialReconnectDelayMs * Math.pow(2, reconnectAttempts - 1);
    log.info("call-meeting", `将在 ${delay}ms 后尝试第 ${reconnectAttempts} 次重连`);
    setTimeout(() => initializeWebSocket(), delay);
  }

  // ----------------- 初始化 WebSocket -----------------
  function initializeWebSocket() {
    if (reconnectAttempts > maxReconnectAttempts) {
      log.error("call-meeting", "已超过最大重连次数，停止重连");
      return;
    }

    const wsUrl = String(import.meta.env.VITE_API_MEET_SERVER_WS);
    try {
      socket = new WebSocket(wsUrl);
    } catch (err) {
      log.error("call-meeting", "WebSocket 构造失败", err);
      scheduleReconnect();
      return;
    }

    socket.onopen = () => {
      log.info("call-meeting", "WebSocket 已连接");
      reconnectAttempts = 0;

      const userInfo = userStore.userInfo;
      const currUser = {
        userId: String(userInfo.userId),
        name: userInfo.name,
        avatar: userInfo.avatar,
        muted: isMuted.value,
        cameraOn: !isVideoOff.value,
        screenShareOn: false,
        role: "host"
      };
      // 本地也进花名册，便于统一渲染
      participantsMap.value.set(currUserId, { ...currUser, isLocal: true, connectionState: "connected" } as Participant);

      // 声明加入；服务端随后回 mediaSession 触发媒体连接
      sendWebSocketMessage({ type: "join", roomId: currRoomId, userId: currUser.userId, user: currUser });
      startHeartbeat();
    };

    socket.onmessage = handleServerMessage;

    socket.onclose = ev => {
      log.warn("call-meeting", "WebSocket 已关闭", ev);
      stopHeartbeat();
      scheduleReconnect();
    };

    socket.onerror = err => {
      log.error("call-meeting", "WebSocket 错误", err);
    };

    void emit("call-ready", { label: "CALL" });
  }

  // ----------------- 聊天 -----------------
  function sendMessage() {
    const body = newMessage.value.trim();
    if (!body || !isSocketOpen()) return;
    sendWebSocketMessage({ type: "signal", roomId: currRoomId, userId: currUserId, body });
    newMessage.value = "";
  }

  // ----------------- 挂断与清理 -----------------
  function teardownMedia() {
    try {
      rtcProvider?.disconnect();
    } catch (e) {
      log.warn("call-meeting", "关闭媒体连接失败", e);
    } finally {
      rtcProvider = null;
    }
  }

  async function handUp() {
    try {
      sendWebSocketMessage({ type: "leave", roomId: currRoomId, userId: currUserId });
      teardownMedia();
      try {
        await getCurrentWindow().close();
      } catch (e) {
        log.warn("call-meeting", "关闭窗口失败", e);
      }
    } catch (err) {
      log.error("call-meeting", "挂断失败", err);
    }
  }

  // ----------------- 生命周期 -----------------
  onMounted(() => {
    initializeWebSocket();
    resetHideTimer();
  });

  onBeforeUnmount(() => {
    try {
      if (isSocketOpen()) {
        sendWebSocketMessage({ type: "leave", roomId: currRoomId, userId: currUserId });
      }
    } catch (e) {
      log.warn("call-meeting", "卸载前发送离开消息失败", e);
    }
    try {
      socket?.close();
      socket = null;
    } catch (e) {
      log.warn("call-meeting", "关闭 WebSocket 失败", e);
    }
    stopHeartbeat();
    teardownMedia();

    participantsMap.value.clear();
    videoRefs.value.clear();
    clearHideTimer();
  });

  // ----------------- 对外 API -----------------
  return {
    participantsMap,
    participantsList,
    videoRefs,
    messages,
    newMessage,
    isChatCollapsed,
    showControls,
    isMuted,
    isVideoOff,
    isScreenSharing,
    setRef,
    onUserActivity,
    onUserEnter,
    onUserLeave,
    onControlsEnter,
    onControlsLeave,
    toggleMute,
    toggleVideo,
    toggleScreen,
    toggleChat: () => (isChatCollapsed.value = !isChatCollapsed.value),
    sendMessage,
    handleUserJoin,
    handleUserLeave,
    handUp,
    initializeWebSocket
  } as const;
}
