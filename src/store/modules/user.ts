import api from "@/api/index";
import { initDatabase } from "@/database";
import defaultImg from "@/assets/avatar/default.jpg";
import { Events, StoresEnum } from "@/constants";
import { globalEventBus } from "@/hooks/useEventBus";
import useCrypto from "@/hooks/useCrypto";
import { useWebSocketWorker } from "@/hooks/useWebSocketWorker";
import router from "@/router";
import { safeExecute, ValidationError } from "@/utils/ExceptionHandler";
import { storage } from "@/utils/Storage";
import { parseJwtSub } from "@/utils/jwt";
import tokenManager from "@/utils/TokenManager"; // 导入刚才优化的管理器
import { CreateMainWindow, SwitchMainWindowToLogin, SwitchMainWindowToMessage } from "@/windows/main";
import { ElMessage } from "element-plus";
import { defineStore } from "pinia";
import { computed, ref } from "vue";

// ==================== 类型定义 ====================

export enum LoginStatus {
  IDLE = "idle",
  LOGGING_IN = "logging_in",
  LOGGED_IN = "logged_in",
  LOGGING_OUT = "logging_out",
}

interface UserInfo {
  userId?: string;
  avatar?: string;
  name?: string;
  nickname?: string;
  [key: string]: any;
}

// ==================== 按用户隔离的资料缓存 ====================
// 用户资料按 userId 分键缓存（取代原来的全局 `USER_ui` 持久化），
// 从根上消除「切号后旧账号头像/昵称在新账号资料到达前闪现」的问题，
// 同时保留冷启动 cached-first 的即时观感（对标微信/Telegram 的本地资料缓存）。
const PROFILE_CACHE_PREFIX = "profile";
const profileCacheKey = (uid: string) => `${PROFILE_CACHE_PREFIX}:${uid}`;

const loadCachedProfile = (uid: string): UserInfo | null => {
  if (!uid) return null;
  const cached = storage.get<UserInfo | null>(profileCacheKey(uid), null);
  return cached && typeof cached === "object" ? cached : null;
};

const saveCachedProfile = (uid: string, info: UserInfo): void => {
  if (!uid) return;
  storage.set(profileCacheKey(uid), info);
};

// ==================== Store ====================

