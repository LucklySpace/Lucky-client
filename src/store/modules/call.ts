import { resolveDeviceType } from "@/utils/deviceType";
import { defineStore } from "pinia";
import { ElMessage } from "element-plus";
import { CallMediaType, CallResult, CallSessionState, CallType, MessageContentType, MessageType, StoresEnum, type CallStateFrame } from "@/constants";
import { emitTo } from "@tauri-apps/api/event";
import {
  CloseCallAcceptWindow,
  CreateCallAcceptWindow,
  CreateCallWindow,
  waitForWindowReady
} from "@/windows/call";
import { getWindow } from "@/windows/utils";
import { useChatStore } from "@/store/modules/chat";
import { useUserStore } from "@/store/modules/user";
import { useWsClient } from "@/netcore/useWsClient";
import api from "@/api";
import type { Participant } from "@/types/env";
import { logger } from "@/hooks/useLogger";
import { storage } from "@/utils/Storage";
import { resolveCallIdentity } from "@/views/call/services/callIdentity";
import { CallStateCursor } from "@/views/call/services/callStateCursor";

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
  layoutMode: "grid" | "speaker" | "right-list";
  participants: Participant[];
  isScreenShared: boolean;
  hostId: string | undefined;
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
/** 已为哪通电话弹过来电窗/发过振铃回执（幂等，重复帧不再弹）。 */
let incomingNotifiedCallId = "";

/**
 * 当前活跃通话（帧归属守卫）：一次只镜像一通电话。
 * 服务端帧按「人」下发而非按「通话」——忙线即拒等场景会收到**别的通话**的帧，
 * 若不做归属判断，外部通话的 ENDED 会把当前通话拆掉。
 * 活跃标记随本通话的帧刷新；长期无帧（ENDED 丢失等）按陈旧让位给新通话。
 */
let activeCallId = "";
let activeFrameAt = 0;
const ACTIVE_CALL_STALE_MS = 90_000;
/** 本机接听了哪通电话（由接听窗通过 Tauri 事件同步给主窗口）。 */
let acceptedLocallyCallId = "";
/** 已按「其他设备接听」收尾的通话：后续 ENDED 静默，不再打扰。 */
let answeredElsewhereCallId = "";

