/** 与 im-auth Auth*Dto 对齐 */

export type AuthType = "form" | "sms" | "scan";

/** LoginDto */
export interface LoginPayload {
  principal: string;
  credentials: string;
  authType: AuthType;
}

/** LoginVo（登录成功响应，节选常用字段；服务端为 @JsonInclude(NON_NULL)，字段按需出现） */
export interface LoginResult {
  userId: string;
  accessToken: string;
  refreshToken?: string;
  accessExpiresAt?: number;
  refreshExpiresAt?: number;
  region?: string;
  wsEndpoint?: string;
  wsFallbackEndpoints?: string[];
  /** 客户端可见配置（im_config 中 scope∈{CLIENT,BOTH} 的键值，裸串；平台专用配置绝不出现于此） */
  clientConfig?: Record<string, string>;
}

/** QrCodeQueryDto */
export interface QrCodeQuery {
  qrCode: string;
}

/** QrCodeScanDto */
export interface QrCodeScanPayload {
  qrCode: string;
  userId: string | number;
}

/** SmsSendQueryDto */
export interface SmsSendQuery {
  phone: string;
  captchaChallengeId: string;
  captchaToken: string;
  captchaDurationMs: number;
  captchaDistance: number;
  captchaTrack: string;
  captchaSignature: string;
}

/** SliderCaptchaChallengeQueryDto */
export interface SliderCaptchaChallengeQuery {
  phone: string;
}

/** SliderCaptchaChallengeVo */
export interface SliderCaptchaChallenge {
  challengeId: string;
  token: string;
  expireAt: number;
}

/** AuthUserIdQueryDto */
export interface AuthUserIdQuery {
  userId: string | number;
}

/** ChangePasswordDto */
export interface ChangePasswordPayload {
  userId: string | number;
  oldPassword: string;
  newPassword: string;
}
