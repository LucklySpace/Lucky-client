/** 与 im-auth Auth*Dto 对齐 */

export type AuthType = "form" | "sms" | "scan";

/** LoginDto */
export interface LoginPayload {
  principal: string;
  credentials: string;
  authType: AuthType;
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
