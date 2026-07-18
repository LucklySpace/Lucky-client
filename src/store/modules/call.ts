import { resolveDeviceType } from "@/utils/deviceType";
import { defineStore } from "pinia";
import { ElMessage } from "element-plus";
import { CallMediaType, CallResult, CallType, MessageContentType, MessageType, StoresEnum } from "@/constants";
import { emitTo } from "@tauri-apps/api/event";
import {
  CloseCallAcceptWindow,
  CreateCallAcceptWindow,
  CreateCallWindow,
  waitForWindowReady
} from "@/windows/call";
import { useChatStore } from "@/store/modules/chat";
import { useUserStore } from "@/store/modules/user";
import { useWsClient } from "@/netcore/useWsClient";
import api from "@/api";
import type { Participant } from "@/types/env";
import { logger } from "@/hooks/useLogger";
import { storage } from "@/utils/Storage";
import { resolveCallIdentity } from "@/views/call/services/callIdentity";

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

      // 仅处理 RTC 相关类型
      if (data.type < CallType.RTC_START_VIDEO_CALL.code || data.type > CallType.RTC_CANDIDATE.code) {
        return;
      }

      this.calldata = data;

      // 映射事件处理器（将逻辑拆成小函数，便于维护）
      const handlers = new Map<number, () => Promise<void>>();

      handlers.set(CallType.RTC_START_VIDEO_CALL.code, async () => {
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
      });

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

    /* ---------- 接受通话（接听按钮） ---------- */
    async handleShowCallWindow() {
      try {
        const ok = await this._createAndReadyWindow("正在通话中", "/singlecall", { show: true, waitTimeoutMs: 3000 });
        if (!ok) {
          ElMessage.error("创建通话窗口失败");
          return;
        }
        await this._emitSafe(CALL_LOADED_EVENT, { type: CallType.RTC_START_VIDEO_CALL.code, data: this.calldata });
        await CloseCallAcceptWindow();
      } catch (err) {
        logger.error("call", "显示通话窗口失败", err);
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
