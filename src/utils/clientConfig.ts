import { ref } from "vue";
import { storage } from "@/utils/Storage";

/**
 * 服务端下发的「客户端可见配置」——对应后端 im_config 中 scope∈{CLIENT,BOTH} 的键值，
 * 随登录响应 LoginVo.clientConfig 返回（value 均为裸串，按需 parse 成 boolean/number/string）。
 *
 * <p>对标主流 IM：配置随会话下发、免额外拉取；消息类开关（最大长度 / 撤回 / 图片…）统一由
 * 后端 im_config 单一数据源标 BOTH，平台强校验 + 客户端据此即时反馈，两侧语义一致。
 *
 * <p>与 {@link connectRouting} 同构：按用户持久化（storage.*User），内存镜像供组件同步读取
 * （clientConfig 仅登录时变一次，无需响应式订阅，但仍用 ref 以便模板/computed 追踪）。
 */
export type ClientConfig = Record<string, string>;

/** 已知消息类开关 key（与后端 im_config 种子逐字对齐）。 */
export const ClientConfigKeys = {
  MESSAGE_MAX_LENGTH: "im.message.max-length",
  IMAGE_ENABLED: "im.message.image.enabled",
  VOICE_ENABLED: "im.message.voice.enabled",
  RECALL_ENABLED: "im.message.recall.enabled",
  RECALL_TIMEOUT_SEC: "message.recall.timeout-sec",
  READ_RECEIPT_ENABLED: "im.message.read-receipt.enabled",
  GROUP_MAX_MEMBERS: "im.group.max-members",
  /** 是否开放「举报」入口（默认 true）。 */
  REPORT_ENABLED: "im.risk.report.enabled",
  /** 是否开放「处罚申诉」入口（默认 true）。 */
  APPEAL_ENABLED: "im.risk.appeal.enabled",
} as const;

const STORAGE_KEY = "clientConfig";

/** 内存镜像（当前登录用户的客户端配置）。 */
const current = ref<ClientConfig>({});

function sanitize(raw: unknown): ClientConfig {
  if (!raw || typeof raw !== "object") return {};
  const out: ClientConfig = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === "string" && v != null) out[k] = String(v);
  }
  return out;
}

/** 登录成功：从 LoginVo.clientConfig 水合并按用户持久化。缺失/降级时视为空表，各取值回退默认。 */
export function saveClientConfig(response: unknown): ClientConfig {
  const raw = (response as Record<string, unknown> | null)?.clientConfig;
  const cfg = sanitize(raw);
  current.value = cfg;
  storage.setUser(STORAGE_KEY, cfg);
  return cfg;
}

/** App 启动 / 会话恢复：从持久化回填内存镜像（此时尚无新登录响应）。 */
export function hydrateClientConfig(): ClientConfig {
  current.value = sanitize(storage.getUser<ClientConfig | null>(STORAGE_KEY, null));
  return current.value;
}

/** 退出登录：清空内存镜像与持久化。 */
export function clearClientConfig(): void {
  current.value = {};
  storage.removeUser(STORAGE_KEY);
}

// ---- typed 取值：快照缺该键或值非法时回退调用方默认（语义对齐后端 SystemRuntimeConfigReader）----

export function getConfigString(key: string, def: string): string {
  const v = current.value[key];
  return v == null || v === "" ? def : v;
}

export function getConfigBoolean(key: string, def: boolean): boolean {
  const v = current.value[key];
  if (v == null || v === "") return def;
  return v === "true" || v === "1";
}

export function getConfigInt(key: string, def: number): number {
  const v = current.value[key];
  if (v == null || v === "") return def;
  const n = Number.parseInt(String(v).trim(), 10);
  return Number.isFinite(n) ? n : def;
}

/** 撤回时间窗默认值（毫秒）：优先构建期 env（历史行为），最终回退 120s。 */
const RECALL_WINDOW_DEFAULT_MS = Number(import.meta.env.VITE_MESSAGE_RECALL_TIME) || 120000;

/**
 * 具名消息类开关：组件直接调用，默认值与后端 im_config 种子一致。
 * 均为函数式取值，读 `current.value` 建立响应式依赖（登录/登出时自动刷新消费方）。
 */
export const clientConfig = {
  /** 只读内存镜像（调试/整表读取用）。 */
  raw: current,
  /** 文本单条最大字符数（默认 500）。 */
  maxMessageLength: (): number => getConfigInt(ClientConfigKeys.MESSAGE_MAX_LENGTH, 500),
  /** 是否允许发图片（默认 true）。 */
  imageEnabled: (): boolean => getConfigBoolean(ClientConfigKeys.IMAGE_ENABLED, true),
  /** 是否允许发语音（默认 true）。 */
  voiceEnabled: (): boolean => getConfigBoolean(ClientConfigKeys.VOICE_ENABLED, true),
  /** 是否允许撤回（默认 true）。 */
  recallEnabled: (): boolean => getConfigBoolean(ClientConfigKeys.RECALL_ENABLED, true),
  /** 撤回时间窗（毫秒，默认 120s）：后端下发 message.recall.timeout-sec（秒）× 1000。 */
  recallWindowMs: (): number =>
    getConfigInt(ClientConfigKeys.RECALL_TIMEOUT_SEC, Math.round(RECALL_WINDOW_DEFAULT_MS / 1000)) * 1000,
  /** 是否展示已读回执（默认 true）。 */
  readReceiptEnabled: (): boolean => getConfigBoolean(ClientConfigKeys.READ_RECEIPT_ENABLED, true),
  /** 群最大人数（默认 500，用于创建/邀请提示）。 */
  groupMaxMembers: (): number => getConfigInt(ClientConfigKeys.GROUP_MAX_MEMBERS, 500),
  /** 是否开放举报入口（默认 true）。 */
  reportEnabled: (): boolean => getConfigBoolean(ClientConfigKeys.REPORT_ENABLED, true),
  /** 是否开放处罚申诉入口（默认 true）。 */
  appealEnabled: (): boolean => getConfigBoolean(ClientConfigKeys.APPEAL_ENABLED, true),
};