export const useCallStore = defineStore(StoresEnum.CALL, {
  state: (): State => ({
    friendInfo: {},
    state: 0,
    calldata: {},
    roomId: "",
    selfInfo: null,
    layoutMode: "grid",
    participants: [],
    isScreenShared: false,
    hostId: undefined
  }),
  getters: {
    localParticipant: state => state.participants.find(p => p.isLocal),
    participantCount: state => state.participants.length,
    getFriendAvatar(): any {
      return this.friendInfo?.avatar;
    }
  },
  actions: {
    /* ---------- 发起通话 ---------- */
    async handleCreateCallMessage() {
      const current = chatStore.currentChat;
      if (!current) return;

      // 以真实窗口作为本机是否占线的依据。activeCallId 只是下行帧镜像，若上一通的
      // ENDED 恰好丢失，它可能残留 90 秒并把下一通自己的 INVITING 当成“外部通话”。
      const [callWindow, incomingWindow] = await Promise.all([
        getWindow(StoresEnum.CALL, false),
        getWindow(StoresEnum.CALLACCEPT, false)
      ]);
      if (callWindow || incomingWindow) {
        ElMessage.warning("当前已有通话，请先结束后再拨");
        return;
      }
      activeCallId = "";
      activeFrameAt = 0;
      incomingNotifiedCallId = "";
      acceptedLocallyCallId = "";
      answeredElsewhereCallId = "";

      // 单聊
      if (current.chatType === MessageType.SINGLE_MESSAGE.code) {
        // 对端 userId 在会话对象里是 toId；friendInfo.id 是通话链路自己的口径（single/accept 都读它），
        // 这里显式补齐，别指望会话对象上恰好挂着一个 id 字段（Chats 里根本没有）。
        this.friendInfo = { ...current, id: String(current.toId ?? "") };
        try {
          const online = await api.GetOnline({ userId: this.friendInfo.id });
          if (!online) {
            ElMessage.error("对方不在线");
            return;
          }

          const ok = await this._createAndReadyWindow("正在通话中", "/singlecall", { show: true, waitTimeoutMs: 3000 });
          if (!ok) {
            ElMessage.error("创建通话窗口失败");
            return;
          }

          // 告知子窗口初始加载类型
          await this._emitSafe(CALL_LOADEDS_EVENT, { type: CallType.RTC_START_VIDEO_CALL.code, data: "" });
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
        this.roomId = groupId;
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

      // 阶段2 权威状态帧（server-authored）：不走旧 relay 分支，单独镜像
      if (data.type === CallType.RTC_CALL_STATE.code) {
        await this.handleCallState(data as CallStateFrame);
        return;
      }

      // 仅处理 RTC 相关类型（700 语音与 701 视频同入口；此前从 701 起筛把语音来电漏掉了）
      if (data.type < CallType.RTC_START_AUDIO_CALL.code || data.type > CallType.RTC_CANDIDATE.code) {
        return;
      }

      this.calldata = data;

      // 映射事件处理器（将逻辑拆成小函数，便于维护）
      const handlers = new Map<number, () => Promise<void>>();

      const onIncomingLegacyCall = async () => {
        // 后端把通话邀请回显给发送方本人（多端同步用）。主叫本机已经开了通话窗，
        // 若不识别自己的回显就会又弹一个「来电邀请」窗——两个窗同屏。只有真正的被叫（fromId≠自己）才弹。
        const self = await this._resolveSelfUserId();
        if (self && String(data.fromId ?? "") === self) {
          return;
        }
        // 收到通话请求：准备 main call window（隐藏） + 弹出 accept 窗口
        // 主叫的 userId 以来电报文为准（会话可能还没建），friendInfo.id 是通话链路统一的对端口径
        this.friendInfo = { ...(chatStore.handleGetChat(data.fromId) ?? {}), id: String(data.fromId ?? "") };
        // 来电提示窗是独立 WebView，不会继承主窗口的 userStore。开窗前先固化本人身份，
        // 否则在提示窗点击接听时会把 P2P 房间算成 p2p--<caller>，被 im-live 拒绝入会。
        const selfUserId = await this._snapshotSelf();
        if (!selfUserId) {
          ElMessage.error("无法识别当前用户，不能接听通话");
          return;
        }
        // const mainOk = await this._createAndReadyWindow("正在通话中", "/singlecall", { show: false });
        // if (!mainOk) {
        //   logger.warn("主通话窗口创建失败，但仍尝试显示接听窗口");
        // }
        try {
          await CreateCallAcceptWindow();
        } catch (err) {
          logger.error("call", "创建接听窗口失败", err);
        }
      };
      // 语音(700)/视频(701) 来电同一处理（桌面端通话窗口统一按视频 UI 渲染）
      handlers.set(CallType.RTC_START_AUDIO_CALL.code, onIncomingLegacyCall);
      handlers.set(CallType.RTC_START_VIDEO_CALL.code, onIncomingLegacyCall);

      handlers.set(CallType.RTC_ACCEPT.code, async () => {
        await this._emitSafe(CALL_LOADED_EVENT, { type: CallType.RTC_ACCEPT.code, data });
      });

      handlers.set(CallType.RTC_REJECT.code, async () => {
        ElMessage.error("对方已拒绝");
        await this._emitSafe(CALL_LOADED_EVENT, { type: CallType.RTC_REJECT.code, data });
      });

      handlers.set(CallType.RTC_FAILED.code, async () => {
        ElMessage.error("通话失败");
        await this._emitSafe(CALL_LOADED_EVENT, { type: CallType.RTC_FAILED.code, data });
      });

      handlers.set(CallType.RTC_HANGUP.code, async () => {
        ElMessage.error("对方已挂断");
        await this._emitSafe(CALL_LOADED_EVENT, { type: CallType.RTC_HANGUP.code, data });
      });

      handlers.set(CallType.RTC_CANCEL.code, async () => {
        ElMessage.error("对方已取消");
        try {
          await CloseCallAcceptWindow();
        } catch (err) {
          logger.warn("call", "关闭接听窗口失败", err);
        }
        await this._emitSafe(CALL_LOADED_EVENT, { type: CallType.RTC_CANCEL.code, data });
      });

      const h = handlers.get(data.type);
      if (h) {
        try {
          await h();
        } catch (err) {
          logger.error("call", "通话消息处理失败", err);
        }
      } else {
        logger.debug("call", "未处理的通话类型", data.type);
      }
    },

    /* ---------- 阶段2：镜像服务端权威状态帧 call.state ---------- */

    /**
     * 主窗口对 call.state 的职责：乱序防护、来电唤起（弹接听窗 + 回执振铃）、
     * ENDED 收敛（关接听窗 + 提示），并把每一帧原样转发给通话窗口——
     * 通话状态的真相在服务端，本地不再自己推导。
     */
    async handleCallState(frame: CallStateFrame) {
      // proto 下行链路把 Java Long 按 proto3 JSON 映射序列化为**字符串**（seq:"1"）。
      // 这里归一化为 number——曾因 typeof 严检把所有 call.state 帧静默丢弃（被叫不弹窗）。
      if (frame) frame.seq = Number(frame.seq);
      if (!frame?.roomId || !frame?.callId || !Number.isFinite(frame.seq) || frame.seq <= 0) return;
      // 服务端同 seq 重试与不同通话帧会交错；按 callId 去重，不能用单个“最后 callId”游标。
      const previousSeq = callStateCursor.lastSeq(frame.callId);
      if (!callStateCursor.accept(frame.callId, frame.seq)) {
        logger.debug("call", "丢弃过期 call.state 帧", { callId: frame.callId, seq: frame.seq });
        // STATE_SYNC 会按原 seq 返回当前快照。主窗口已经处理过它，但新建的通话窗口可能没见过；
        // 相同 seq 仍转发给子窗口，由子窗口自己的游标决定是否应用。更旧 seq 不转发。
        if (frame.seq === previousSeq) {
          await this._emitSafe(CALL_LOADED_EVENT, { type: CallType.RTC_CALL_STATE.code, data: frame });
        }
        return;
      }

      const self = await this._resolveSelfUserId();
      const isCallee = !!self && String(frame.initiatorId ?? "") !== self;
      const ringingFrame =
        frame.sessionState === CallSessionState.INVITING || frame.sessionState === CallSessionState.RINGING;

      // 重连积压可能只剩一帧 ENDED。主窗口没有见过这通电话、也没有任何通话窗口时，
      // 这是孤立的历史收尾，不应再弹“对方已取消/拒绝”等过期通知。
      if (
        frame.sessionState === CallSessionState.ENDED &&
        activeCallId !== frame.callId &&
        incomingNotifiedCallId !== frame.callId &&
        answeredElsewhereCallId !== frame.callId
      ) {
        const [callWindow, incomingWindow] = await Promise.all([
          getWindow(StoresEnum.CALL, false),
          getWindow(StoresEnum.CALLACCEPT, false)
        ]);
        if (!callWindow && !incomingWindow) {
          logger.debug("call", "忽略无本地通话上下文的 ENDED 帧", {
            callId: frame.callId,
            reason: frame.endReason
          });
          return;
        }
      }

      // 陈旧来电防御：断线重连后可能收到积压的历史 INVITING/RINGING（实测一次涌入 8 通旧邀请）。
      // 服务端振铃至多 35s，超时效的来电帧只可能属于早已结束的通话——直接忽略，
      // 否则会弹陈旧来电窗/劫持本地状态（表现为之后拨打「一打就忙线」）。
      // 窗口取 90s：容忍常见时钟偏差，仍能拦住积压帧（timestamp 经 proto 链路可能是字符串）。
      if (ringingFrame) {
        const frameAt = Number(frame.timestamp);
        if (Number.isFinite(frameAt) && frameAt > 0 && Date.now() - frameAt > 90_000) {
          logger.warn("call", "忽略陈旧来电帧", { callId: frame.callId, ageMs: Date.now() - frameAt });
          return;
        }
      }

      // —— 帧归属：一次只镜像一通电话 ——
      if (activeCallId && frame.callId !== activeCallId) {
        if (Date.now() - activeFrameAt <= ACTIVE_CALL_STALE_MS) {
          // 真正是否占线以窗口为准，不能只信可能漏收 ENDED 后残留的 activeCallId。
          // 否则空闲端收到下一通 INVITING 会主动回 REJECT，表现为“一拨就忙/对面不弹窗”。
          if (isCallee && ringingFrame) {
            const [callWindow, incomingWindow] = await Promise.all([
              getWindow(StoresEnum.CALL, false),
              getWindow(StoresEnum.CALLACCEPT, false)
            ]);
            if (callWindow || incomingWindow) {
              await this._sendBusyReject(frame, self);
              return;
            }
            logger.warn("call", "释放无通话窗口的残留 activeCallId", {
              staleCallId: activeCallId,
              incomingCallId: frame.callId
            });
            activeCallId = "";
            incomingNotifiedCallId = "";
          } else {
            // 其余外部帧（尤其忙线瞬时会话的 ENDED）不能拆掉当前通话。
            return;
          }
        }
        // 活跃通话长期无帧（ENDED 帧丢失等）：视为已死，让位给新通话
        activeCallId = "";
      }
      if (!activeCallId && frame.sessionState !== CallSessionState.ENDED) {
        activeCallId = frame.callId;
      }
      activeFrameAt = Date.now();

      if (isCallee && ringingFrame) {
        await this._onIncomingCallState(frame, self);
      }

      // 多端收铃协同（对齐微信）：本机还在振铃、通话却已进入接通链路 → 是其他设备接的，
      // 收起来电窗并提示；这通电话后续的 ENDED 对本机静默。
      // 接听窗先通过 Tauri 事件声明“本机接听”，再创建通话窗。仅检查窗口会有竞态：
      // ESTABLISHING 可能在窗口创建完成前到达，从而误报“已在其他设备接听”。
      if (
        isCallee &&
        (frame.sessionState === CallSessionState.ESTABLISHING || frame.sessionState === CallSessionState.ACTIVE) &&
        incomingNotifiedCallId === frame.callId &&
        acceptedLocallyCallId !== frame.callId &&
        answeredElsewhereCallId !== frame.callId &&
        !(await getWindow(StoresEnum.CALL, false))
      ) {
        answeredElsewhereCallId = frame.callId;
        try {
          await CloseCallAcceptWindow();
        } catch (err) {
          logger.warn("call", "关闭接听窗口失败", err);
        }
        ElMessage.info("已在其他设备接听");
      }

      if (frame.sessionState === CallSessionState.ENDED) {
        incomingNotifiedCallId = "";
        activeCallId = "";
        if (acceptedLocallyCallId === frame.callId) acceptedLocallyCallId = "";
        try {
          await CloseCallAcceptWindow();
        } catch (err) {
          logger.warn("call", "关闭接听窗口失败", err);
        }
        if (answeredElsewhereCallId === frame.callId) {
          answeredElsewhereCallId = ""; // 其他设备接的那通结束了：本机不打扰
        } else {
          this._notifyCallEnded(frame, isCallee);
        }
      }

      // 本通话的每一帧都转发给通话窗口（若开着）：它按帧起停媒体与渲染
      await this._emitSafe(CALL_LOADED_EVENT, { type: CallType.RTC_CALL_STATE.code, data: frame });
    },

    /** 忙线自动回拒：正在通话中收到第二路来电的振铃帧（服务端竞态窗口漏拦时的端上兜底）。 */
    async _sendBusyReject(frame: CallStateFrame, self: string) {
      const callerId = String(frame.initiatorId ?? "");
      if (!callerId || incomingNotifiedCallId === frame.callId) return;
      incomingNotifiedCallId = frame.callId; // 复用幂等标记：同一通只回拒一次
      logger.info("call", "忙线自动回拒第二路来电", { roomId: frame.roomId, caller: callerId });
      const now = Date.now();
      const messageTempId = `call-busy-${now}-${self}`;
      try {
        useWsClient().send({
          code: MessageType.VIDEO_MESSAGE.code,
          requestId: messageTempId,
          deviceType: resolveDeviceType(),
          data: {
            fromId: self,
            toId: callerId,
            type: CallType.RTC_REJECT.code,
            messageType: MessageType.VIDEO_MESSAGE.code,
            messageContentType: MessageContentType.CALL_RECORD.code,
            messageTempId,
            messageTime: now,
            messageBody: {
              callMediaType: CallMediaType.VIDEO.code,
              initiatorId: callerId,
              callResult: CallResult.REJECTED.code
            }
          }
        });
      } catch (err) {
        logger.warn("call", "忙线回拒发送失败(服务端振铃超时兜底)", err);
      }
    },

    /** 被叫收到 INVITING/RINGING 帧：弹来电窗（幂等）并回执 709，驱动服务端 INVITING→RINGING。 */
    async _onIncomingCallState(frame: CallStateFrame, self: string) {
      if (incomingNotifiedCallId === frame.callId) return;
      incomingNotifiedCallId = frame.callId;

      const callerId = String(frame.initiatorId ?? "");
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
      await this._sendRingingSignal(callerId, selfUserId);
    },

    /** ENDED 帧的用户提示（与旧 relay 各分支的文案对齐；接通正常结束不打扰）。 */
    _notifyCallEnded(frame: CallStateFrame, isCallee: boolean) {
      const reason = frame.endReason;
      if (reason === CallResult.CANCELED.code && isCallee) {
        ElMessage.error("对方已取消");
      } else if (reason === CallResult.REJECTED.code && !isCallee) {
        ElMessage.error("对方已拒绝");
      } else if (reason === CallResult.NO_ANSWER.code && !isCallee) {
        ElMessage.error("对方无应答");
      } else if (reason === CallResult.BUSY.code && !isCallee) {
        ElMessage.error("对方忙线中，请稍后再拨");
      } else if (reason === CallResult.FAILED.code) {
        ElMessage.error("通话失败");
      }
    },

    /** 振铃回执（709）：告知状态机来电 UI 已弹出，主叫侧可展示「对方振铃中」。尽力而为。 */
    async _sendRingingSignal(callerId: string, self: string) {
      const now = Date.now();
      const messageTempId = `call-${CallType.RTC_RINGING.code}-${now}-${self}`;
      try {
        useWsClient().send({
          code: MessageType.VIDEO_MESSAGE.code,
          requestId: messageTempId,
          deviceType: resolveDeviceType(),
          data: {
            fromId: self,
            toId: callerId,
            type: CallType.RTC_RINGING.code,
            messageType: MessageType.VIDEO_MESSAGE.code,
            messageContentType: MessageContentType.CALL_RECORD.code,
            messageTempId,
            messageTime: now,
            messageBody: {
              callMediaType: CallMediaType.VIDEO.code,
              initiatorId: callerId
            }
          }
        });
      } catch (err) {
        logger.warn("call", "发送振铃回执失败(不影响接听)", err);
      }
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
        acceptedLocallyCallId = callId;
      } else if (acceptedLocallyCallId === callId) {
        acceptedLocallyCallId = "";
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
      // 被叫拒接：直接往网络发 RTC_REJECT，让主叫立即知道被拒。
      // 此前只发内部事件（CALL_LOADED_EVENT）给通话窗口——但拒接时通话窗口尚未打开，
      // 事件无人接收 → 主叫收不到拒接、只能干等振铃超时。
      await this._sendRejectSignal();
      await this._emitSafe(CALL_LOADED_EVENT, { type: CallType.RTC_REJECT.code, data: this.calldata });
    },

    /**
     * 被叫拒接：构建并发送 RTC_REJECT 信令（载荷与 lucky-mobile `_buildCallSignal` /
     * lucky-client single.vue `buildCallPayload` **逐字段对齐**，保证跨端一致）。
     */
    async _sendRejectSignal() {
      const self = await this._resolveSelfUserId();
      const caller = String(this.calldata?.fromId ?? "");
      if (!self || !caller) {
        logger.warn("call", "拒接缺少 self/caller，跳过网络发送");
        return;
      }
      const now = Date.now();
      const messageTempId = `call-${CallType.RTC_REJECT.code}-${now}-${self}`;
      const payload = {
        fromId: self,
        toId: caller,
        type: CallType.RTC_REJECT.code,
        messageType: MessageType.VIDEO_MESSAGE.code,
        messageContentType: MessageContentType.CALL_RECORD.code,
        messageTempId,
        messageTime: now,
        messageBody: {
          callMediaType: CallMediaType.VIDEO.code,
          initiatorId: caller, // 被叫拒接：原主叫是对方
          callResult: CallResult.REJECTED.code
        }
      };
      try {
        // WS 上行 VIDEO_MESSAGE(1002)，与 single.vue / mobile 一致，不再走 HTTP
        useWsClient().send({
          code: MessageType.VIDEO_MESSAGE.code,
          requestId: messageTempId,
          deviceType: resolveDeviceType(),
          data: payload
        });
      } catch (err) {
        logger.error("call", "发送拒接信令失败", err);
      }
    },

    /**
     * 把本人资料快照进 store，随 persist 一起带进通话窗口。
     * 通话窗口自己的 userStore 是空的，不带过去就只能显示「用户-10001」。
     */
    async _resolveSelfUserId(): Promise<string> {
      const userStore = useUserStore();
      const accessToken = await userStore.getAccess().catch(() => null);
      return resolveCallIdentity({
        live: userStore.userInfo,
        existing: this.selfInfo,
        persistedUserId: storage.get<string>("userId", ""),
        accessToken
      }).userId;
    },

    async _snapshotSelf() {
      const userStore = useUserStore();
      const accessToken = await userStore.getAccess().catch(() => null);
      const identity = resolveCallIdentity({
        live: userStore.userInfo,
        existing: this.selfInfo,
        persistedUserId: storage.get<string>("userId", ""),
        accessToken
      });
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
