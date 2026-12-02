import { Events } from "@/constants";
import { MessageCode } from "@/constants/MessageCode";
import { globalEventBus } from "@/hooks/useEventBus";
import { logger } from "@/hooks/useLogger";
import { resolveDeviceType } from "@/utils/deviceType";
import type {
  AuthUserIdQuery,
  ChangePasswordPayload,
  LoginPayload,
  QrCodeQuery,
  QrCodeScanPayload,
  SliderCaptchaChallengeQuery,
  SmsSendQuery,
} from "@/types/auth";
import type {
  FriendApprovePayload,
  FriendDeletePayload,
  FriendDetailQuery,
  FriendRemarkPayload,
  FriendRequestPayload,
  FriendSearchPayload,
  GroupCommandUpdatePayload,
  GroupCreatePayload,
  GroupInviteApprovePayload,
  GroupInviteListPayload,
  GroupInviteMembersPayload,
  GroupMemberMutationPayload,
  GroupQueryPayload,
  RelationshipUserQuery,
  UserUpdatePayload,
} from "@/types/business";
import type {
  ChatCreatePayload,
  ChatListPayload,
  ChatOneQuery,
  ChatReadPayload,
  ChatSessionPayload,
} from "@/types/chat";
import type {
  MessageActionPayload,
  MessageHistoryQueryPayload,
  MessageSendPayload,
} from "@/types/message";
import type { OssFileInitPayload, OssIdentifierQuery } from "@/types/oss";
import type { CreateAppealPayload, CreateReportPayload, Punishment } from "@/types/risk";
import { normalizeApiIds } from "@/utils/apiIds";
import { extractListItems } from "@/utils/apiList";
import { normalizeChatCommand } from "@/utils/chatCommand";
import {
  mapGroupDetailVo,
  normalizeGroupBody,
  unwrapGroupMembers,
} from "@/utils/groupCommand";
import type { HttpParams } from "@/utils/Http.ts";
import HttpClient from "@/utils/Http.ts";
import { normalizeMessageAck, normalizeMessageHistoryQuery } from "@/utils/messageCommand";
import { withOssIdentifier } from "@/utils/ossCommand";
import Signer from "@/utils/Sign";
import { storage } from "@/utils/Storage";
import tokenManager from "@/utils/TokenManager";
import { ElMessage } from "element-plus";

// 创建实例，配置 baseURL、headers 与 timeout
const Http = HttpClient.create({
  baseURL: import.meta.env.VITE_API_SERVER,
  headers: { "Content-Type": "application/json" },
  timeout: 20000,
});

// 添加请求拦截器（注入 Token 和签名）
Http.interceptors.request.use(async (config: HttpParams) => {
  // 获取 Token（getAccess 内部按 JWT exp 判定有效性；过期后的刷新由响应侧 401 处理器统一负责）。
  // 兜底 try/catch：令牌读取异常绝不阻断请求发出（宁可无认证发出、由 401 处理，也不能整条链路卡死）。
  let accessToken: string | null = null;
  try {
    accessToken = await tokenManager.getAccess();
  } catch (e) {
    logger.warn("http", "获取 Token 失败，本次请求不带 Authorization", e);
  }
  const lang = storage.get("lang")

  // 注入 Token
  if (accessToken) {
    config.headers = {
      ...config.headers,
      Authorization: `Bearer ${accessToken}`,
    };
  }

  // 语言
  if (lang) {
    config.headers = {
      ...config.headers,
      "Accept-Language": lang,
    };
  }

  // 网关防重放（GatewayAuthFilter）：对非 GET 方法强制校验 X-Nonce + X-Timestamp 请求头，
  // 缺失则 400 MISSING_NONCE_TIMESTAMP。此处对所有请求统一附带（GET 侧网关会跳过校验，无副作用）。
  config.headers = {
    ...config.headers,
    "X-Nonce": Signer.generateNonce(),
    "X-Timestamp": Signer.getTimestamp(),
  };

  if (config.data && !(config.data instanceof FormData) && !(config.data instanceof URLSearchParams)) {
    config.data = normalizeApiIds(config.data);
  }
  if (config.params) {
    config.params = normalizeApiIds(config.params);
  }

  // 接口签名（ApiSignFilter，基于 data 生成 query params）
  const signedParams = Signer.buildSignedParams(
    config.data || {},
    import.meta.env.VITE_APP_ID || "",
    import.meta.env.VITE_APP_SECRET || ""
  );
  config.params = {
    ...config.params,
    ...signedParams,
  };

  return config;
});

