/**
 * 前端控制流所需的响应码。
 *
 * 设计约定（对齐后端 ResultCode 的 1·MM·BB·SSS 方案）：
 * - 业务错误的展示文案一律取后端已本地化(i18n)的 `message` 字段，前端不再按码硬编码文案，
 *   避免与后端错误码方案失配（后端业务码会演进，前端硬编码码值必然滞后）。
 * - 这里只保留“前端需要据此做控制流分支”的码：稳定的 HTTP 层码 + 极少量业务约定码。
 */
export class MessageCode {
  /** 请求成功 */
  static readonly SUCCESS = 200;
  /** 通用失败（未分类） */
  static readonly FAIL = -1;

  // ========== HTTP 层（稳定，不随业务码方案变化） ==========
  /** 错误的请求，通常是参数不合法 */
  static readonly BAD_REQUEST = 400;
  /** 未授权或 Token 已过期 */
  static readonly UNAUTHORIZED = 401;
  /** 没有访问权限 */
  static readonly FORBIDDEN = 403;
  /** 请求资源不存在 */
  static readonly NOT_FOUND = 404;
  /** 服务器内部错误 */
  static readonly INTERNAL_SERVER_ERROR = 500;
  /** 服务不可用，可能是维护中或负载过高 */
  static readonly SERVICE_UNAVAILABLE = 503;

  // ========== 业务约定码（需前端特殊控制流，值与后端 ResultCode 对齐） ==========
  /** 对方当前不在线：非错误，接口仍返回数据（对齐后端 AUTH_USER_OFFLINE = 201408） */
  static readonly USER_OFFLINE = 201408;
}
