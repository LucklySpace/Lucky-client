import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emit } from "@tauri-apps/api/event";
import api from "@/api/index";
import { CallLeaveReason, StoresEnum } from "@/constants";
import type { Participant } from "@/types/env";
import { createRtcProvider, type MediaSession, type RtcConnectionState, type RtcProvider } from "@/views/call/services/rtc";
import { buildSignalingUrl } from "@/views/call/services/signaling";
import { useAudioLevels } from "@/views/call/services/useAudioLevels";
import { parseJwtSub } from "@/utils/jwt";

/** 侧边面板：聊天 / 成员，null 表示收起。 */
export type MeetingPanel = "chat" | "people" | null;
/** 舞台布局：均分网格 / 主讲人大画面 + 缩略条。 */
export type MeetingLayout = "grid" | "speaker";

export interface MeetingMessage {
  userId?: string;
  body: string;
  time: number;
  system?: boolean;
}

/**
 * useMeeting - 会议核心逻辑（provider 无感版）。
 *
 * 职责切分：
 * - **信令**：连 im-live 的 /live WebSocket（join/leave/update/heartbeat/signal + 重连）。
 * - **媒体**：加入房间后服务端下发 {@link MediaSession}，据此用 {@link createRtcProvider}
 *   选出 LiveKit / SRS 实现，所有推流/订阅/开关麦克风摄像头/屏幕共享都走统一的 {@link RtcProvider}。
 *   房间花名册（谁在房间）由信令驱动，经 RtcProvider.syncRoster 通知 provider 增量订阅。
 * - **会场状态**：通话时长、说话检测、置顶、布局、面板与未读数——供会议页渲染，不涉及协议。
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
  const messages = ref<MeetingMessage[]>([]);
  const newMessage = ref("");
  const unreadCount = ref(0);

  // 会场 UI 状态
  const activePanel = ref<MeetingPanel>(null);
  const layout = ref<MeetingLayout>("grid");
  const pinnedId = ref<string | null>(null);
  const isFullscreen = ref(false);

  // 当前用户 / 房间
  //
  // 身份必须与服务端一致，否则服务端广播回来的"我自己"会被当成另一个人（花名册里出现两个我，
  // 且大画面订阅到一个永远没有流的幽灵成员）。通话是独立 Tauri 窗口，它的 userStore 不会自动
  // hydrate，故按可信度递进：
  //   callStore.selfInfo（主窗口开窗时带过来的资料快照）→ userStore → access token
  //   → mediaSession.identity（服务端按 JWT 定的身份，权威，最终以它为准）
  const selfId = ref(String(userStore.userId || callStore.selfInfo?.userId || ""));
  const currRoomId = String(callStore.roomId ?? "");

  async function resolveSelfId(): Promise<string> {
    if (selfId.value) return selfId.value;
    const token = await userStore.getAccess().catch(() => null);
    const fromToken = parseJwtSub(token ?? undefined);
    if (fromToken) selfId.value = fromToken;
    return selfId.value;
  }

  /** 服务端下发的 identity 是权威身份；与本地不一致时以它为准，并迁移本地花名册条目。 */
  function adoptServerIdentity(identity?: string) {
    const next = String(identity ?? "").trim();
    if (!next || next === selfId.value) return;
    log.warn("call-meeting", `本地身份与服务端不一致，以服务端为准: ${selfId.value || "(空)"} -> ${next}`);
    const stale = participantsMap.value.get(selfId.value);
    participantsMap.value.delete(selfId.value);
    participantsMap.value.delete(next); // 之前可能已把"自己"当成远端登记过
    videoRefs.value.delete(selfId.value);
    untrackAudio(selfId.value);
    participantsMap.value.set(next, {
      ...(stale ?? ({} as Participant)),
      userId: next,
      isLocal: true,
      name: stale?.name || `用户-${next}`
    } as Participant);
    participantsMap.value = new Map(participantsMap.value);
    selfId.value = next;
  }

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

  // 连接态与通话时长
  const connectionState = ref<RtcConnectionState | "connecting">("connecting");
  const elapsedSeconds = ref(0);
  let elapsedTimer: number | null = null;

  // 说话检测（音量分析，两种 provider 通用）
  const { speaking, levels, track: trackAudio, untrack: untrackAudio, dispose: disposeAudio } = useAudioLevels();

  /** 正在共享屏幕的人（有则主讲人布局默认放大他）。 */
  const screenSharerId = computed(() => participantsList.value.find(p => p?.screenShareOn)?.userId ?? null);

  /** 音量最大且正在说话的人，用于主讲人布局的自动切换。 */
  const activeSpeakerId = computed(() => {
    let best: string | null = null;
    let bestLevel = 0;
    for (const [userId, isSpeaking] of speaking.value) {
      if (!isSpeaking) continue;
      const level = levels.value.get(userId) ?? 0;
      if (level > bestLevel) {
        best = userId;
        bestLevel = level;
      }
    }
    return best;
  });

  /** 主讲人布局的主画面：置顶 > 共享屏幕 > 正在说话 > 第一个远端 > 自己。 */
  const spotlightId = computed(() => {
    const ids = participantsList.value.map(p => p.userId);
    const candidates = [
      pinnedId.value,
      screenSharerId.value,
      activeSpeakerId.value,
      ids.find(id => id !== selfId.value),
      selfId.value
    ];
    return candidates.find(id => id && ids.includes(id)) ?? selfId.value;
  });

  /** 渲染顺序：自己永远排第一，其余按加入顺序。 */
  const orderedParticipants = computed(() => {
    const list = participantsList.value.filter(Boolean);
    const self = list.filter(p => p.userId === selfId.value);
    const others = list.filter(p => p.userId !== selfId.value);
    return [...self, ...others];
  });

  const elapsedLabel = computed(() => {
    const total = elapsedSeconds.value;
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n: number) => String(n).padStart(2, "0");
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  });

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
    const ids = [selfId.value, ...participantsMap.value.keys()];
    rtcProvider?.syncRoster([...new Set(ids)]);
  }

  // ----------------- 用户资料 -----------------
  //
  // 主路径：自己的资料由主窗口带进来（callStore.selfInfo），join 时自报，服务端广播给房间——
  // 每个人的名字/头像都来自本人自报，零 RPC。
  //
  // 下面这条只是**兜底**：万一对端没带资料（旧版本、或开窗时 userStore 恰好没资料），
  // 花名册里就会是占位名「用户-10001」，此时按 userId 去 auth 补一次，别让界面一直显示 id。
  const profileRequested = new Set<string>();

  /** 占位名：空、或 useMeeting 自己兜底生成的「用户-<id>」。 */
  function isPlaceholderName(name?: string) {
    return !name || /^用户-\d*$/.test(name);
  }

  async function hydrateProfile(userId: string) {
    if (!userId || profileRequested.has(userId)) return;
    const current = participantsMap.value.get(userId);
    if (current && !isPlaceholderName(current.name)) return;
    profileRequested.add(userId);

    try {
      const info: any = await api.GetUserInfo({ userId });
      const name = info?.name;
      if (!name) return;

      const p = participantsMap.value.get(userId);
      if (p) {
        p.name = name;
        p.avatar = info.avatar ?? p.avatar;
        participantsMap.value = new Map(participantsMap.value);
      }
      if (userId === selfId.value) {
        broadcastSelf({ name, avatar: info.avatar });
      }
    } catch (e) {
      log.debug("call-meeting", `拉取用户资料失败: ${userId}`, e);
    }
  }

  /**
   * 转成信令协议里的 user，**只带协议字段**。
   *
   * 尤其不能带 stream：本地 Participant.stream 是 MediaStream，JSON.stringify 会把它变成
   * `"stream":{}`，而服务端 User.stream 是 String —— Jackson 反序列化直接抛异常，
   * LiveChatServerHandler 的 exceptionCaught 会把连接关掉。表现就是"一关摄像头就进重连"。
   */
  function toWireUser(p: Participant) {
    return {
      userId: p.userId,
      name: p.name,
      avatar: p.avatar,
      muted: p.muted,
      cameraOn: p.cameraOn,
      screenShareOn: p.screenShareOn,
      role: p.role
    };
  }

  /** 把本人的状态变更广播给房间（麦克风/摄像头/共享/资料）。 */
  function broadcastSelf(patch: Partial<Participant>) {
    const user = participantsMap.value.get(selfId.value);
    if (!user) return;
    Object.assign(user, patch);
    participantsMap.value = new Map(participantsMap.value);
    sendWebSocketMessage({ type: "update", roomId: currRoomId, userId: selfId.value, user: toWireUser(user) });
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
      // 面板打开时不隐藏，否则用户正在聊天却把控制栏藏了
      if (activePanel.value) return;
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
  /**
   * 重新挂载本地媒体。
   *
   * 关键：LiveKit 开/关摄像头是 publish/unpublish 轨道，之后 getLocalStream() 返回的是**新的
   * MediaStream 对象**。不重新 attach，<video> 的 srcObject 还指着那个已经没有轨道的旧流——
   * 表现就是"摄像头关掉之后再也打不开"。麦克风同理（音量分析要拿到新流）。
   */
  function refreshLocalMedia() {
    if (!rtcProvider) return;
    const stream = rtcProvider.getLocalStream();
    const screenStream = rtcProvider.getScreenStream(selfId.value);
    const local = participantsMap.value.get(selfId.value);
    if (local) {
      local.stream = stream;
      local.screenStream = screenStream;
      participantsMap.value = new Map(participantsMap.value);
    }
    reattach(selfId.value, "camera");
    reattach(selfId.value, "screen");
    trackAudio(selfId.value, stream);
  }

  async function toggleMute() {
    const next = !isMuted.value;
    try {
      await rtcProvider?.setMicEnabled(!next);
      isMuted.value = next;
      refreshLocalMedia();
      broadcastSelf({ muted: next });
    } catch (e) {
      log.warn("call-meeting", "麦克风切换失败", e);
    }
    onUserActivity();
  }

  async function setCameraEnabled(enabled: boolean) {
    await rtcProvider?.setCameraEnabled(enabled);
    isVideoOff.value = !enabled;
    refreshLocalMedia();
    broadcastSelf({ cameraOn: enabled });
  }

  async function toggleVideo() {
    // 摄像头与屏幕共享互斥：共享期间不允许开摄像头（按钮也是禁用的，这里是兜底，防快捷键绕过）
    if (isScreenSharing.value) {
      log.debug("call-meeting", "正在共享屏幕，忽略摄像头切换");
      return;
    }
    try {
      await setCameraEnabled(isVideoOff.value);
    } catch (e) {
      log.warn("call-meeting", "摄像头切换失败", e);
    }
    onUserActivity();
  }

  /** 用户在系统的屏幕选择器里点了"取消"——正常操作，不是错误，状态必须保持"未共享"。 */
  function isUserCancelled(e: unknown) {
    const name = (e as { name?: string } | null)?.name;
    return name === "NotAllowedError" || name === "AbortError";
  }

  async function toggleScreen() {
    const next = !isScreenSharing.value;
    try {
      await rtcProvider?.setScreenEnabled(next);
    } catch (e) {
      // 之前 provider 把异常吞了，于是"取消"也被当成共享成功：UI 显示共享中，还广播了出去
      if (isUserCancelled(e)) {
        log.debug("call-meeting", "用户取消了屏幕共享");
      } else {
        log.warn("call-meeting", "屏幕共享切换失败", e);
      }
      onUserActivity();
      return;
    }
    applyScreenShareState(next);
    onUserActivity();
  }

  /** 共享前摄像头是不是开着——停止共享后据此恢复，而不是一律打开。 */
  let cameraOnBeforeShare = false;

  /**
   * 共享状态落地：本地 UI + 广播 + 布局，供按钮切换与"系统停止共享"共用。
   *
   * 摄像头与屏幕共享互斥：开始共享自动关摄像头，停止共享恢复到共享前的状态。
   */
  function applyScreenShareState(sharing: boolean) {
    isScreenSharing.value = sharing;
    refreshLocalMedia();
    broadcastSelf({ screenShareOn: sharing });
    // 开始共享时自动切主讲人布局，停止时回到网格（与主流会议一致）
    layout.value = sharing ? "speaker" : "grid";

    if (sharing) {
      cameraOnBeforeShare = !isVideoOff.value;
      if (cameraOnBeforeShare) {
        void setCameraEnabled(false).catch(e => log.warn("call-meeting", "共享时关闭摄像头失败", e));
      }
    } else if (cameraOnBeforeShare) {
      cameraOnBeforeShare = false;
      void setCameraEnabled(true).catch(e => log.warn("call-meeting", "结束共享后恢复摄像头失败", e));
    }
  }

  // ----------------- 面板 / 布局 -----------------
  function openPanel(panel: Exclude<MeetingPanel, null>) {
    activePanel.value = activePanel.value === panel ? null : panel;
    if (activePanel.value === "chat") unreadCount.value = 0;
    onUserActivity();
  }

  function togglePin(userId: string) {
    pinnedId.value = pinnedId.value === userId ? null : userId;
    if (pinnedId.value) layout.value = "speaker";
  }

  function toggleLayout() {
    layout.value = layout.value === "grid" ? "speaker" : "grid";
  }

  /**
   * 全屏状态一律以窗口为准，不靠本地布尔值猜。
   * 群通话窗口本来就是全屏打开的，用户也可能用系统绿灯/Esc 退出——只信自己的标记必然对不上。
   */
  async function syncFullscreenState() {
    try {
      isFullscreen.value = await getCurrentWindow().isFullscreen();
    } catch (e) {
      log.debug("call-meeting", "读取全屏状态失败", e);
    }
  }

  async function toggleFullscreen() {
    try {
      const win = getCurrentWindow();
      const next = !(await win.isFullscreen());
      await win.setFullscreen(next);
      await syncFullscreenState();
    } catch (e) {
      log.warn("call-meeting", "切换全屏失败", e);
    }
    onUserActivity();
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

  /**
   * 同一个人可能同时有两路画面（摄像头 + 屏幕共享），因此 video 元素按 (userId, 用途) 索引。
   * 只用 userId 做 key 的话，共享时大画面和他的小画面会互相顶掉对方的 srcObject。
   */
  type VideoKind = "camera" | "screen";

  function refKey(userId: string, kind: VideoKind) {
    return `${userId}:${kind}`;
  }

  /** setRef - 组件层在挂载/卸载时登记 video 元素。重复登记同一个元素直接忽略（幂等）。 */
  function setRef(el: Element | null | any, userId: string, kind: VideoKind = "camera") {
    const key = refKey(userId, kind);
    if (!(el instanceof HTMLVideoElement)) {
      videoRefs.value.delete(key);
      return;
    }
    if (videoRefs.value.get(key) === el) return;
    videoRefs.value.set(key, el);
    attachStreamToVideo(userId, kind, el);
  }

  /** 该成员某一路画面对应的流。屏幕路在 SRS 下没有独立流，回退到其主流（SRS 是换轨实现）。 */
  function streamOf(userId: string, kind: VideoKind): MediaStream | null {
    const participant = participantsMap.value.get(userId);
    if (kind === "screen") {
      return participant?.screenStream ?? rtcProvider?.getScreenStream(userId) ?? participant?.stream ?? null;
    }
    if (userId === selfId.value) {
      return rtcProvider?.getLocalStream() ?? participant?.stream ?? null;
    }
    return participant?.stream ?? rtcProvider?.getRemoteStream(userId) ?? null;
  }

  /** 把流挂到对应 video；已经是同一个流就不要再 set，否则画面会重新加载（闪烁）。 */
  function attachStreamToVideo(userId: string, kind: VideoKind, video: HTMLVideoElement) {
    if (!rtcProvider) return;
    const stream = streamOf(userId, kind);
    if (!(stream instanceof MediaStream) || video.srcObject === stream) return;
    video.muted = userId === selfId.value;
    video.srcObject = stream;
    void safePlayVideo(video);
  }

  /** 某人某一路流变化后，把新流推到已登记的 video 上。 */
  function reattach(userId: string, kind: VideoKind) {
    const video = videoRefs.value.get(refKey(userId, kind));
    if (video) attachStreamToVideo(userId, kind, video);
  }

  function normalizeServerUser(raw: any): Participant {
    if (!raw) return null as any;
    const userId = raw.userId ?? raw.user?.id;
    const name = raw.name || `用户-${userId}`;
    const avatar = raw.avatar ?? raw.user?.avatar;
    const muted = raw.muted ?? false;
    const cameraOn = raw.cameraOn ?? false;
    const screenShareOn = raw.screenShareOn ?? false;
    const role = (raw.role ?? raw.user?.role ?? "participant") as "host" | "participant";
    const connectionState = (raw.connectionState ?? "connected") as RtcConnectionState;
    const stream = raw.stream ?? null;

    return {
      userId: String(userId),
      name,
      avatar,
      isLocal: String(userId) === selfId.value,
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
    if (String(pRaw.userId) === selfId.value) return;
    const p = normalizeServerUser(pRaw);
    const existing = participantsMap.value.get(p.userId) ?? ({} as Participant);
    // stream 只由媒体后端事件写入，信令的 update 不该把它抹掉；对端已拉到真名时不要被占位名覆盖
    const merged = {
      ...existing,
      ...p,
      name: isPlaceholderName(p.name) && existing.name ? existing.name : p.name,
      stream: existing.stream ?? p.stream,
      isLocal: false
    } as Participant;
    participantsMap.value.set(p.userId, merged);
    participantsMap.value = new Map(participantsMap.value);
    void hydrateProfile(p.userId);
  }

  /** 用户加入：登记到 map 并刷新花名册（provider 据此订阅）。 */
  function handleUserJoin(user: Participant) {
    if (!user?.userId) return;
    if (user.userId === selfId.value) return;
    const existing = participantsMap.value.get(user.userId);
    if (!existing) {
      pushSystemMessage(`${user.name} 加入了会议`);
    }
    participantsMap.value.set(user.userId, { ...existing, ...user, stream: existing?.stream ?? user.stream } as Participant);
    participantsMap.value = new Map(participantsMap.value);
    void hydrateProfile(user.userId);
    syncRoster();
  }

  /** 用户离开：释放该用户的远端资源并从 map 移除。 */
  function handleUserLeave(userId: string) {
    if (!userId || userId === selfId.value) return;
    const leaving = participantsMap.value.get(userId);
    if (leaving) pushSystemMessage(`${leaving.name} 离开了会议`);
    participantsMap.value.delete(userId);
    participantsMap.value = new Map(participantsMap.value);
    // 两路画面（摄像头/屏幕）各有一个 video 引用，都要清
    videoRefs.value.delete(refKey(userId, "camera"));
    videoRefs.value.delete(refKey(userId, "screen"));
    untrackAudio(userId);
    if (pinnedId.value === userId) pinnedId.value = null;
    syncRoster();
  }

  function pushSystemMessage(body: string) {
    messages.value.push({ body, time: Date.now(), system: true });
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
        signal: () => {
          messages.value.push({ userId: String(msg.userId), body: msg.body, time: Date.now() });
          if (activePanel.value !== "chat") unreadCount.value += 1;
        },
        // 统一媒体会话：按 provider 选实现并连接（取代旧的 livekit 专用分支 + SRS 兜底）
        mediaSession: () => void connectMedia(msg.mediaSession),
        // 服务端心跳 ack，收到即说明连接还活着，无需处理（不落到"未知消息"里刷屏）
        heartbeat: () => {}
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
    // 服务端在 WS 握手时用 JWT 定的身份，比本地任何来源都可信，先对齐再连媒体
    adoptServerIdentity(session.identity);
    try {
      const provider = createRtcProvider(session);
      rtcProvider = provider;

      provider.on("remoteTrack", (identity, stream) => {
        if (identity === selfId.value) return; // 自己的流不走远端通道，避免把自己订阅成"另一个人"
        const existing = participantsMap.value.get(identity);
        participantsMap.value.set(identity, {
          ...(existing ?? normalizeServerUser({ userId: identity })),
          stream,
          connectionState: "connected"
        } as Participant);
        participantsMap.value = new Map(participantsMap.value);
        trackAudio(identity, stream);
        void hydrateProfile(identity);
        reattach(identity, "camera");
      });

      // 屏幕共享是独立的一路流（含自己）：挂到该成员的"屏幕"画面上，不去顶掉他的摄像头画面
      provider.on("screenTrack", (identity, stream) => {
        const existing = participantsMap.value.get(identity);
        if (!existing) return;
        existing.screenStream = stream;
        existing.screenShareOn = !!stream;
        participantsMap.value = new Map(participantsMap.value);
        reattach(identity, "screen");
      });

      provider.on("participantLeft", identity => handleUserLeave(identity));

      // 用户从系统托盘停止共享：同步回未共享状态，否则按钮会一直亮着
      provider.on("screenShareEnded", () => {
        if (isScreenSharing.value) applyScreenShareState(false);
      });

      provider.on("connectionState", state => {
        connectionState.value = state;
        const local = participantsMap.value.get(selfId.value);
        if (local) local.connectionState = state;
      });

      await provider.connect(session, {
        // video 元素按 (userId, 用途) 索引，本地预览取的是 camera 那一路
        localVideo: videoRefs.value.get(refKey(selfId.value, "camera")),
        video: !isVideoOff.value
      });

      // 连接成功后统一走 refreshLocalMedia：写回花名册的两路流 + 重新 attach + 接上音量分析。
      // （connect 时 <video> 可能还没挂载，光靠 localVideo 参数会漏挂，表现为"摄像头灯亮但没画面"）
      refreshLocalMedia();

      connectionState.value = "connected";
      startElapsedTimer();

      // 连接完成后，把已在房间的成员纳入订阅
      syncRoster();
    } catch (err) {
      log.error("call-meeting", "连接媒体后端失败", err);
      connectionState.value = "disconnected";
      rtcProvider = null;
    }
  }

  // ----------------- 计时 / 心跳 / 重连 -----------------
  function startElapsedTimer() {
    if (elapsedTimer !== null) return;
    elapsedTimer = window.setInterval(() => {
      elapsedSeconds.value += 1;
    }, 1000) as unknown as number;
  }

  function stopElapsedTimer() {
    if (elapsedTimer !== null) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  }

  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = window.setInterval(() => {
      if (isSocketOpen()) {
        sendWebSocketMessage({ type: "heartbeat", roomId: currRoomId, userId: selfId.value });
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
      connectionState.value = "disconnected";
      return;
    }
    connectionState.value = "reconnecting";
    const delay = initialReconnectDelayMs * Math.pow(2, reconnectAttempts - 1);
    log.info("call-meeting", `将在 ${delay}ms 后尝试第 ${reconnectAttempts} 次重连`);
    setTimeout(() => void initializeWebSocket(), delay);
  }

  // ----------------- 初始化 WebSocket -----------------
  async function initializeWebSocket() {
    if (reconnectAttempts > maxReconnectAttempts) {
      log.error("call-meeting", "已超过最大重连次数，停止重连");
      return;
    }

    // 每次（含重连）重新取 token：im-live 在握手时验签，用过期 token 会被 401
    const wsUrl = await buildSignalingUrl(() => userStore.getAccess()).catch(err => {
      log.error("call-meeting", "获取信令地址失败", err);
      return null;
    });
    if (!wsUrl) {
      log.error("call-meeting", "缺少登录令牌，无法连接信令服务");
      scheduleReconnect();
      return;
    }

    // join 之前必须先有可信身份，否则自报一个空 userId，服务端广播回来的自己就成了"另一个人"
    await resolveSelfId();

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

      // 资料优先用主窗口带进来的快照（本窗口的 userStore 通常是空的）
      const snapshot = callStore.selfInfo ?? {};
      const userInfo = userStore.userInfo ?? {};
      const currUser = {
        userId: selfId.value,
        name: snapshot.name || userInfo.name || `用户-${selfId.value}`,
        avatar: snapshot.avatar || userInfo.avatar,
        muted: isMuted.value,
        cameraOn: !isVideoOff.value,
        screenShareOn: false,
        // 服务端没有主持人概念，客户端自封 host 会导致每个人都显示"主持人"
        role: "participant"
      };
      // 本地也进花名册，便于统一渲染
      participantsMap.value.set(selfId.value, {
        ...currUser,
        isLocal: true,
        connectionState: "connected"
      } as Participant);
      participantsMap.value = new Map(participantsMap.value);

      // 声明加入；服务端随后回 mediaSession 触发媒体连接。mediaType 决定通话记录气泡的图标
      sendWebSocketMessage({
        type: "join",
        roomId: currRoomId,
        userId: currUser.userId,
        mediaType: "video",
        user: currUser
      });
      // 仅当资料没带进来（名字仍是占位）时才去 auth 兜底补一次
      void hydrateProfile(selfId.value);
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
  }

  /**
   * 告诉主窗口"通话窗口已就绪"。
   *
   * 两个要点：
   * 1. label 必须是 {@link StoresEnum.CALL}（小写 "call"）——主窗口 waitForWindowReady 拿它跟窗口 label
   *    严格比较，之前写死的 "CALL" 永远匹配不上，主窗口只能等到超时报"创建群聊通话窗口失败"。
   * 2. 就绪 = 窗口挂载完、能收事件，与信令/媒体无关。绝不能等 WS 连上再发：取 token 失败或网络慢时
   *    这个事件就永远发不出去了。
   */
  async function announceReady() {
    // 多播几次：主窗口是"先建窗口、后注册监听"，首帧就发的 ready 有可能赶在监听之前。
    // 事件本身是幂等的（主窗口收到第一条就 unlisten），补发几次比赌时序可靠。
    const delays = [0, 250, 750];
    try {
      await nextTick();
      for (const delay of delays) {
        if (delay > 0) {
          await new Promise(resolve => setTimeout(resolve, delay));
        }
        await emit("call-ready", { label: StoresEnum.CALL });
      }
    } catch (e) {
      log.warn("call-meeting", "发送 call-ready 失败", e);
    }
  }

  // ----------------- 聊天 -----------------
  function sendMessage() {
    const body = newMessage.value.trim();
    if (!body || !isSocketOpen()) return;
    sendWebSocketMessage({ type: "signal", roomId: currRoomId, userId: selfId.value, body });
    // 服务端的 signal 广播排除发送者，自己的消息必须本地回显
    messages.value.push({ userId: selfId.value, body, time: Date.now() });
    newMessage.value = "";
  }

  // ----------------- 快捷键 -----------------
  function isTypingTarget(target: EventTarget | null) {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName?.toLowerCase();
    return tag === "input" || tag === "textarea" || el.isContentEditable;
  }

  function onKeydown(e: KeyboardEvent) {
    if (isTypingTarget(e.target)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return;
    const key = e.key.toLowerCase();
    if (key === "d") {
      e.preventDefault();
      void toggleMute();
    } else if (key === "e") {
      e.preventDefault();
      void toggleVideo();
    } else if (key === "s" && e.shiftKey) {
      e.preventDefault();
      void toggleScreen();
    }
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
      sendWebSocketMessage({ type: "leave", roomId: currRoomId, userId: selfId.value, reason: CallLeaveReason.HANGUP });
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
  let unlistenResized: (() => void) | null = null;

  onMounted(() => {
    // 先告诉主窗口窗口已就绪（不依赖信令/媒体），再去连信令
    void announceReady();
    void initializeWebSocket();
    resetHideTimer();
    window.addEventListener("keydown", onKeydown);

    // 进来先读窗口真实全屏状态（群通话窗口是全屏打开的），之后窗口尺寸变化时再同步一次，
    // 这样用系统绿灯/Esc 退出全屏，按钮图标也跟着变
    void syncFullscreenState();
    void getCurrentWindow()
      .onResized(() => void syncFullscreenState())
      .then(unlisten => (unlistenResized = unlisten))
      .catch(e => log.debug("call-meeting", "监听窗口尺寸失败", e));
  });

  onBeforeUnmount(() => {
    window.removeEventListener("keydown", onKeydown);
    unlistenResized?.();
    try {
      if (isSocketOpen()) {
        sendWebSocketMessage({ type: "leave", roomId: currRoomId, userId: selfId.value, reason: CallLeaveReason.HANGUP });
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
    stopElapsedTimer();
    teardownMedia();
    disposeAudio();

    participantsMap.value.clear();
    videoRefs.value.clear();
    clearHideTimer();
  });

  // ----------------- 对外 API -----------------
  return {
    // 房间与成员
    roomId: currRoomId,
    currUserId: selfId,
    participantsMap,
    participantsList,
    orderedParticipants,
    videoRefs,
    // 聊天
    messages,
    newMessage,
    unreadCount,
    // 会场状态
    activePanel,
    layout,
    pinnedId,
    spotlightId,
    screenSharerId,
    activeSpeakerId,
    speaking,
    levels,
    connectionState,
    elapsedSeconds,
    elapsedLabel,
    isFullscreen,
    showControls,
    isMuted,
    isVideoOff,
    isScreenSharing,
    // 行为
    setRef,
    onUserActivity,
    onUserEnter,
    onUserLeave,
    onControlsEnter,
    onControlsLeave,
    toggleMute,
    toggleVideo,
    toggleScreen,
    toggleLayout,
    togglePin,
    toggleFullscreen,
    openPanel,
    sendMessage,
    handleUserJoin,
    handleUserLeave,
    handUp,
    initializeWebSocket
  } as const;
}
