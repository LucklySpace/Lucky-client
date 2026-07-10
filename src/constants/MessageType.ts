/**
 * IM 协议的信令 / 信封码（与后端 IMessageType 逐码对齐）。
 *
 * 只承载：协议信令（认证/连接/心跳/确认/通知）与消息信封类型（单聊/群聊/通话/操作）。
 * 消息体内容类型见 MessageContentType；音视频通话子信令见 CallType（VIDEO_MESSAGE 信封内的 body.type）。
 * 码值即前后端线缆契约，勿随意变动。
 */
export const MessageType = {
    ERROR: { code: -1, description: "协议错误/非法数据包" },
    SUCCESS: { code: 0, description: "成功响应" },

    LOGIN: { code: 100, description: "登录" },
    LOGOUT: { code: 101, description: "退出登录" },
    LOGIN_EXPIRED: { code: 102, description: "登录过期" },
    REFRESH_TOKEN: { code: 103, description: "刷新 Token" },
    FORCE_LOGOUT: { code: 104, description: "强制下线" },
    TOKEN_ERROR: { code: 105, description: "Token 错误" },
    NOT_LOGIN: { code: 106, description: "未登录" },
    LOGIN_FAILED_TOO_MANY_TIMES: { code: 107, description: "登录失败次数过多" },

    REGISTER: { code: 200, description: "用户注册" },
    CONNECT: { code: 201, description: "建立连接" },
    DISCONNECT: { code: 202, description: "断开连接" },
    HEART_BEAT_PING: { code: 206, description: "心跳 (PING)" },
    HEART_BEAT_PONG: { code: 207, description: "心跳响应 (PONG)" },
    HEART_BEAT_FAILED: { code: 208, description: "心跳失败" },
    REGISTER_SUCCESS: { code: 209, description: "注册成功" },
    REGISTER_FAILED: { code: 210, description: "注册失败" },
    READ_CURSOR_UPDATED: { code: 211, description: "已读游标更新（多端已读同步）" },

    // 传输层回执 / 业务确认
    ACK: { code: 300, description: "确认" },
    ACK_RESP: { code: 301, description: "确认响应" },
    SEND_FAILED: { code: 304, description: "上行发送失败" },

    SYSTEM_NOTIFICATION: { code: 900, description: "系统通知" },
    BUSINESS_NOTIFICATION: { code: 903, description: "业务通知" },

    SINGLE_MESSAGE: { code: 1000, description: "单聊消息" },
    GROUP_MESSAGE: { code: 1001, description: "群聊消息" },
    VIDEO_MESSAGE: { code: 1002, description: "音视频通话信令" },
    GROUP_OPERATION: { code: 1005, description: "群组操作（通用）" },
    MESSAGE_OPERATION: { code: 1006, description: "消息操作 (通用)" },

    UNKNOWN: { code: 9999, description: "未知指令" },
} as const;
