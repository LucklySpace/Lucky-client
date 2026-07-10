/**
 * WebSocket 通信信封（与服务端 IMessageWrap / im_connect.proto 对齐）。
 *
 * 收发两端统一使用该结构，避免通信/认证热路径散落 `any`：
 * - 上行：客户端构造 { code, requestId, deviceType, data } 发送。
 * - 下行：服务端回包解码后同样映射为该结构（data 为已解包的业务负载）。
 */
export interface IMessageEnvelope<T = unknown> {
  /** 消息类型码（对应 MessageType.*.code / 服务端 IMessageType） */
  code: number;
  /** 请求 ID（客户端生成，用于 ACK_RESP / SEND_FAILED 关联） */
  requestId?: string;
  /** 兼容服务端下划线字段名 */
  request_id?: string;
  /** 认证令牌（仅注册/心跳等上行使用） */
  token?: string;
  /** 设备类型 */
  deviceType?: string;
  /** 时间戳（毫秒） */
  timestamp?: number;
  /** 路由/平台等元数据 */
  metadata?: Record<string, string>;
  /** 文本信息（如失败原因、心跳提示） */
  message?: string;
  /** 业务负载（按 code 不同而不同） */
  data?: T;
}

/** 上行发送时的可选项 */
export interface WsSendOptions {
  protocol?: "proto" | "json";
  sendAsRawBytes?: boolean;
}