type Response = {
  code: number;
  message: string;
  timestamp: number;
  data: any;
};

// 添加响应拦截器（全局错误处理）
Http.interceptors.response.use(async (data: Response) => {
  const code = data?.code;
  const msg = data?.message;
  const rejectWithError = () => Promise.reject(new Error(msg));

  // 0. 无 {code,data} 信封的裸响应：原样透传。
  //    im-business 的接口是 Mono<VO> 直出（如 chat/list → {items:[...]}、好友/群列表等），
  //    不带 {code,data,message} 信封；而 im-auth 等返回 Result 才有信封。旧逻辑只认 code===SUCCESS，
  //    裸响应落到末尾 return null → 会话/好友/群全被吞成空。裸响应交由调用方/extractListItems 解析。
  if (code == null) {
    return data;
  }

  // 1. 成功
  if (code === MessageCode.SUCCESS) {
    return data.data ?? data;
  }

  // 2. 对方离线：业务约定为非错误，接口仍返回数据
  if (code === MessageCode.USER_OFFLINE) {
    return data.data;
  }

  // 3. 鉴权 / 服务端硬失败（稳定 HTTP 码）：统一提示并中断请求（reject）
  const hardErrors: Partial<Record<number, { level: "warning" | "error"; text: string }>> = {
    [MessageCode.UNAUTHORIZED]: { level: "warning", text: "登录已过期，请重新登录" },
    [MessageCode.FORBIDDEN]: { level: "error", text: "无权限访问该资源" },
    [MessageCode.NOT_FOUND]: { level: "error", text: "请求的资源不存在" },
    [MessageCode.INTERNAL_SERVER_ERROR]: { level: "error", text: "服务器内部错误，请稍后重试" },
    [MessageCode.SERVICE_UNAVAILABLE]: { level: "error", text: "服务不可用，可能正在维护中" }
  };
  const hard = hardErrors[code];
  if (hard) {
    ElMessage[hard.level](hard.text);
    return rejectWithError();
  }

  // 4. 其余业务错误：直接展示后端已本地化(i18n)的 message，避免前端按码硬编码文案导致两端失配
  //ElMessage.warning(msg || "请求失败，请稍后重试");
  return null;
});

// ================= 401 自动刷新（单飞 + 重试一次） =================
// access token 过期时，用 refreshToken 刷新一次并让原请求自动重试，
// 打破"token 过期 → HTTP 401 → 无法自恢复只能重登"的死锁。
let refreshInFlight: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
  // 单飞：并发 401 共享同一次刷新，避免刷新风暴与相互覆盖
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      const rt = await tokenManager.getRefresh();
      if (!rt) return null;
      const res: any = await Http.get("/auth/api/v1/auth/refresh/token", {
        headers: { "X-Refresh-Token": rt },
        skipAuthRefresh: true, // 刷新请求自身不再触发 401 刷新，防止递归
      });
      if (!res?.accessToken) return null;
      await tokenManager.set({
        accessToken: res.accessToken,
        refreshToken: res.refreshToken ?? rt,
        accessExpiresAt: res.accessExpiresAt,
        refreshExpiresAt: res.refreshExpiresAt,
      });
      return res.accessToken as string;
    } catch {
      return null;
    }
  })();
  try {
    const token = await refreshInFlight;
    // 刷新彻底失败（无 refresh token / refresh 也过期）→ 广播统一登出出口，
    // 由 user store 监听并 forceLogout，避免"过期后卡死只能手动重登"。
    if (!token) {
      globalEventBus.emit(Events.SESSION_EXPIRED, undefined);
    }
    return token;
  } finally {
    refreshInFlight = null;
  }
}

