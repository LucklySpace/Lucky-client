import { resolveDeviceType } from "@/utils/deviceType";
import { defineStore } from "pinia";
import { ElMessage } from "element-plus";
import { CallMediaType, CallResult, CallSessionState, CallType, MessageContentType, MessageType, StoresEnum, type CallStateFrame } from "@/constants";
import { emitTo } from "@tauri-apps/api/event";
import {
  CloseCallAcceptWindow,
  CloseCallWindow,
  CreateCallAcceptWindow,
  CreateCallWindow,
  waitForWindowReady
} from "@/windows/call";
import { destroyWindow, getWindow, showAndFocus } from "@/windows/utils";
import { useChatStore } from "@/store/modules/chat";
import { useUserStore } from "@/store/modules/user";
import { useWsClient } from "@/netcore/useWsClient";
import api from "@/api";
import { logger } from "@/hooks/useLogger";
import { AudioEnum, useAudioPlayer } from "@/hooks/useAudioPlayer";
import { storage } from "@/utils/Storage";
import { resolveCallIdentity } from "@/views/call/services/callIdentity";
import { CallStateCursor } from "@/views/call/services/callStateCursor";
import { newGroupRoomId, newP2PRoomId } from "@/views/call/services/rtc";

const chatStore = useChatStore();

/** 带进通话窗口的本人资料快照（见 State.selfInfo）。 */
export interface CallSelfInfo {
  userId: string;
  name: string;
  avatar?: string;
}

interface State {
  friendInfo: any;
  state: number;
  calldata: any;
  roomId: string | undefined;
  /**
   * 本人资料快照。通话是独立 Tauri 窗口，它的 userStore 不会自动 hydrate；
   * 主窗口在开窗前把资料放进这里（随 persist 落 localStorage 一起过去），
   * 通话窗口据此自报真实昵称/头像，无需再调 auth 拉一次。
   */
  selfInfo: CallSelfInfo | null;
}

const CALL_LOADED_EVENT = "call-loaded";
const CALL_LOADEDS_EVENT = "call-loadeds";
export const CALL_LOCAL_ACCEPT_EVENT = "call-local-accept";

export interface CallLocalAcceptEvent {
  callId: string;
  accepted: boolean;
}

/** call.state 重试/乱序防护游标。必须按 callId 记录，允许多通电话的帧交错到达。 */
const callStateCursor = new CallStateCursor();
const ACTIVE_CALL_STALE_MS = 90_000;
/** 结束类提示音（挂断/忙线）在主窗口播放——通话窗口 ENDED 后即销毁，播不完。 */
const alertPlayer = useAudioPlayer();

/**
 * 一次只镜像一通电话的守卫状态——原本是 5 个散落的模块级 let，现收在一个对象里配 reset()。
 * 服务端帧按「人」下发而非按「通话」（忙线即拒等场景会收到**别的通话**的帧），故需要这些标记
 * 做归属/幂等/多端协同：不做判断的话，外部通话的 ENDED 会把当前通话拆掉。
 */
const guard = {
  /** 已为哪通电话弹过来电窗/发过振铃回执（幂等，重复帧不再弹）。 */
  notifiedCallId: "",
  /** 当前活跃通话（帧归属守卫）+ 其最近一帧时刻；长期无帧（ENDED 丢失等）按陈旧让位给新通话。 */
  activeCallId: "",
  activeFrameAt: 0,
  /** 本机接听了哪通电话（由接听窗通过 Tauri 事件同步给主窗口）。 */
  acceptedLocallyCallId: "",
  /** 已按「其他设备接听」收尾的通话：后续 ENDED 静默，不再打扰。 */
  answeredElsewhereCallId: "",
  reset() {
    this.notifiedCallId = "";
    this.activeCallId = "";
    this.activeFrameAt = 0;
    this.acceptedLocallyCallId = "";
    this.answeredElsewhereCallId = "";
  }
};

