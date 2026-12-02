/**
 * 举报 / 处罚申诉 API 类型，与 lucky-cloud im-business 风控接口契约对齐。
 *
 * 路径前缀为 /business（经 business 网关）：
 * - POST /business/api/v1/risk/reports
 * - POST /business/api/v1/risk/appeals
 * - GET  /business/api/v1/risk/punishments/mine
 *
 * reporter / appellant 身份由后端从 token 取，前端不传。
 */

/** 举报对象类型。 */
export type ReportTargetType = "USER" | "PRIVATE_MESSAGE" | "GROUP_MESSAGE" | "GROUP";

/** 举报原因（与后端枚举逐值对齐）。 */
export type ReportReason =
  | "SPAM"
  | "FRAUD"
  | "HARASSMENT"
  | "ILLEGAL_CONTENT"
  | "IMPERSONATION"
  | "OTHER";

/** 处罚申诉审批状态。 */
export type AppealStatus = "NONE" | "PENDING" | "APPROVED" | "REJECTED";

/**
 * 举报请求体。
 * requestId 必须是纯数字串（会过请求侧 ID 规范化，非数字串会被丢弃）；
 * targetId 原样以字符串传（不在 ID 白名单，避免精度处理）。
 */
export interface CreateReportPayload {
  requestId: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  description?: string;
}

/** 处罚申诉请求体。requestId 同上须为纯数字串；punishmentId 原样字符串传。 */
export interface CreateAppealPayload {
  requestId: string;
  punishmentId: string;
  reason: string;
}

/** 我收到的处罚记录（GET punishments/mine 裸数组元素）。 */
export interface Punishment {
  id: string | number;
  punishmentType: string;
  action: string;
  reason: string;
  startTimeEpochMillis: number;
  /** 到期时间；为空表示永久。 */
  expireTimeEpochMillis?: number | null;
  appealStatus: AppealStatus;
}