Http.onUnauthorized(refreshAccessToken);

export default {

  /** ================================================== 认证模块 (im-auth) =============================================================== */

  /** 统一登录 form | sms | scan；异地/新设备时响应 needVerify=true + verifyTicket，须走二次验证 */
  Login: (data: LoginPayload) => Http.post("/auth/api/v1/auth/login", data),

  /** 登录二次验证-发码：凭票据向绑定手机发送验证码（客户端不接触明文手机号） */
  LoginVerifySms: (ticket: string) => Http.post("/auth/api/v1/auth/login/verify/sms", { ticket }),

  /** 登录二次验证-校验：验证码通过后返回完整登录结果（令牌+连接端点） */
  LoginVerify: (ticket: string, code: string) => Http.post("/auth/api/v1/auth/login/verify", { ticket, code }),

  /** ================================================== 定位/地图 (im-lbs) =============================================================== */

  /** 静态地图缩略图 URL（位置消息气泡 <img> 直用；供应商无静态图能力时 404 → onerror 占位降级）。
   *  桌面端只做位置消息的接收渲染与查看，选点发送/实时共享在移动端。 */
  LbsStaticMapUrl: (lat: number, lng: number, zoom = 15, width = 400, height = 240) =>
    `${import.meta.env.VITE_API_SERVER}/lbs/api/v1/lbs/map/staticmap?lat=${lat}&lng=${lng}&zoom=${zoom}&width=${width}&height=${height}`,

  /** 退出登录（GET，与 AuthController.logout 对齐） */
  Logout: () => Http.get("/auth/api/v1/auth/logout"),

  /** 刷新访问令牌 */
  RefreshToken: (token: string) =>
    Http.get("/auth/api/v1/auth/refresh/token", { headers: { "X-Refresh-Token": token }, skipAuthRefresh: true }),

  /** 发送登录验证码 */
  Sms: (params: SmsSendQuery) => Http.get("/auth/api/v1/auth/sms", { params }),

  /** 签发短信发送前置滑动验证码 */
  GetSliderCaptchaChallenge: (params: SliderCaptchaChallengeQuery) =>
    Http.get("/auth/api/v1/auth/slider/challenge", { params }),

  /** 生成认证二维码 */
  GetQRCode: (params: QrCodeQuery) => Http.get("/auth/api/v1/auth/qrcode", { params }),

  /** 二维码扫码授权 */
  ScanQRCode: (data: QrCodeScanPayload) =>
    Http.post("/auth/api/v1/auth/qrcode/scan", {
      qrCode: data.qrCode,
      userId: String(data.userId),
    }),

  /** 轮询二维码状态 */
  CheckQRCodeStatus: (params: QrCodeQuery) => Http.get("/auth/api/v1/auth/qrcode/status", { params }),

  /** RSA 公钥 */
  GetPublicKey: () => Http.get("/auth/api/v1/auth/publickey"),

  /** 用户是否在线 */
  GetOnline: (params: AuthUserIdQuery) =>
    Http.get("/auth/api/v1/auth/online", {
      params: { userId: String(params.userId) },
    }),

  /** 用户资料（UserVo） */
  GetUserInfo: (params: AuthUserIdQuery) =>
    Http.get("/auth/api/v1/auth/info", {
      params: { userId: String(params.userId) },
    }),

  /** 修改密码 */
  ChangePassword: (data: ChangePasswordPayload) => Http.put("/auth/api/v1/auth/password", data),





  /** ================================================== 消息模块 (im-message) =============================================================== */

  /** 发送单聊消息（SingleMessageSendDto，入参含 message 字段） */
  SendSingleMessage: (data: MessageSendPayload) =>
    Http.post("/message/api/v1/message/single", data),

  /** 发送群聊消息（GroupMessageSendDto） */
  SendGroupMessage: (data: MessageSendPayload) =>
    Http.post("/message/api/v1/message/group", data),

  /** 撤回 / 编辑等（MessageActionDto，入参含 action 字段） */
  RecallMessage: (data: MessageActionPayload) =>
    Http.post("/message/api/v1/message/recall", data),

  /** 消息送达确认；确认人由网关注入的 X-User-Id 决定。带 deviceType 供 per-device 同步队列自清（未开启无副作用） */
  AcknowledgeMessage: (data: { messageId: string }) =>
    Http.post("/message/api/v1/message/ack", { ...normalizeMessageAck(data), deviceType: resolveDeviceType() }),

  /** 离线补发（服务端通过 WS 推送，HTTP 仅触发）；补发对象取自网关鉴权，无需请求体 */
  // 带上本端 deviceType：服务端在 per-device 同步开启时据此「按槽推」同步批（P2 双写观察）。
  // per-device 未开启时无副作用（服务端队列为空）；per-user 补投始终是权威主链路。
  ReplayOfflineMessages: () =>
    Http.post<void>("/message/api/v1/message/offline/replay", {}, { params: { deviceType: resolveDeviceType() } }),

  /** 增量拉取私聊历史（返回 items 列表） */
  GetSingleMessageList: async (data: MessageHistoryQueryPayload) =>
    extractListItems(
      await Http.post(
        "/message/api/v1/message/single/list",
        normalizeMessageHistoryQuery(data)
      )
    ),

  /** 增量拉取群聊历史（返回 items 列表） */
  GetGroupMessageList: async (data: MessageHistoryQueryPayload) =>
    extractListItems(
      await Http.post(
        "/message/api/v1/message/group/list",
        normalizeMessageHistoryQuery(data)
      )
    ),

  /** 发送视频通话信令（VideoMessageSendDto） */
  SendCallMessage: (data: MessageSendPayload) =>
    Http.post("/message/api/v1/message/media/video", data),



  /** ================================================== 业务模块 (im-business) =============================================================== */

  /** 获取群成员（GroupMembersMapVo.members） */
  GetGroupMember: async (data: GroupQueryPayload) =>
    unwrapGroupMembers(
      await Http.post("/business/api/v1/group/member", normalizeGroupBody(data))
    ),

  /** 更新群资料（GroupCommandDto） */
  UpdateGroupInfo: (data: GroupCommandUpdatePayload) =>
    Http.post("/business/api/v1/group/update", normalizeGroupBody(data)),

  /** 修改好友备注 */
  UpdateFriendRemark: (data: FriendRemarkPayload) =>
    Http.post("/business/api/v1/relationship/updateFriendRemark", normalizeApiIds(data)),

  /** 审批群邀请（GroupInviteCommandDto） */
  ApproveGroup: (data: GroupInviteApprovePayload) =>
    Http.post("/business/api/v1/group/approve", normalizeGroupBody(data)),

  /** 群入群/邀请申请列表（群主或管理员） */
  ListGroupInviteRequests: async (data: GroupInviteListPayload) =>
    extractListItems(
      await Http.post(
        "/business/api/v1/group/invite/list",
        normalizeGroupBody(data, ["status"])
      )
    ),

  /** 退出群聊（GroupCommandDto） */
  QuitGroups: (data: GroupQueryPayload) =>
    Http.post("/business/api/v1/group/quit", normalizeGroupBody(data)),

  /** 创建群聊（GroupCreateCommandDto） */
  CreateGroup: (data: GroupCreatePayload) =>
    Http.post("/business/api/v1/group/create", normalizeGroupBody(data)),

  /** 邀请群成员（GroupInviteMembersCommandDto） */
  InviteGroupMember: (data: GroupInviteMembersPayload) =>
    Http.post("/business/api/v1/group/invite", normalizeGroupBody(data)),

  /** 群详情（GroupDetailVo → GroupInfo） */
  GetGroupInfo: async (data: GroupQueryPayload) =>
    mapGroupDetailVo(
      await Http.post("/business/api/v1/group/info", normalizeGroupBody(data))
    ),

  /** 踢出成员（GroupMemberCommandDto） */
  KickGroupMember: (data: GroupMemberMutationPayload) =>
    Http.post("/business/api/v1/group/member/kick", normalizeGroupBody(data)),

  /** 设置/取消管理员 */
  SetGroupAdmin: (data: GroupMemberMutationPayload) =>
    Http.post("/business/api/v1/group/member/setAdmin", normalizeGroupBody(data)),

  /** 移交群主 */
  TransferGroupOwner: (data: GroupMemberMutationPayload) =>
    Http.post("/business/api/v1/group/transferOwner", normalizeGroupBody(data)),

  /** 设置入群方式 */
  SetGroupJoinMode: (data: GroupCommandUpdatePayload) =>
    Http.post("/business/api/v1/group/setJoinMode", normalizeGroupBody(data)),

  /** 成员禁言 */
  MuteGroupMember: (data: GroupMemberMutationPayload) =>
    Http.post("/business/api/v1/group/member/mute", normalizeGroupBody(data)),

  /** 更新成员群昵称/备注 */
  UpdateGroupMember: (data: GroupMemberMutationPayload) =>
    Http.post("/business/api/v1/group/member/update", normalizeGroupBody(data)),

  /** 全员禁言 */
  MuteAllGroupMembers: (data: GroupCommandUpdatePayload) =>
    Http.post("/business/api/v1/group/muteAll", normalizeGroupBody(data)),

  /** 解散群组 */
  DismissGroup: (data: GroupQueryPayload) =>
    Http.post("/business/api/v1/group/dismiss", normalizeGroupBody(data)),

  /** 设置群公告 */
  SetGroupAnnouncement: (data: GroupCommandUpdatePayload) =>
    Http.post("/business/api/v1/group/announcement", normalizeGroupBody(data)),

  /** 会话列表 */
  GetChatList: async (data: ChatListPayload) =>
    extractListItems(
      await Http.post("/business/api/v1/chat/list", normalizeChatCommand(data))
    ),

  // ==================== 已登录设备 ====================

  /**
   * 已登录设备列表。返回的是**此刻还连着的端**（服务端读在线注册表），不是历史登录记录。
   * deviceType 传本端类型，服务端据此标记「本机」。
   */
  GetDeviceList: (params: { userId: string | number; deviceType?: string }) =>
    Http.get("/business/api/v1/device/list", { params: normalizeApiIds(params) }),

  /** 把本人某一端踢下线（该端会收到 104 FORCE_LOGOUT 并断开） */
  LogoutDevice: (data: { userId: string | number; deviceType: string }) =>
    Http.post("/business/api/v1/device/logout", normalizeApiIds(data)),

  /** 获取会话（需 ownerId + sessionId，见 ChatOneDto） */
  GetChat: (params: ChatOneQuery) =>
    Http.get("/business/api/v1/chat/one", { params: normalizeChatCommand(params) }),

  /** 已读 */
  ReadChat: (data: ChatReadPayload) =>
    Http.post("/business/api/v1/chat/read", normalizeChatCommand(data)),

  /** 创建会话 */
  CreateChat: (data: ChatCreatePayload) =>
    Http.post("/business/api/v1/chat/create", normalizeChatCommand(data)),

  /** 更新会话设置（置顶、免打扰） */
  UpdateChat: (data: ChatSessionPayload) =>
    Http.post("/business/api/v1/chat/update", normalizeChatCommand(data)),

  /** 清空聊天记录（推进已读游标、清零未读，不删服务端存档） */
  ClearChat: (data: ChatSessionPayload) =>
    Http.post("/business/api/v1/chat/clear", normalizeChatCommand(data)),

  /** 更新用户资料 */
  UpdateUserInfo: (data: UserUpdatePayload) =>
    Http.post("/business/api/v1/user/update", normalizeApiIds(data)),

  /** 好友列表 */
  GetContacts: async (params: RelationshipUserQuery) =>
    extractListItems(
      await Http.get("/business/api/v1/relationship/contacts/list", {
        params: normalizeApiIds(params, ["userId", "sequence"]),
      })
    ),

  /** 群列表 */
  GetGroups: async (params: RelationshipUserQuery) =>
    extractListItems(
      await Http.get("/business/api/v1/relationship/groups/list", {
        params: normalizeApiIds(params, ["userId"]),
      })
    ),

  /** 好友申请列表 */
  GetNewFriends: async (params: RelationshipUserQuery) =>
    extractListItems(
      await Http.get("/business/api/v1/relationship/newFriends/list", {
        params: normalizeApiIds(params, ["userId"]),
      })
    ),

  /** 好友详情 */
  GetContactInfo: (data: FriendDetailQuery) =>
    Http.post("/business/api/v1/relationship/getFriendInfo", normalizeApiIds(data)),

  /** 搜索用户 */
  SearchContactInfoList: async (data: FriendSearchPayload) =>
    extractListItems(
      await Http.post("/business/api/v1/relationship/search/getFriendInfoList", {
        keyword: data.keyword,
      })
    ),

  /** 发起好友申请 */
  RequestContact: (data: FriendRequestPayload) =>
    Http.post("/business/api/v1/relationship/requestContact", normalizeApiIds(data)),

  /** 审批好友申请 */
  ApproveContact: (data: FriendApprovePayload) =>
    Http.post("/business/api/v1/relationship/approveContact", normalizeApiIds(data)),

  /** 删除好友 */
  DeleteContact: (data: FriendDeletePayload) =>
    Http.post("/business/api/v1/relationship/deleteFriendById", normalizeApiIds(data)),

  /** 获取表情包详情 */
  GetEmojiPackInfo: (id: string) => Http.get(`/business/api/v1/sticker/pack/${id}`),

  /** 获取表情详情（单个表情，含 url） */
  GetEmojiInfo: (id: string) => Http.get(`/business/api/v1/sticker/item/${id}`),

  /** 批量获取表情详情（高并发下合并多条表情消息的解析请求为一次） */
  GetEmojiInfoBatch: (ids: string[]) => Http.post(`/business/api/v1/sticker/items/batch`, { ids }),

  /** 表情包内表情列表 */
  GetEmojiPackItems: (packId: string) => Http.get(`/business/api/v1/sticker/pack/${packId}/items`),

  /** —— 收藏表情包（用户从众多平台包里挑选若干） —— */

  /** 我收藏的表情包（含包详情，按收藏顺序） */
  GetCollectedPacks: (userId: string) =>
    Http.get("/business/api/v1/sticker/pack/collected", { params: { userId } }),

  /** 收藏一个平台表情包 */
  CollectEmojiPack: (packId: string, userId: string) =>
    Http.post(`/business/api/v1/sticker/pack/${packId}/collect`, undefined, { params: { userId } }),

  /** 取消收藏一个平台表情包 */
  UncollectEmojiPack: (packId: string, userId: string) =>
    Http.delete(`/business/api/v1/sticker/pack/${packId}/collect`, { params: { userId } }),

  /** —— 收藏单张图片（个人表情，图片上传 / 消息转储） —— */

  /** 我的收藏图片表情 */
  GetFavoriteStickers: (userId: string) =>
    Http.get("/business/api/v1/sticker/favorite/list", { params: { userId } }),

  /** 收藏一张图片：先经 im-oss 上传拿到 url，再登记（url 必填；name 可选） */
  AddFavoriteSticker: (data: {
    userId: string
    url: string
    name?: string
    bucket?: string
    objectKey?: string
    contentType?: string
    fileSize?: number
  }) => Http.post("/business/api/v1/sticker/favorite", data),

  /** 取消收藏图片 */
  RemoveFavoriteSticker: (id: string, userId: string) =>
    Http.delete(`/business/api/v1/sticker/favorite/${id}`, { params: { userId } }),


  /** ================================================== 风控：举报 / 处罚申诉 (im-business) =============================================================== */

  /**
   * 提交举报。reporter 身份由后端从 token 取。
   * requestId 必须是纯数字串（请求拦截器会规范化 requestId，非数字串会被丢弃）；
   * targetId 不在 ID 白名单，按字符串原样上送。
   */
  CreateReport: (data: CreateReportPayload) =>
    Http.post("/business/api/v1/risk/reports", data),

  /** 提交处罚申诉。appellant 身份由后端从 token 取；punishmentId 按字符串原样上送。 */
  CreateAppeal: (data: CreateAppealPayload) =>
    Http.post("/business/api/v1/risk/appeals", data),

  /** 我收到的处罚列表（响应拦截器已解包为裸数组）。 */
  GetMyPunishments: () =>
    Http.get<Punishment[]>("/business/api/v1/risk/punishments/mine"),


  /** ================================================== 平台模块 =============================================================== */


  /** ================================================== 对象存储 (im-oss) =============================================================== */

  /** 单文件上传（identifier 为 query 参数） */
  UploadFile: (identifier: string, data: FormData) =>
    Http.upload(withOssIdentifier("/oss/api/v1/file/upload", identifier), data),

  /** 文件下载（支持 Range） */
  DownloadFile: (params: OssIdentifierQuery) =>
    Http.get("/oss/api/v1/file/download", { params }),

  /** 图片上传 */
  UploadImage: (identifier: string, data: FormData) =>
    Http.upload(withOssIdentifier("/oss/api/v1/media/image/upload", identifier), data),

  /** 头像上传 */
  UploadAvatar: (identifier: string, data: FormData) =>
    Http.upload(withOssIdentifier("/oss/api/v1/media/avatar/upload", identifier), data),

  /** 音频上传 */
  UploadAudio: (identifier: string, data: FormData) =>
    Http.upload(withOssIdentifier("/oss/api/v1/media/audio/upload", identifier), data),

  /** 预签名上传 URL（图片） */
  GetImagePresignedPutUrl: (params: OssIdentifierQuery) =>
    Http.get("/oss/api/v1/media/image-url", { params }),

  /** @deprecated 请使用 GetImagePresignedPutUrl */
  getImagePresignedPutUrl: (params: OssIdentifierQuery) =>
    Http.get("/oss/api/v1/media/image-url", { params }),

  /** 预签名上传 URL（音频） */
  GetAudioPresignedPutUrl: (params: OssIdentifierQuery) =>
    Http.get("/oss/api/v1/media/audio-url", { params }),

  /** @deprecated 请使用 GetAudioPresignedPutUrl */
  getAudioPresignedPutUrl: (params: OssIdentifierQuery) =>
    Http.get("/oss/api/v1/media/audio-url", { params }),

  /** 分片上传进度 / 是否已存在 */
  CheckMultipartUpload: (params: OssIdentifierQuery) =>
    Http.get("/oss/api/v1/file/multipart/check", { params }),

  /** 判断文件是否已上传完成 */
  CheckFileExists: (params: OssIdentifierQuery) =>
    Http.get("/oss/api/v1/file/multipart/isExits", { params }),

  /** 分片上传初始化 */
  InitMultipartUpload: (data: OssFileInitPayload) =>
    Http.post("/oss/api/v1/file/multipart/init", data),

  /** 合并分片（后端 @PostMapping，identifier 作 query 参数、无请求体） */
  MergeMultipartUpload: (params: OssIdentifierQuery) =>
    Http.post("/oss/api/v1/file/multipart/merge", undefined, { params }),

  /** 计算上传文件 MD5 */
  GetFileMd5: (data: FormData) => Http.upload("/oss/api/v1/file/md5", data),

  /** ================================================== 日志模块 =============================================================== */

  /** 异常上报 */
  ExceptionReport: (params: any) => Http.get("/log/api/v1/tauri/exception/report", { params })
};