export const useCallStore = defineStore(StoresEnum.CALL, {
  state: (): State => ({
    friendInfo: {},
    state: 0,
    calldata: {},
    roomId: "",
    selfInfo: null
  }),
  getters: {
    getFriendAvatar(): any {
      return this.friendInfo?.avatar;
    }
  },
  actions: {
    /* ---------- 发起通话 ---------- */
    async handleCreateCallMessage(mediaType: "video" | "voice" = "video") {
      const current = chatStore.currentChat;
      if (!current) return;

      // 占线判定：真通话（窗口存在且有活跃帧或可见）/ 真来电才拦；
      // 其余残窗直接销毁继续拨（收尾已全面 destroy 化，这里只是保底自愈）
      const [callWindow, incomingWindow] = await Promise.all([
        getWindow(StoresEnum.CALL, false),
        getWindow(StoresEnum.CALLACCEPT, false)
      ]);
      if (callWindow && (!!guard.activeCallId || (await callWindow.isVisible().catch(() => false)))) {
        ElMessage.warning("当前已有通话，请先结束后再拨");
        await showAndFocus(StoresEnum.CALL);
        return;
      }
      if (incomingWindow && guard.notifiedCallId) {
        ElMessage.warning("有来电振铃中，请先处理");
        await showAndFocus(StoresEnum.CALLACCEPT);
        return;
      }
      if (callWindow) await destroyWindow(StoresEnum.CALL);
      if (incomingWindow) await destroyWindow(StoresEnum.CALLACCEPT);
      guard.reset();

      // 单聊
      if (current.chatType === MessageType.SINGLE_MESSAGE.code) {
        // 对端 userId 在会话对象里是 toId；friendInfo.id 是通话链路自己的口径（single/accept 都读它），
        // 这里显式补齐，别指望会话对象上恰好挂着一个 id 字段（Chats 里根本没有）。
        this.friendInfo = { ...current, id: String(current.toId ?? "") };
        // 主叫生成自描述房间号（call-p2p-<media>-<uuid>），随 START 上行、并经持久化传给通话窗口；
        // 被叫从 INVITING 帧回读（见 _onIncomingCallState）。不再两端各自按 userId 推算。
        this.roomId = newP2PRoomId(mediaType);
        try {
          const online = await api.GetOnline({ userId: this.friendInfo.id });
          if (!online) {
            ElMessage.error("对方不在线");
            alertPlayer.play(AudioEnum.OFFLINE_ALERT); // 对方离线提示音
            return;
          }

          const ok = await this._createAndReadyWindow("正在通话中", "/singlecall", { show: true, waitTimeoutMs: 3000 });
          if (!ok) {
            ElMessage.error("创建通话窗口失败");
            return;
          }

          // 告知子窗口初始加载类型（语音=700/视频=701），data 带 mediaType 供窗口初始化 UI
          await this._emitSafe(CALL_LOADEDS_EVENT, {
            type: mediaType === "voice" ? CallType.RTC_START_AUDIO_CALL.code : CallType.RTC_START_VIDEO_CALL.code,
            data: mediaType
          });
        } catch (err) {
          logger.error("call", "检查在线状态失败", err);
          ElMessage.error("无法检查在线状态");
        }
        return;
      }

      // 群聊
      if (current.chatType === MessageType.GROUP_MESSAGE.code) {
        // 房间号必须是**群 ID**（会话对象里是 toId），不能用 chatId：
        // 1. chatId 是"会话"的主键，每个成员各有一行、值都不同——用它当房间号，同一个群的两个人
        //    会进到两个不同的房间，谁也见不到谁；
        // 2. 通话结束后 im-live 按房间号往群里发通话记录，群 ID 不对会撞 im_session 的外键
        //    （fk_im_session_group：group_id 在 im_group_base 里不存在）。
        const groupId = String(current.toId ?? "");
        if (!groupId) {
          ElMessage.error("群信息缺失，无法发起群通话");
          return;
        }
        // 群房间号 call-group-<groupId>-<uuid>：自描述（看名即知群聊及所属群）+ 每通唯一；能否入会由服务端按群成员校验
        this.roomId = newGroupRoomId(groupId);
        // group call: 隐藏/传参按需要
        const ok = await this._createAndReadyWindow(
          "正在通话中",
          "/groupcall",
          {
            show: true,
            waitTimeoutMs: 6000
          },
          true
        );
        if (!ok) {
          ElMessage.error("创建群聊通话窗口失败");
        }
        return;
      }
    },

    /* ---------- 处理收到的通话消息 ---------- */
    async handleCallMessage(data: any) {
      if (!data || typeof data.type !== "number") return;

      // 通话状态唯一走服务端权威帧 call.state(710)。旧 relay 的 700-708 下行在 authoritative
      // 模式下不再下发（im-message 的 CallIntentRouter 只把上行意图转状态机、不再 P2P 转发），
      // 故此处只分发 710；来电弹窗/收尾均由 handleCallState 负责。
      if (data.type === CallType.RTC_CALL_STATE.code) {
        await this.handleCallState(data as CallStateFrame);
      }
    },

    /* ---------- 阶段2：镜像服务端权威状态帧 call.state ---------- */

    /**
     * 主窗口镜像服务端权威帧 call.state。真相在服务端，本地只按顺序做：
     * seq 去重 → 陈旧/孤立防护 → 帧归属（一次只镜像一通电话）→ 来电唤起 / 多端协同 / ENDED 收敛 →
     * 转发给通话窗口。每一步是一个独立方法，本方法只读作一条流水线。
     */
    async handleCallState(frame: CallStateFrame) {
      // proto 下行把 Java Long 序列化为字符串（seq:"1"），入口归一为 number（曾因严检把帧全丢）
      if (frame) frame.seq = Number(frame.seq);
      if (!frame?.roomId || !frame?.callId || !Number.isFinite(frame.seq) || frame.seq <= 0) return;

      const seq = this._classifyFrameSeq(frame);
      if (seq === "stale") return;
      if (seq === "resend") {
        await this._forwardFrame(frame); // 同 seq 重发：主窗口已处理过，只转发给可能没见过的子窗口
        return;
      }

      const self = await this._resolveSelfUserId();
      const isCallee = !!self && String(frame.initiatorId ?? "") !== self;
      const ringing =
        frame.sessionState === CallSessionState.INVITING || frame.sessionState === CallSessionState.RINGING;

      // 诊断入口：帧到达即打点（跨端排障用）。isCallee=false→本机身份解析错；
      // ageMs 很大→本机时钟与服务端偏差过大，会被下面的陈旧帧防御丢弃（被叫不弹窗）。
      logger.debug("call", "收到 call.state 帧", {
        callId: frame.callId,
        seq: frame.seq,
        sessionState: frame.sessionState,
        isCallee,
        self,
        initiatorId: frame.initiatorId,
        ageMs: Number.isFinite(Number(frame.timestamp)) ? Date.now() - Number(frame.timestamp) : undefined
      });

      if (await this._shouldIgnoreFrame(frame)) return;
      if (!(await this._claimFrameOwnership(frame, self, isCallee, ringing))) return;

      if (isCallee && ringing) await this._onIncomingCallState(frame, self);
      await this._reconcileAnsweredElsewhere(frame, isCallee);
      await this._settleIfEnded(frame, isCallee);

      await this._forwardFrame(frame);
    },

    /** 转发一帧给通话窗口（若开着），它按帧起停媒体与渲染。 */
    _forwardFrame(frame: CallStateFrame) {
      return this._emitSafe(CALL_LOADED_EVENT, { type: CallType.RTC_CALL_STATE.code, data: frame });
    },

    /**
     * seq 去重（按 callId，允许多通电话帧交错，不能用单个「最后 callId」游标）：
     * fresh=新帧正常处理，resend=同 seq 重发（STATE_SYNC 快照）仅转发，stale=更旧 seq 丢弃。
     */
    _classifyFrameSeq(frame: CallStateFrame): "fresh" | "resend" | "stale" {
      const previousSeq = callStateCursor.lastSeq(frame.callId);
      if (callStateCursor.accept(frame.callId, frame.seq)) return "fresh";
      logger.debug("call", "丢弃过期 call.state 帧", { callId: frame.callId, seq: frame.seq });
      return frame.seq === previousSeq ? "resend" : "stale";
    },

    /**
     * 两道忽略防御，返回 true=丢弃此帧：
     * ①孤立 ENDED——重连积压只剩一帧 ENDED、又无本地上下文（没见过这通、也没任何窗口），不再弹过期通知；
     * ②陈旧帧（>90s）——积压历史帧：旧 INVITING 弹陈旧来电/劫持状态，旧 ENDED 更阴险（同对用户 roomId 相同，
     *   穿透通话窗 roomId 守卫，拨打瞬间弹「对方忙线中」并关掉新窗）。STATE_SYNC 重发帧 timestamp 新鲜不受影响。
     */
    async _shouldIgnoreFrame(frame: CallStateFrame): Promise<boolean> {
      if (
        frame.sessionState === CallSessionState.ENDED &&
        guard.activeCallId !== frame.callId &&
        guard.notifiedCallId !== frame.callId &&
        guard.answeredElsewhereCallId !== frame.callId
      ) {
        const [callWindow, incomingWindow] = await Promise.all([
          getWindow(StoresEnum.CALL, false),
          getWindow(StoresEnum.CALLACCEPT, false)
        ]);
        if (!callWindow && !incomingWindow) {
          logger.debug("call", "忽略无本地通话上下文的 ENDED 帧", { callId: frame.callId, reason: frame.endReason });
          return true;
        }
      }
      const frameAt = Number(frame.timestamp);
      if (Number.isFinite(frameAt) && frameAt > 0 && Date.now() - frameAt > 90_000) {
        logger.warn("call", "忽略陈旧 call.state 帧", {
          callId: frame.callId,
          sessionState: frame.sessionState,
          ageMs: Date.now() - frameAt
        });
        return true;
      }
      return false;
    },

    /**
     * 帧归属：一次只镜像一通电话（服务端帧按「人」下发，忙线即拒会混入别的通话的帧）。
     * 返回 false=属于别的通话/已忙线回拒，调用方中止；true=本通话，已刷新活跃标记。
     */
    async _claimFrameOwnership(
      frame: CallStateFrame,
      self: string,
      isCallee: boolean,
      ringing: boolean
    ): Promise<boolean> {
      if (guard.activeCallId && frame.callId !== guard.activeCallId) {
        if (Date.now() - guard.activeFrameAt <= ACTIVE_CALL_STALE_MS) {
          // 是否占线以窗口为准，不能只信可能漏收 ENDED 后残留的 activeCallId
          // （否则空闲端收到下一通 INVITING 会主动回 REJECT，「一拨就忙/对面不弹窗」）。
          if (isCallee && ringing) {
            const [callWindow, incomingWindow] = await Promise.all([
              getWindow(StoresEnum.CALL, false),
              getWindow(StoresEnum.CALLACCEPT, false)
            ]);
            if (callWindow || incomingWindow) {
              this._sendBusyReject(frame, self);
              return false;
            }
            logger.warn("call", "释放无通话窗口的残留 activeCallId", {
              staleCallId: guard.activeCallId,
              incomingCallId: frame.callId
            });
            guard.activeCallId = "";
            guard.notifiedCallId = "";
          } else {
            return false; // 其余外部帧（尤其忙线瞬时会话的 ENDED）不能拆掉当前通话
          }
        }
        guard.activeCallId = ""; // 活跃通话长期无帧（ENDED 丢失等）：视为已死，让位
      }
      if (!guard.activeCallId && frame.sessionState !== CallSessionState.ENDED) {
        guard.activeCallId = frame.callId;
      }
      guard.activeFrameAt = Date.now();
      return true;
    },

    /**
     * 多端收铃协同（对齐微信）：本机还在振铃、通话却已进入接通链路 → 是其他设备接的，
     * 收起来电窗并提示；这通后续 ENDED 对本机静默。接听窗先经 Tauri 事件声明「本机接听」再建窗，
     * 仅检查窗口会有竞态（ESTABLISHING 可能早于窗口创建完成），故三个标记一起判。
     */
    async _reconcileAnsweredElsewhere(frame: CallStateFrame, isCallee: boolean) {
      if (
        isCallee &&
        (frame.sessionState === CallSessionState.ESTABLISHING || frame.sessionState === CallSessionState.ACTIVE) &&
        guard.notifiedCallId === frame.callId &&
        guard.acceptedLocallyCallId !== frame.callId &&
        guard.answeredElsewhereCallId !== frame.callId &&
        !(await getWindow(StoresEnum.CALL, false))
      ) {
        guard.answeredElsewhereCallId = frame.callId;
        try {
          await CloseCallAcceptWindow();
        } catch (err) {
          logger.warn("call", "关闭接听窗口失败", err);
        }
        ElMessage.info("已在其他设备接听");
      }
    },

    /** ENDED 收敛：清标记 + 关接听窗 + 用户提示（其他设备接的那通静默）+ 幽灵通话窗兜底强关。 */
    async _settleIfEnded(frame: CallStateFrame, isCallee: boolean) {
      if (frame.sessionState !== CallSessionState.ENDED) return;
      guard.notifiedCallId = "";
      guard.activeCallId = "";
      if (guard.acceptedLocallyCallId === frame.callId) guard.acceptedLocallyCallId = "";
      try {
        await CloseCallAcceptWindow();
      } catch (err) {
        logger.warn("call", "关闭接听窗口失败", err);
      }
      if (guard.answeredElsewhereCallId === frame.callId) {
        guard.answeredElsewhereCallId = ""; // 其他设备接的那通结束了：本机不打扰
      } else {
        this._notifyCallEnded(frame, isCallee);
      }
      // 幽灵窗口自愈：通话窗理应收到转发帧后自关；尸体窗没自关则延迟兜底强关，
      // 否则残留窗口会让后续拨打一直被「当前已有通话」拦截。已自关则 no-op。
      setTimeout(() => {
        CloseCallWindow().catch(err => logger.debug("call", "ENDED 兜底关窗跳过", err));
      }, 1500);
    },

    /**
     * 统一上行通话信令（VIDEO_MESSAGE 1002 信封）。ringing / reject / busy 等瞬时意图共用同一封装：
     * requestId 复用 messageTempId 供服务端去重，callMediaType 固定视频，其余语义走 body。尽力而为，失败只告警。
     */
    _emitCallSignal(type: number, from: string, toId: string, body?: Record<string, unknown>) {
      const now = Date.now();
      const requestId = `call-${type}-${now}-${from}`;
      void useWsClient()
        .send({
          code: MessageType.VIDEO_MESSAGE.code,
          requestId,
          deviceType: resolveDeviceType(),
          data: {
            fromId: from,
            toId,
            type,
            messageType: MessageType.VIDEO_MESSAGE.code,
            messageContentType: MessageContentType.CALL_RECORD.code,
            messageTempId: requestId,
            messageTime: now,
            messageBody: { callMediaType: CallMediaType.VIDEO.code, ...(body ?? {}) }
          }
        })
        .catch(err => {
          logger.warn("call", `发送通话信令失败 type=${type}`, err);
        });
    },

    /** 忙线自动回拒：正在通话中收到第二路来电的振铃帧（服务端竞态窗口漏拦时的端上兜底）。 */
    _sendBusyReject(frame: CallStateFrame, self: string) {
      const callerId = String(frame.initiatorId ?? "");
      if (!callerId || guard.notifiedCallId === frame.callId) return;
      guard.notifiedCallId = frame.callId; // 复用幂等标记：同一通只回拒一次
      logger.info("call", "忙线自动回拒第二路来电", { roomId: frame.roomId, caller: callerId });
      // 呼叫等待提示音：通话中有第二路来电（当前仍自动拒接，接听第二路需 hold 协议+UI）
      alertPlayer.play(AudioEnum.WAITING_ALERT);
      this._emitCallSignal(CallType.RTC_REJECT.code, self, callerId, {
        initiatorId: callerId,
        callResult: CallResult.REJECTED.code
      });
    },

    /** 被叫收到 INVITING/RINGING 帧：弹来电窗（幂等）并回执 709，驱动服务端 INVITING→RINGING。 */
    async _onIncomingCallState(frame: CallStateFrame, self: string) {
      if (guard.notifiedCallId === frame.callId) return;
      guard.notifiedCallId = frame.callId;

      const callerId = String(frame.initiatorId ?? "");
      // 被叫从 INVITING 帧回读不透明房间号（主叫生成），入房/帧归属都用它，不再按 userId 推算
      this.roomId = frame.roomId;
      // calldata 保持旧 relay 的形状：接听后通话窗口的既有 handler（连媒体→回 accept）原样复用
      this.calldata = {
        fromId: callerId,
        toId: self,
        roomId: frame.roomId,
        callId: frame.callId,
        type: CallType.RTC_START_VIDEO_CALL.code,
        mediaType: frame.mediaType
      };
      this.friendInfo = { ...(chatStore.handleGetChat(callerId) ?? {}), id: callerId };
      const selfUserId = await this._snapshotSelf();
      if (!selfUserId) {
        ElMessage.error("无法识别当前用户，不能接听通话");
        return;
      }
      try {
        await CreateCallAcceptWindow();
      } catch (err) {
        logger.error("call", "创建接听窗口失败", err);
      }
      this._sendRingingSignal(callerId, selfUserId);
    },

    /** ENDED 帧的用户反馈：正常结束播挂断音、忙线播忙线音，其余文案对齐旧 relay 各分支。 */
    _notifyCallEnded(frame: CallStateFrame, isCallee: boolean) {
      const reason = frame.endReason;
      if (reason === CallResult.COMPLETED.code) {
        alertPlayer.play(AudioEnum.HANGUP_ALERT); // 通话正常结束：挂断提示音（双方）
      } else if (reason === CallResult.CANCELED.code && isCallee) {
        ElMessage.error("对方已取消");
      } else if (reason === CallResult.REJECTED.code && !isCallee) {
        ElMessage.error("对方已拒绝");
        alertPlayer.play(AudioEnum.REJECT_ALERT); // 主叫侧：拒接提示音
      } else if (reason === CallResult.NO_ANSWER.code && !isCallee) {
        ElMessage.error("对方无应答");
        alertPlayer.play(AudioEnum.TIMEOUT_ALERT); // 主叫侧：无人接听提示音
      } else if (reason === CallResult.BUSY.code && !isCallee) {
        ElMessage.error("对方忙线中，请稍后再拨");
        alertPlayer.play(AudioEnum.BUSY_ALERT); // 主叫侧：忙线提示音
      } else if (reason === CallResult.FAILED.code) {
        ElMessage.error("通话失败");
        alertPlayer.play(AudioEnum.FAILED_ALERT); // 通话失败提示音
      }
    },

    /** 振铃回执（709）：告知状态机来电 UI 已弹出，主叫侧可展示「对方振铃中」。尽力而为。 */
    _sendRingingSignal(callerId: string, self: string) {
      this._emitCallSignal(CallType.RTC_RINGING.code, self, callerId, { initiatorId: callerId });
    },

    /* ---------- 接受通话（接听按钮） ---------- */
    async handleShowCallWindow() {
      const callId = String(this.calldata?.callId ?? "");
      if (callId) {
        await this._emitLocalAcceptIntent(callId, true);
      }
      try {
        const ok = await this._createAndReadyWindow("正在通话中", "/singlecall", { show: true, waitTimeoutMs: 3000 });
        if (!ok) {
          if (callId) await this._emitLocalAcceptIntent(callId, false);
          ElMessage.error("创建通话窗口失败");
          return;
        }
        await this._emitSafe(CALL_LOADED_EVENT, { type: CallType.RTC_START_VIDEO_CALL.code, data: this.calldata });
        await CloseCallAcceptWindow();
      } catch (err) {
        if (callId) await this._emitLocalAcceptIntent(callId, false);
        logger.error("call", "显示通话窗口失败", err);
      }
    },

    /** 主窗口接收接听窗的本机接听意图，消除跨 WebView 的窗口创建竞态。 */
    handleLocalAcceptIntent(event: CallLocalAcceptEvent) {
      const callId = String(event?.callId ?? "");
      if (!callId) return;
      if (event.accepted) {
        guard.acceptedLocallyCallId = callId;
      } else if (guard.acceptedLocallyCallId === callId) {
        guard.acceptedLocallyCallId = "";
      }
    },

    async _emitLocalAcceptIntent(callId: string, accepted: boolean) {
      try {
        await emitTo(StoresEnum.MAIN, CALL_LOCAL_ACCEPT_EVENT, { callId, accepted } satisfies CallLocalAcceptEvent);
      } catch (err) {
        logger.warn("call", "同步本机接听状态失败", err);
      }
    },

    /* ---------- 拒绝通话（拒绝按钮） ---------- */
    async handleCloseCallWindow() {
      try {
        await CloseCallAcceptWindow();
      } catch (err) {
        logger.warn("call", "关闭接听窗口失败", err);
      }
      // 被叫拒接：直接往网络发 RTC_REJECT，让主叫立即知道被拒（服务端据此下发 ENDED 权威帧）。
      // 拒接时本机通话窗口尚未打开，故无需再发内部 CALL_LOADED_EVENT。
      await this._sendRejectSignal();
    },

    /** 被叫拒接：发 RTC_REJECT（initiatorId=原主叫，供服务端/CDR 视角判定）。 */
    async _sendRejectSignal() {
      const self = await this._resolveSelfUserId();
      const caller = String(this.calldata?.fromId ?? "");
      if (!self || !caller) {
        logger.warn("call", "拒接缺少 self/caller，跳过网络发送");
        return;
      }
      this._emitCallSignal(CallType.RTC_REJECT.code, self, caller, {
        initiatorId: caller,
        callResult: CallResult.REJECTED.code
      });
    },

    /** 解析本人身份（userStore → 登录持久化 → 通话快照，口径见 resolveCallIdentity）。 */
    async _computeIdentity() {
      const userStore = useUserStore();
      const accessToken = await userStore.getAccess().catch(() => null);
      return resolveCallIdentity({
        live: userStore.userInfo,
        existing: this.selfInfo,
        persistedUserId: storage.get<string>("userId", ""),
        accessToken
      });
    },

    /** 只读解析本人 userId（不落快照，用于帧处理热路径）。 */
    async _resolveSelfUserId(): Promise<string> {
      return (await this._computeIdentity()).userId;
    },

    /**
     * 解析并把本人资料快照进 store，随 persist 一起带进通话窗口。
     * 通话窗口自己的 userStore 是空的，不带过去就只能显示「用户-10001」。
     */
    async _snapshotSelf() {
      const identity = await this._computeIdentity();
      if (!identity.userId) {
        logger.warn("call", "无法解析本人 userId，取消创建通话窗口");
      }
      this.selfInfo = identity;
      return identity.userId;
    },

    /* ---------- helper: 创建并等待通话窗口准备就绪 ---------- */
    async _createAndReadyWindow(
      title: string,
      route: string,
      opts?: { show?: boolean; waitTimeoutMs?: number },
      isFullScreen: boolean = false
    ): Promise<boolean> {
      const selfUserId = await this._snapshotSelf();
      if (!selfUserId) {
        return false;
      }
      try {
        // 先挂监听再建窗口：反过来的话，子窗口挂载即发的 call-ready 可能赶在监听注册之前，
        // 事件没有回放，这一等就只能等到超时（"创建群聊通话窗口失败"）。
        const timeout = opts?.waitTimeoutMs ?? 3000;
        const ready = waitForWindowReady(StoresEnum.CALL, timeout);
        await CreateCallWindow(title, route, opts?.show ?? true, isFullScreen);
        await ready;
        return true;
      } catch (err) {
        logger.error("call", "创建通话窗口失败", err);
        return false;
      }
    },

    /* ---------- helper: 安全发送事件到子窗口 ---------- */
    async _emitSafe(event: string, payload: any) {
      try {
        await emitTo(StoresEnum.CALL, event, payload);
      } catch (err) {
        logger.warn("call", `发送事件失败：${event}`, err);
      }
    }
  },
  persist: [
    {
      key: `${StoresEnum.CALL}_local`,
      paths: ["friendInfo", "calldata", "roomId", "selfInfo"],
      storage: localStorage
    },
    {
      key: `${StoresEnum.CALL}_session`,
      paths: [],
      storage: sessionStorage
    }
  ]
});
