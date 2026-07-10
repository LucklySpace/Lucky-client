/**
 * 统一结构化日志模块（对标主流客户端）
 *
 * 设计：
 * - 单一渲染入口 emit → 生成规范化 LogRecord → 分发到多个 Sink（console / Tauri 文件 / 远程上报）
 * - 公共 API（logger.info/warn/... 与 pretty*）保持不变，产出格式完全一致
 * - 上报能力内建但可插拔：通过 setLogReporter 注入上传器（不硬编码后端），带缓冲/节流/脱敏
 *
 * 规范：
 * - topic：模块简称，小写英文（core / db / ws / auth）
 * - 文案：中文动作描述；耗时写作「（N ms）」
 * - 高频事件（如 WS 心跳）：使用 debug，避免刷屏
 *
 * 环境变量：
 * - VITE_LOG_ENABLED=false           关闭全部输出
 * - VITE_LOG_LEVEL=trace|debug|info|warn|error   控制台/文件最小级别
 * - VITE_LOG_REPORT_ENABLED=true     开启远程上报
 * - VITE_LOG_REPORT_LEVEL=warn       上报的最小级别（默认 warn）
 *
 * 用法：import { logger, useLogger, setLogReporter } from '@/hooks/useLogger'
 */
export { boot, withBootTiming } from "@/utils/logMessage";
export type { BootLogger } from "@/utils/logMessage";

import {
  debug as tauriDebug,
  error as tauriError,
  info as tauriInfo,
  trace as tauriTrace,
  warn as tauriWarn,
  type LogOptions,
} from "@tauri-apps/plugin-log";

// ===================== 类型 =====================

export type LogLevel = "primary" | "success" | "trace" | "debug" | "info" | "warn" | "error";

/** 规范化日志记录（各 Sink 的统一输入，也是上报的数据结构） */
export interface LogRecord {
  /** epoch 毫秒 */
  ts: number;
  /** 归一化级别 */
  level: LogLevel;
  /** 模块/主题 */
  module: string;
  /** 渲染后的消息文本 */
  message: string;
  /** 结构化附加参数（上报前已脱敏） */
  detail?: unknown[];
}

/** 上报器接口：由应用层注入具体上传实现（HTTP / 埋点 SDK 等） */
export interface LogReporter {
  report(records: LogRecord[]): Promise<void> | void;
}

// ===================== 配置（环境变量） =====================

const LOG_ENABLED = import.meta.env.VITE_LOG_ENABLED !== "false";

const VALID_LEVELS: LogLevel[] = ["trace", "debug", "info", "warn", "error"];
const LOG_LEVEL: LogLevel = (() => {
  const v = String(import.meta.env.VITE_LOG_LEVEL || "debug").toLowerCase();
  return VALID_LEVELS.includes(v as LogLevel) ? (v as LogLevel) : "debug";
})();

const REPORT_ENABLED = import.meta.env.VITE_LOG_REPORT_ENABLED === "true";
const REPORT_LEVEL: LogLevel = (() => {
  const v = String(import.meta.env.VITE_LOG_REPORT_LEVEL || "warn").toLowerCase();
  return VALID_LEVELS.includes(v as LogLevel) ? (v as LogLevel) : "warn";
})();

const LEVEL_RANK: Record<LogLevel, number> = {
  trace: 0,
  debug: 1,
  info: 2,
  primary: 2,
  success: 2,
  warn: 3,
  error: 4,
};

function shouldOutput(level: LogLevel): boolean {
  if (!LOG_ENABLED) return false;
  return (LEVEL_RANK[level] ?? 2) >= (LEVEL_RANK[LOG_LEVEL] ?? 1);
}

// ===================== 常量 =====================

const COLORS: Record<LogLevel, string> = {
  primary: "#2d8cf0",
  success: "#19be6b",
  trace: "#66ccff",
  debug: "#5c6bc0",
  info: "#2d8cf0",
  warn: "#faad14",
  error: "#f5222d",
};

/** 级别短标签（控制台/文件/上报统一使用） */
const LEVEL_TAG: Record<LogLevel, string> = {
  primary: "INFO",
  success: "OK",
  trace: "TRACE",
  debug: "DEBUG",
  info: "INFO",
  warn: "WARN",
  error: "ERROR",
};

const TAURI_LOG: Record<string, (msg: string, opts?: LogOptions) => Promise<void>> = {
  trace: tauriTrace,
  debug: tauriDebug,
  info: tauriInfo,
  warn: tauriWarn,
  error: tauriError,
  primary: tauriInfo,
  success: tauriInfo,
};

/** 敏感字段（上报脱敏）：token / 密码 / 凭证等 */
const SENSITIVE_KEY = /token|password|secret|authorization|credential/i;

// ===================== 序列化 / 脱敏 =====================

const seen = new WeakSet();

function serialize(val: unknown): string {
  if (val == null) return String(val);
  if (typeof val !== "object") return String(val);
  if (val instanceof Error) return val.stack || val.message;
  try {
    seen.delete(val);
    return JSON.stringify(val, (_, v) => {
      if (v !== null && typeof v === "object") {
        if (seen.has(v)) return "[Circular]";
        seen.add(v);
      }
      if (typeof v === "bigint" || typeof v === "symbol") return v.toString();
      return v;
    });
  } catch {
    return String(val);
  }
}

const toStr = (args: unknown[]) => args.map(serialize).join(" ");

/** 深度脱敏：对象中命中敏感 key 的值替换为 [REDACTED]，用于上报前处理 */
function redact(value: unknown, depth = 0): unknown {
  if (value == null || typeof value !== "object" || depth > 4) return value;
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (Array.isArray(value)) return value.map(v => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY.test(k) ? "[REDACTED]" : redact(v, depth + 1);
  }
  return out;
}