export const useUserStore = defineStore(StoresEnum.USER, () => {
  // 1. 核心依赖
  const { md5 } = useCrypto();
  const { disconnect: wsDisconnect, destroy: wsDestroy, updateToken: wsUpdateToken } = useWebSocketWorker();

  // 2. 响应式状态 (State)
  // Token 仅在内存保留 AccessToken，刷新需走 TokenManager
  const token = ref("");
  const userInfo = ref<UserInfo>({});
  const status = ref<LoginStatus>(LoginStatus.IDLE);
  const emojiPackIds = ref<string[]>([]);

  // 3. 计算属性 (Getters)
  const isLogged = computed(() => status.value === LoginStatus.LOGGED_IN);
  const isLoading = computed(() => [LoginStatus.LOGGING_IN, LoginStatus.LOGGING_OUT].includes(status.value));

  const avatar = computed(() => userInfo.value.avatar || defaultImg);
  const name = computed(() => userInfo.value.name || userInfo.value.nickname || "Unknown");
  const userId = computed(() => userInfo.value.userId || "");

  // ==================== 核心动作 (Actions) ====================

  /**
   * 初始化检查 (App启动调用)
   * 尝试从 TokenManager 恢复会话，避免用户重复登录
   */
  const initSession = async () => {
    const accessToken = await tokenManager.getAccess();
    if (!accessToken) return;

    status.value = LoginStatus.LOGGED_IN;
    // 恢复 userId：storage 优先，令牌 sub 兜底（防止 storage.userId 丢失/漂移导致后续 DB 初始化拿不到 userId）
    const resolvedUserId = storage.get("userId") || parseJwtSub(accessToken);
    if (resolvedUserId) {
      userInfo.value.userId = resolvedUserId;
      // 回填 storage，保持 userId 与令牌主体一致（TokenManager 依赖 storage.userId 定位/解密令牌库）
      storage.set("userId", resolvedUserId);
      // cached-first：先用本账号缓存的资料水合 UI，随后网络请求覆盖，避免首帧空资料
      const cached = loadCachedProfile(resolvedUserId);
      if (cached) userInfo.value = { ...cached, userId: resolvedUserId };
    }
    await handleGetUserInfo(true);
  };

  /** 登录逻辑 */
  const login = async (form: any) => {
    if (isLoading.value) return;

    status.value = LoginStatus.LOGGING_IN;
    token.value = "";
    userInfo.value = {};
    try {
      // 1. 网络请求
      const res: any = await api.Login(form);

      // userId 以响应为主、令牌 sub 兜底，避免个别登录方式响应缺 userId 时初始化失败
      const resolvedUserId = res?.userId || parseJwtSub(res?.accessToken);
      if (!res?.accessToken || !resolvedUserId) {
        throw new ValidationError("登录响应无效");
      }

      storage.set("userId", resolvedUserId);

      // 2. 并行处理：安全存储 + 状态更新
      await Promise.all([
        tokenManager.set({
          accessToken: res.accessToken,
          refreshToken: res.refreshToken,
          // 不再伪造 +2h：过期时间交由 TokenManager 依据 JWT exp 归一化
          accessExpiresAt: res.accessExpiresAt,
          refreshExpiresAt: res.refreshExpiresAt
        }),
        (async () => {
          token.value = res.accessToken;
          userInfo.value.userId = resolvedUserId;
          wsUpdateToken(res.accessToken);
        })()
      ]);

      status.value = LoginStatus.LOGGED_IN;

      // 3. 初始化本地数据库（需 userId 已可用）
      await initDatabase(resolvedUserId, { deferFTS: true });

      // 4. 界面流转 (非阻塞)
      // 先加载数据，同时切换窗口，提升感知速度
      handleGetUserInfo();
      await switchWindowToMain();

    } catch (e: any) {
      status.value = LoginStatus.IDLE;
      throw e; // 让 UI 层处理具体的错误提示
    }
  };

  /** 退出登录 */
  const logout = async (options: { silent?: boolean; force?: boolean } = {}) => {
    if (status.value === LoginStatus.LOGGING_OUT) return;
    status.value = LoginStatus.LOGGING_OUT;

    const { silent = false, force = false } = options;
    const uid = userId.value;

    try {
      // 1. 清理工作 (WebSocket & Backend)
      // 通知主管理器统一拆除会话（销毁 WS/队列/监听器 + 重置会话内存态 + 归零 initializedUserId），
      // 这是「重新登录能再次建连」与「切号不串数据」的关键。disconnectWebSocket 作为兜底保留。
      globalEventBus.emit(Events.SESSION_TEARDOWN, undefined);
      disconnectWebSocket();

      if (uid && !force) {
        // 发送退出请求但不阻塞后续清理
        safeExecute(() => api.Logout(), { silent: true });
      }

      // 2. 清除本地凭证
      token.value = "";
      userInfo.value = {};
      await tokenManager.clear();

      // 3. 窗口切换
      await switchWindowToLogin();

      if (!silent) ElMessage.success("已退出登录");
    } finally {
      status.value = LoginStatus.IDLE;
    }
  };

  /**
   * 刷新 AccessToken
   */
  const refreshToken = async () => {
    tokenManager.getRefresh().then(async (refreshToken) => {
      if (refreshToken) {
        api.RefreshToken(refreshToken).then(async (res: any) => {
          if (res) {
            const resolvedUserId = res.userId || userInfo.value.userId || storage.get("userId") || parseJwtSub(res.accessToken);
            if (resolvedUserId) {
              storage.set("userId", resolvedUserId);
            }

            await Promise.all([
              tokenManager.set({
                accessToken: res.accessToken,
                refreshToken: res.refreshToken,
                // 过期时间由 TokenManager 依据 JWT exp 归一化
                accessExpiresAt: res.accessExpiresAt,
                refreshExpiresAt: res.refreshExpiresAt
              }),
              (async () => {
                token.value = res.accessToken;
                if (resolvedUserId) {
                  userInfo.value.userId = resolvedUserId;
                }
              })()
            ]);
            if (res.accessToken) {
              wsUpdateToken(res.accessToken);
            }
          }
        });
      }
    });
  }

  /** 强制下线 (被踢/Token失效) */
  const forceLogout = (reason?: string) => {
    if (reason) ElMessage.warning(reason);
    logout({ silent: true, force: true });
  };

  // 令牌刷新彻底失败时（HTTP 401 兜底），统一走强制下线回登录，打破"过期卡死"死锁
  globalEventBus.on(Events.SESSION_EXPIRED, () => {
    if (status.value === LoginStatus.LOGGED_IN) {
      forceLogout("登录已过期，请重新登录");
    }
  });

  // ==================== 数据获取 ====================

  /** 获取/更新用户信息 */
  const handleGetUserInfo = async (silent = false) => {
    if (!userId.value) return;

    const res = await safeExecute<UserInfo>(
      () => api.GetUserInfo({ userId: userId.value }),
      { silent }
    );

    if (res) {
      userInfo.value = { ...userInfo.value, ...res };
      // 按 userId 分键缓存资料，供下次冷启动/切号 cached-first 水合（隔离到具体账号）
      saveCachedProfile(userId.value, userInfo.value);
      // 懒加载表情包，不阻塞主流程
      fetchUserEmojis();
    }
  };

  /** 获取用户表情包 */
  const fetchUserEmojis = async () => {
    const res: any = await api.GetUserEmojis({ userId: userId.value });

    // GetUserEmojis 现返回 StickerPackVo[]，提取 packId 供后续 GetEmojiPackInfo 逐个取详情
    if (Array.isArray(res)) {
      emojiPackIds.value = res.map((p: any) => p?.packId).filter(Boolean);
    }
  };

  /** 更新用户信息 */
  const updateUserInfo = async (profile: Partial<UserInfo>) => {
    const res = await safeExecute(() =>
      api.UpdateUserInfo({
        userId: userId.value,
        name: profile.name,
        avatar: profile.avatar,
        gender: profile.gender,
        birthday: profile.birthday,
        location: profile.location,
        selfSignature: profile.selfSignature,
      })
    );
    if (res) await handleGetUserInfo(true);
  };

  /** 更新用户头像 */
  const uploadAvatar = async (file: File) => {
    const md5Str = String(await md5(file));
    const formData = new FormData();
    formData.append("file", file);

    const res = await safeExecute(() => api.UploadAvatar(md5Str, formData));
    if (res) ElMessage.success("头像上传成功");
    return res;
  };

  // ==================== 辅助逻辑 ====================

  const disconnectWebSocket = () => {
    wsDisconnect();
    wsDestroy();
  };

  const navigateTo = async (path: string) => {
    if (router.currentRoute.value.path === path) return;
    await router.push(path);
  };

  /** 窗口切换：登录 -> 主窗口 */
  const switchWindowToMain = async () => {
    await navigateTo("/message");
    await CreateMainWindow("message");
    await SwitchMainWindowToMessage();
  };

  /** 窗口切换：主窗口 -> 登录 */
  const switchWindowToLogin = async () => {
    await navigateTo("/login");
    await CreateMainWindow("login");
    await SwitchMainWindowToLogin();
  };

  return {
    // State (只读或通过 Action 修改)
    token,
    userInfo,
    status,
    emojiPackIds,

    // Getters
    isLogged,
    isLoading,
    avatar,
    name,
    userId,

    // Actions
    initSession,
    login,
    logout,
    forceLogout,
    handleGetUserInfo,
    updateUserInfo,
    uploadAvatar,

    // Low-level Access (如果拦截器需要)
    getAccess: () => tokenManager.getAccess(),
    refreshToken,
  };
}
  // 说明：不再用全局 Pinia persist 存 userInfo/emojiPackIds（那会导致切号闪现旧账号资料）。
  // userInfo 改为按 userId 分键缓存（见 loadCachedProfile/saveCachedProfile），emojiPackIds 每次会话按需重取。
);