// ===================== 时间 =====================

/** 控制台用：HH:mm:ss.SSS */
function fmtClock(ts: number): string {
  const d = new Date(ts);
  const p = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

// ===================== Sinks =====================

function consoleSink(r: LogRecord) {
  const color = COLORS[r.level];
  const badge = `${LEVEL_TAG[r.level]}·${r.module}`;
  console.log(
    `%c${fmtClock(r.ts)}%c ${badge} %c ${r.message}`,
    "color:#8a8a8a;font-weight:400",
    `background:${color};color:#fff;padding:1px 6px;border-radius:3px;font-weight:600`,
    "color:inherit",
    ...(r.detail ?? [])
  );
}

function tauriSink(r: LogRecord, opts?: LogOptions) {
  if (!LOG_ENABLED) return;
  const detail = r.detail?.length ? " " + toStr(r.detail) : "";
  TAURI_LOG[r.level]?.(`[${r.module}] ${r.message}${detail}`, opts)?.catch(() => {});
}

// ===================== 上报器（缓冲 / 节流 / 脱敏） =====================

const REPORT_BUFFER_MAX = 200;
const REPORT_FLUSH_BATCH = 20;
const REPORT_FLUSH_INTERVAL = 10_000;

let reporter: LogReporter | null = null;
const reportBuffer: LogRecord[] = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;

/** 注入上报器（应用层提供上传实现）。传 null 可关闭上报。 */
export function setLogReporter(r: LogReporter | null) {
  reporter = r;
  if (r) ensureFlushTimer();
}

function ensureFlushTimer() {
  if (flushTimer || typeof setInterval !== "function") return;
  flushTimer = setInterval(() => { void flushReports(); }, REPORT_FLUSH_INTERVAL);
  // 尽量在页面卸载时冲刷剩余日志（best-effort，不阻塞）
  if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", () => { void flushReports(); });
  }
}

function enqueueReport(r: LogRecord) {
  if (!REPORT_ENABLED) return;
  if ((LEVEL_RANK[r.level] ?? 2) < (LEVEL_RANK[REPORT_LEVEL] ?? 3)) return;
  reportBuffer.push({ ...r, detail: r.detail?.map(d => redact(d)) });
  if (reportBuffer.length > REPORT_BUFFER_MAX) reportBuffer.shift(); // 溢出丢最旧
  if (reportBuffer.length >= REPORT_FLUSH_BATCH) void flushReports();
}

async function flushReports() {
  if (!reporter || reportBuffer.length === 0) return;
  const batch = reportBuffer.splice(0, reportBuffer.length);
  try {
    await reporter.report(batch);
  } catch {
    // 上报失败：丢弃该批，避免无界堆积与递归打日志
  }
}

// ===================== 核心输出 =====================

/**
 * 全项目唯一日志入口：首个字符串参数视为 module，其余为结构化 detail。
 * 生成规范化 LogRecord 后分发到 console / Tauri 文件 / 远程上报三个 Sink。
 */
function emit(level: LogLevel, args: unknown[], opts?: LogOptions) {
  if (!shouldOutput(level) && !(REPORT_ENABLED && (LEVEL_RANK[level] ?? 2) >= (LEVEL_RANK[REPORT_LEVEL] ?? 3))) {
    return;
  }
  const [first, ...rest] = args;
  let module = "app";
  let message = "";
  let detail: unknown[];
  if (typeof first === "string") {
    // 约定：logger.x(module, messageText, ...extra)
    module = first;
    if (typeof rest[0] === "string") {
      message = rest[0];
      detail = rest.slice(1);
    } else {
      detail = rest;
    }
  } else {
    message = serialize(first);
    detail = rest;
  }
  const record: LogRecord = { ts: Date.now(), level, module, message, detail };

  if (shouldOutput(level)) {
    consoleSink(record);
    tauriSink(record, opts);
  }
  enqueueReport(record);
}

// ===================== 对外 Logger 对象 =====================
// 所有方法统一走 emit；pretty* 与普通方法产出完全一致的格式。

export const logger = {
  log: (...args: unknown[]) => emit("info", args),
  pretty: (title: string, ...datas: unknown[]) => emit("info", [title, ...datas]),
  colorLog: (hint: string, ...contents: unknown[]) => emit("info", [hint, ...contents]),

  trace: (...args: unknown[]) => emit("trace", args),
  debug: (...args: unknown[]) => emit("debug", args),
  info: (...args: unknown[]) => emit("info", args),
  warn: (...args: unknown[]) => emit("warn", args),
  error: (...args: unknown[]) => emit("error", args),

  prettyPrimary: (title: string, ...datas: unknown[]) => emit("primary", [title, ...datas]),
  prettySuccess: (title: string, ...datas: unknown[]) => emit("success", [title, ...datas]),
  prettyTrace: (title: string, ...datas: unknown[]) => emit("trace", [title, ...datas]),
  prettyInfo: (title: string, ...datas: unknown[]) => emit("info", [title, ...datas]),
  prettyWarn: (title: string, ...datas: unknown[]) => emit("warn", [title, ...datas]),
  prettyDebug: (title: string, ...datas: unknown[]) => emit("debug", [title, ...datas]),
  prettyError: (title: string, ...datas: unknown[]) => emit("error", [title, ...datas]),
};

/** 是否已启用日志（便于业务层判断） */
export function isLogEnabled(): boolean {
  return LOG_ENABLED;
}

/** 当前最小日志级别 */
export function getLogLevel(): LogLevel {
  return LOG_LEVEL;
}

// ===================== Hook 导出 =====================

export function useLogger() {
  return logger;
}
