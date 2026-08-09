<template>
  <div class="login-head">
    <!-- macOS uses native traffic lights; Windows/Linux use the System controls. -->
    <el-row class="login-head-drag" data-tauri-drag-region>
      <System v-if="!isMacPlatform" />
    </el-row>
  </div>

  <div class="login-control no-select">
    <div class="login-control-form">
      <Transition mode="out-in" name="login-panel">
        <div :key="activePanelKey" class="login-panel">
          <div v-if="loginType != 'scan'" class="login-control-avatar">
            <img :src="defaultImg" class="avatar" />
          </div>

          <!-- Account login form -->
          <el-form
            v-if="loginType === 'form'"
            ref="loginForms"
            class="account-login-form"
            v-model="loginForm"
            labelPosition="top"
            labelWidth="60px"
          >
            <div class="login-fields">
              <el-form-item :label="$t('pages.login.form.username')" prop="userId">
                <el-input v-model="loginForm.principal" :placeholder="$t('pages.login.placeholder.username')" type="text"></el-input>
              </el-form-item>
              <el-form-item :label="$t('pages.login.form.password')" prop="password">
                <el-input
v-model="loginForm.credentials" :placeholder="$t('pages.login.placeholder.password')" showPassword
                  type="password" @keyup.enter="login"></el-input>
              </el-form-item>
            </div>

            <div class="login-action-row">
              <a href="#" class="account-phone-link" @click.prevent="selectForm('sms')">{{ $t("pages.login.methods.phone") }}</a>
            </div>
            <el-button :loading="loginLoading" class="login-button" type="primary" @click.prevent="login()">{{
              $t("pages.login.title") }}
            </el-button>
          </el-form>

          <!-- Phone login form -->
          <el-form
            v-if="loginType === 'sms' && smsStep === 'phone'"
            ref="loginForms"
            :class="{ 'sms-phone-form--captcha': sliderVisible }"
            class="sms-login-form sms-phone-form"
            v-model="loginForm"
            labelPosition="top"
            labelWidth="60px"
          >
            <div class="login-fields login-fields--sms-phone">
              <el-form-item :label="$t('pages.login.form.phoneNumber')" prop="principal">
                <el-input
                  v-model="loginForm.principal"
                  :placeholder="$t('pages.login.placeholder.phoneNumber')"
                  type="text"
                  @keyup.enter="sendSmsCode"
                ></el-input>
              </el-form-item>
              <Transition name="slider-captcha">
                <div v-if="sliderVisible" class="slider-captcha-inline">
                  <div
                    ref="sliderTrackRef"
                    :class="{ dragging: sliderDragging, verified: sliderPassed }"
                    class="slider-captcha-track"
                    @pointerdown.prevent="startSlider"
                  >
                    <div :style="{ width: `${sliderFillWidth}px` }" class="slider-captcha-progress"></div>
                    <div class="slider-captcha-text">{{ sliderText }}</div>
                    <button
                      :style="{ transform: `translateX(${sliderProgress}px)` }"
                      class="slider-captcha-handle"
                      type="button"
                    >
                      <span class="slider-captcha-arrow">&gt;</span>
                    </button>
                  </div>
                </div>
              </Transition>
            </div>

            <div class="login-action-row">
              <a href="#" class="sms-account-link sms-account-link--single" @click.prevent="selectForm('form')">{{ $t("pages.login.methods.account") }}</a>
            </div>
            <el-button :disabled="isDisabled || sliderVisible || sliderPreparing" class="login-button" type="primary" @click.prevent="sendSmsCode">
              {{ buttonText }}
            </el-button>
          </el-form>

          <el-form
            v-if="loginType === 'sms' && smsStep === 'code'"
            ref="loginForms"
            class="sms-login-form sms-code-form"
            v-model="loginForm"
            labelPosition="top"
            labelWidth="60px"
          >
            <div class="login-fields">
              <div class="sms-phone-summary">
                <span>{{ loginForm.principal }}</span>
                <a href="#" @click.prevent="backToSmsPhone">{{ $t("pages.login.actions.changePhone") }}</a>
              </div>

              <el-form-item class="sms-code-item" :label="$t('pages.login.form.code')" prop="credentials">
                <div class="sms-code-field">
                  <el-input-otp
                    v-model="loginForm.credentials"
                    :aria-label="$t('pages.login.placeholder.code')"
                    :length="6"
                    :validator="validateOtpChar"
                    inputmode="numeric"
                    type="underlined"
                    @finish="login"
                  />
                </div>
              </el-form-item>
              <Transition name="slider-captcha">
                <div v-if="sliderVisible" class="slider-captcha-inline">
                  <div
                    ref="sliderTrackRef"
                    :class="{ dragging: sliderDragging, verified: sliderPassed }"
                    class="slider-captcha-track"
                    @pointerdown.prevent="startSlider"
                  >
                    <div :style="{ width: `${sliderFillWidth}px` }" class="slider-captcha-progress"></div>
                    <div class="slider-captcha-text">{{ sliderText }}</div>
                    <button
                      :style="{ transform: `translateX(${sliderProgress}px)` }"
                      class="slider-captcha-handle"
                      type="button"
                    >
                      <span class="slider-captcha-arrow">&gt;</span>
                    </button>
                  </div>
                </div>
              </Transition>
            </div>

            <div class="login-action-row login-action-row--split">
              <el-button
                :disabled="isDisabled || sliderVisible || sliderPreparing"
                class="sms-code-button"
                link
                type="primary"
                @click.prevent="sendSmsCode"
              >
                {{ buttonText }}
              </el-button>
              <a href="#" class="sms-account-link" @click.prevent="selectForm('form')">{{ $t("pages.login.methods.account") }}</a>
            </div>
            <el-button :loading="loginLoading" class="login-button" type="primary" @click="login()">{{ $t("pages.login.title") }}
            </el-button>
          </el-form>

          <!-- QR code login form -->
          <el-form v-if="loginType === 'scan'" ref="loginForms" labelPosition="top">
            <el-form-item prop="scan">
              <div style="margin: 0 auto; margin-bottom: 20px; font-size: 16px">{{ $t("pages.login.methods.qrcode") }}</div>
              <div class="qr-code">
                <img v-if="qrCodeUrl" :alt="$t('pages.login.qrcode.loading')" :src="qrCodeUrl" class="lazy-img" />
                <span v-else>{{ $t("pages.login.qrcode.loading") }}</span>
              </div>
            </el-form-item>

            <a href="#" style="float: right" @click.prevent="selectForm('form')">{{ $t("pages.login.methods.account") }}</a>
            <br />
          </el-form>
        </div>
      </Transition>
    </div>
    <Transition name="login-corner">
      <button
        v-if="loginType != 'scan'"
        class="login-switch-button"
        :title="$t('pages.login.methods.qrcode')"
        type="button"
        @click="selectForm('scan')"
      >
        <svg-icon :name="'qrcode'" class="login-svg" color="#409eff" size="36px" />
      </button>
    </Transition>

  </div>
</template>

<script lang="ts" setup>
import api from "@/api";
import defaultImg from '@/assets/img/icon1.png';
import System from "@/components/System/index.vue";
import svgIcon from "@/components/SvgIcon/index.vue";
import { useSystemClose } from "@/hooks/useSystem";
import { useUserStore } from "@/store/modules/user";
import RSA from "@/utils/Auth";
import { buildLoginDeviceProfile } from "@/utils/deviceProfile";
import type { SliderCaptchaChallenge } from "@/types/auth";
import { ElMessage, ElMessageBox } from "element-plus";

const { t, locale } = useI18n();
const { currPlatform } = useSystemClose();
const isMacPlatform = computed(() => currPlatform === "macos" || currPlatform === "ios");

// Shared RSA encryptor.
const rsa = new RSA();
const userStore = useUserStore();
const log = useLogger();

// Current login method.
const loginType = ref<"form" | "sms" | "scan">("form");
const smsStep = ref<"phone" | "code">("phone");
const activePanelKey = computed(() => loginType.value === "sms" ? `sms-${smsStep.value}` : loginType.value);

// Login button loading state.
const loginLoading = ref(false);

// Public key initialization state.
const isPublicKeyReady = ref(false);

// Initialize login window by loading the RSA public key.
const initPublicKey = async (): Promise<boolean> => {
  try {
    const res: any = await api.GetPublicKey();
    if (res?.publicKey) {
      rsa.setPublicKey(res.publicKey);
      isPublicKeyReady.value = true;
      return true;
    }
    log.warn("login", "Failed to load public key: invalid response");
    return false;
  } catch (error) {
    log.error("login", "Failed to load public key", error);
    ElMessage.error(t("pages.login.messages.initFailed"));
    return false;
  }
};

// Login form state.
const loginForm = ref({
  principal: "10001",
  credentials: "123456"
});

// SMS countdown button state.
const buttonText = ref(t("pages.login.buttons.sendCode"));
const isDisabled = ref(false);
const smsTimerId = ref<ReturnType<typeof setInterval> | null>(null);
const sliderVisible = ref(false);
const sliderDragging = ref(false);
const sliderPassed = ref(false);
const sliderPreparing = ref(false);
const sliderSending = ref(false);
const sliderProgress = ref(0);
const sliderTrackWidth = ref(0);
const sliderTrackRef = ref<HTMLElement | null>(null);
const sliderPhone = ref("");
const sliderChallenge = ref<SliderCaptchaChallenge | null>(null);
const sliderTrackPoints = ref<string[]>([]);
let sliderStartOffset = 0;
let sliderStartAt = 0;
let sliderStartY = 0;
const sliderMax = ref(0);
const sliderHandleWidth = 42;
const sliderText = computed(() => {
  if (sliderPreparing.value) return t("pages.login.captcha.preparing");
  if (sliderSending.value) return t("pages.login.captcha.sending");
  return sliderPassed.value ? t("pages.login.captcha.passed") : t("pages.login.captcha.slide");
});
const sliderFillWidth = computed(() => Math.min(sliderTrackWidth.value, sliderProgress.value + sliderHandleWidth));

// QR code login state.
const qrCodeUrl = ref("");
const qrCode = ref("");
const qrCodeExpireAt = ref<number>(0);
const scanIntervalId = ref<ReturnType<typeof setInterval> | null>(null);

// Clear SMS countdown timer.
const clearSmsTimer = () => {
  if (smsTimerId.value) {
    clearInterval(smsTimerId.value);
    smsTimerId.value = null;
  }
};

// Clear QR code polling timer.
const clearScanInterval = () => {
  if (scanIntervalId.value) {
    clearInterval(scanIntervalId.value);
    scanIntervalId.value = null;
  }
};

// Clear login form.
const clearUserInfo = () => {
  loginForm.value.principal = "";
  loginForm.value.credentials = "";
};

// SMS countdown.
const startSmsCountdown = () => {
  clearSmsTimer();
  let count = 60;
  isDisabled.value = true;
  buttonText.value = `${count}s`;

  smsTimerId.value = setInterval(() => {
    count--;
    buttonText.value = `${count}s`;
    if (count <= 0) {
      clearSmsTimer();
      buttonText.value = t("pages.login.buttons.sendCode");
      isDisabled.value = false;
    }
  }, 1000);
};

watch(locale, () => {
  if (!isDisabled.value) {
    buttonText.value = t("pages.login.buttons.sendCode");
  }
});

// Switch login method.
const selectForm = (type: "form" | "sms" | "scan") => {
  // Clear stale timers when switching panels.
  if (loginType.value === "scan") {
    clearScanInterval();
  }

  loginType.value = type;
  smsStep.value = "phone";
  loginForm.value.credentials = "";
  loginForm.value.principal = "";
  sliderVisible.value = false;
  resetSlider();

  if (type === "scan") {
    requestQRCode();
  }
};

const backToSmsPhone = () => {
  smsStep.value = "phone";
  loginForm.value.credentials = "";
};

const validateSmsPhone = () => {
  const phone = loginForm.value.principal.trim();

  if (!phone) {
    ElMessage.warning(t("pages.login.placeholder.phoneNumber"));
    return "";
  }

  if (!/^1[3-9]\d{9}$/.test(phone)) {
    ElMessage.warning(t("pages.login.messages.phoneFormatError"));
    return "";
  }

  return phone;
};

// Form validation.
const validateForm = (): boolean => {
  const { principal, credentials } = loginForm.value;

  if (!principal.trim()) {
    ElMessage.warning(loginType.value === "sms" ? t("pages.login.placeholder.phoneNumber") : t("pages.login.placeholder.username"));
    return false;
  }

  if (!credentials.trim()) {
    ElMessage.warning(loginType.value === "sms" ? t("pages.login.placeholder.code") : t("pages.login.placeholder.password"));
    return false;
  }

  // Phone format validation.
  if (loginType.value === "sms" && !/^1[3-9]\d{9}$/.test(principal.trim())) {
    ElMessage.warning(t("pages.login.messages.phoneFormatError"));
    return false;
  }

  return true;
};

const validateOtpChar = (char: string) => /^\d$/.test(char);

watch(
  () => loginForm.value.principal,
  (phone) => {
    if (!sliderVisible.value || sliderSending.value) return;
    if (phone.trim() === sliderPhone.value) return;
    sliderVisible.value = false;
    resetSlider();
  }
);

// Login.
const login = async () => {
  if (!validateForm()) return;

  // Ensure the public key is ready.
  if (!isPublicKeyReady.value) {
    const success = await initPublicKey();
    if (!success) {
      ElMessage.error(t("pages.login.messages.initFailed"));
      return;
    }
  }

  const password = rsa.rsaPublicData(loginForm.value.credentials.trim());
  if (!password) {
    // Reload the public key after encryption failure.
    ElMessage.warning(t("pages.login.messages.encryptRetry"));
    isPublicKeyReady.value = false;
    const success = await initPublicKey();
    if (!success) return;

    // Retry encryption with the refreshed key.
    const retryPassword = rsa.rsaPublicData(loginForm.value.credentials.trim());
    if (!retryPassword) {
      ElMessage.error(t("pages.login.messages.encryptFailed"));
      return;
    }
  }

  loginLoading.value = true;

  try {
    const formData = {
      principal: loginForm.value.principal.trim(),
      credentials: password || rsa.rsaPublicData(loginForm.value.credentials.trim()),
      authType: loginType.value,
      // 登录环境画像：换设备/异地登录识别的数据源（服务端 LoginDto 可选字段）
      ...(await buildLoginDeviceProfile())
    };
    const challenge = await userStore.login(formData);
    if (challenge?.needVerify) {
      await handleLoginChallenge(challenge);
    }
  } catch (error: any) {
    // Errors are surfaced by the store.
    log.error("login", "Login failed", error);
  } finally {
    loginLoading.value = false;
  }
};

/**
 * 异地/新设备登录挑战：自动向绑定手机发码 → 弹框输码 → 校验通过后由 store 完成落地。
 * 验证码错误保留弹框重输（MessageBox 校验回调），票据过期由服务端 401 抛回、提示重新登录。
 */
const handleLoginChallenge = async (challenge: { ticket: string; reason?: string; maskedMobile?: string }) => {
  try {
    await api.LoginVerifySms(challenge.ticket);
  } catch (error) {
    log.error("login", "Failed to send verify sms", error);
    ElMessage.error(t("pages.login.messages.verifySmsFailed"));
    return;
  }
  try {
    const { value: code } = await ElMessageBox.prompt(
      t("pages.login.messages.verifyPrompt", { mobile: challenge.maskedMobile || "****" }),
      t(challenge.reason === "NEW_REGION"
        ? "pages.login.messages.verifyTitleRegion"
        : "pages.login.messages.verifyTitleDevice"),
      {
        confirmButtonText: t("pages.login.messages.verifyConfirm"),
        cancelButtonText: t("pages.login.messages.verifyCancel"),
        inputPattern: /^\d{4,8}$/,
        inputErrorMessage: t("pages.login.messages.verifyCodeInvalid")
      }
    );
    await userStore.verifyLogin(challenge.ticket, code);
  } catch (error: any) {
    if (error === "cancel" || error?.action === "cancel") return; // 用户放弃
    log.error("login", "Login verify failed", error);
    ElMessage.error(t("pages.login.messages.verifyFailed"));
  }
};

// Send SMS code.
const sendSmsCode = async () => {
  if (isDisabled.value || sliderPreparing.value) return;
  const phone = validateSmsPhone();
  if (!phone) return;
  if (sliderVisible.value) return;

  resetSlider();
  sliderPhone.value = phone;
  sliderPreparing.value = true;
  try {
    const captcha = await api.GetSliderCaptchaChallenge({ phone }) as SliderCaptchaChallenge;
    if (!captcha?.challengeId || !captcha?.token) {
      ElMessage.error(t("pages.login.messages.captchaFailed"));
      return;
    }
    sliderChallenge.value = captcha;
    sliderVisible.value = true;
    void nextTick(updateSliderMax);
  } catch (error) {
    log.error("login", "Failed to issue slider captcha", error);
    ElMessage.error(t("pages.login.messages.captchaFailed"));
  } finally {
    sliderPreparing.value = false;
  }
};

const requestSmsCode = async (phone: string) => {
  if (!phone) return false;
  const captcha = sliderChallenge.value;
  if (!captcha?.challengeId || !captcha?.token) {
    ElMessage.error(t("pages.login.messages.captchaFailed"));
    return false;
  }

  try {
    const captchaDurationMs = currentSliderDuration();
    const captchaDistance = Math.round(sliderProgress.value);
    const captchaTrack = encodeSliderTrack(captchaDurationMs, captchaDistance);
    const captchaSignature = await signSliderCaptcha(
      captcha.token,
      captcha.challengeId,
      phone,
      captchaDistance,
      captchaDurationMs,
      captchaTrack
    );
    await api.Sms({
      phone,
      captchaChallengeId: captcha.challengeId,
      captchaToken: captcha.token,
      captchaDurationMs,
      captchaDistance,
      captchaTrack,
      captchaSignature
    });
    ElMessage.success(t("pages.login.messages.codeSent"));
    loginForm.value.credentials = "";
    smsStep.value = "code";
    startSmsCountdown();
    return true;
  } catch (error) {
    log.error("login", "Failed to send SMS code", error);
    ElMessage.error(t("pages.login.messages.codeSendFailed"));
    return false;
  }
};

const resetSlider = () => {
  sliderPassed.value = false;
  sliderDragging.value = false;
  sliderPreparing.value = false;
  sliderSending.value = false;
  sliderProgress.value = 0;
  sliderTrackWidth.value = 0;
  sliderChallenge.value = null;
  sliderTrackPoints.value = [];
  sliderStartAt = 0;
  sliderStartY = 0;
};

const updateSliderMax = () => {
  sliderTrackWidth.value = sliderTrackRef.value?.clientWidth ?? 0;
  sliderMax.value = Math.max(0, sliderTrackWidth.value - sliderHandleWidth);
};

const startSlider = (event: PointerEvent) => {
  if (sliderPassed.value || sliderSending.value) return;
  updateSliderMax();
  sliderDragging.value = true;
  sliderStartOffset = event.clientX - sliderProgress.value;
  sliderStartAt = performance.now();
  sliderStartY = event.clientY;
  sliderTrackPoints.value = [];
  sampleSliderTrack(event, 0);
  window.addEventListener("pointermove", moveSlider);
  window.addEventListener("pointerup", endSlider);
};

const moveSlider = (event: PointerEvent) => {
  if (!sliderDragging.value) return;
  sliderProgress.value = Math.min(sliderMax.value, Math.max(0, event.clientX - sliderStartOffset));
  sampleSliderTrack(event);
};

const currentSliderDuration = () => Math.max(0, Math.round(performance.now() - sliderStartAt));

const sampleSliderTrack = (event: PointerEvent, durationMs = currentSliderDuration(), forceX?: number) => {
  const x = Math.round(forceX ?? sliderProgress.value);
  const y = Math.round(event.clientY - sliderStartY);
  const tMs = Math.round(durationMs);
  const last = sliderTrackPoints.value.at(-1);
  const lastParts = last?.split(",") ?? [];
  const lastX = Number(lastParts[0] ?? -1);
  const lastT = Number(lastParts[2] ?? -1);

  if (last && Math.abs(x - lastX) < 2 && tMs - lastT < 16) return;
  if (sliderTrackPoints.value.length >= 32) {
    sliderTrackPoints.value.shift();
  }
  sliderTrackPoints.value.push(`${x},${y},${tMs}`);
};

const encodeSliderTrack = (durationMs: number, distance: number) => {
  const track = [...sliderTrackPoints.value];
  const last = track.at(-1);
  if (!last || Number(last.split(",")[0]) !== distance) {
    track.push(`${distance},0,${durationMs}`);
  }
  return track.join(";");
};

const signSliderCaptcha = async (
  token: string,
  challengeId: string,
  phone: string,
  distance: number,
  durationMs: number,
  track: string
) => {
  if (!globalThis.crypto?.subtle) {
    throw new Error("WebCrypto unavailable");
  }
  const encoder = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    encoder.encode(token),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const payload = `${challengeId}|${phone}|${distance}|${durationMs}|${track}`;
  const signature = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return Array.from(new Uint8Array(signature))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
};

const endSlider = async (event: PointerEvent) => {
  if (!sliderDragging.value) return;
  sliderDragging.value = false;
  window.removeEventListener("pointermove", moveSlider);
  window.removeEventListener("pointerup", endSlider);

  if (sliderProgress.value >= sliderMax.value - 4) {
    sliderProgress.value = sliderMax.value;
    sampleSliderTrack(event, currentSliderDuration(), Math.round(sliderMax.value));
    sliderPassed.value = true;
    sliderSending.value = true;
    const sent = await requestSmsCode(sliderPhone.value);
    sliderSending.value = false;
    if (!sent) {
      resetSlider();
      return;
    }
    window.setTimeout(() => {
      sliderVisible.value = false;
      resetSlider();
    }, 280);
    return;
  }

  resetSlider();
};

// Generate QR code id.
const generateQRCodeId = (): string => {
  return `${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 10)}`;
};

// Request QR code.
const requestQRCode = async () => {
  clearScanInterval();
  qrCodeUrl.value = "";

  try {
    qrCode.value = generateQRCodeId();
    const result: any = await api.GetQRCode({ qrCode: qrCode.value });

    if (result?.imageBase64) {
      qrCodeUrl.value = result.imageBase64;
      qrCodeExpireAt.value = result.expireAt || (Date.now() + 180000); // Default: 3 minutes.
      startQRCodePolling(qrCode.value);
    } else {
      ElMessage.error(t("pages.login.qrcode.error"));
    }
  } catch (error) {
    log.error("login", "Failed to request QR code", error);
    ElMessage.error(t("pages.login.qrcode.error"));
  }
};

// Poll QR code status.
const startQRCodePolling = (code: string) => {
  clearScanInterval();

  scanIntervalId.value = setInterval(async () => {
    // Check expiration.
    if (Date.now() > qrCodeExpireAt.value) {
      clearScanInterval();
      ElMessage.warning(t("pages.login.qrcode.expired"));
      requestQRCode();
      return;
    }

    try {
      const result: any = await api.CheckQRCodeStatus({ qrCode: code });

      if (!result || result.code !== code) return;

      const statusHandlers: Record<string, () => Promise<void> | void> = {
        EXPIRED: () => {
          clearScanInterval();
          ElMessage.warning(t("pages.login.qrcode.expired"));
          return requestQRCode();
        },
        SCANNED: () => undefined,
        AUTHORIZED: async () => {
          clearScanInterval();
          const formData = {
            principal: code,
            credentials: result.extra?.password,
            authType: loginType.value
          };

          if (!formData.credentials) {
            ElMessage.error(t("pages.login.messages.authInvalid"));
            requestQRCode();
            return;
          }

          try {
            await userStore.login(formData);
          } catch (error) {
            log.error("login", "QR code login failed", error);
          }
        }
      };
      await statusHandlers[result.status]?.();
    } catch (error) {
      log.error("login", "Failed to check QR code status", error);
      // Network errors should not stop polling.
    }
  }, 3000);
};

onMounted(() => {
  clearUserInfo();
  initPublicKey();
});

onUnmounted(() => {
  // Clear timers and pointer listeners.
  clearSmsTimer();
  clearScanInterval();
  window.removeEventListener("pointermove", moveSlider);
  window.removeEventListener("pointerup", endSlider);
});
</script>

<style lang="scss" scoped>
.login-head {
  // border-bottom: 1px solid var(--header-border-bottom-color);
  position: relative;
  height: 30px;
  background-color: var(--header-bg-color);
}

.login-head-drag {
  position: relative;
  height: 30px;
}

.login-control {
  position: relative;
  margin: 0;
  padding: 0;
  width: 100%;
  height: calc(100vh - 30px);
  overflow: hidden;
  background-color: var(--content-bg-color);
}

.login-control-form {
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  justify-content: start;
  align-items: center;
}

.login-panel {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.login-panel-enter-active,
.login-panel-leave-active {
  transition: opacity 0.22s cubic-bezier(0.2, 0.8, 0.2, 1),
    transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.login-panel-enter-from {
  opacity: 0;
  transform: translateX(18px) scale(0.98);
}

.login-panel-leave-to {
  opacity: 0;
  transform: translateX(-18px) scale(0.98);
}

.login-corner-enter-active,
.login-corner-leave-active {
  transition: opacity 0.2s ease, transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.login-corner-enter-from,
.login-corner-leave-to {
  opacity: 0;
  transform: translate(14px, 14px) rotate(10deg) scale(0.84);
}

.slider-captcha-enter-active,
.slider-captcha-leave-active {
  transition: opacity 0.18s ease, transform 0.18s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.slider-captcha-enter-from,
.slider-captcha-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

.slider-captcha-inline {
  width: 230px;
  margin-top: 6px;
}

.slider-captcha-track {
  position: relative;
  height: 42px;
  margin-top: 0;
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 21px;
  background: var(--el-fill-color-light);
  cursor: pointer;
  touch-action: none;
  user-select: none;
}

.slider-captcha-progress {
  position: absolute;
  inset: 0 auto 0 0;
  background: linear-gradient(90deg, rgb(64 158 255 / 18%), rgb(64 158 255 / 34%));
  transition: width 0.12s ease;
}

.slider-captcha-track.dragging .slider-captcha-progress {
  transition: none;
}

.slider-captcha-track.verified .slider-captcha-progress {
  background: linear-gradient(90deg, rgb(103 194 58 / 20%), rgb(103 194 58 / 38%));
}

.slider-captcha-text {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  pointer-events: none;
}

.slider-captcha-track.verified .slider-captcha-text {
  color: var(--el-color-success);
}

.slider-captcha-handle {
  position: absolute;
  top: 3px;
  left: 3px;
  z-index: 2;
  display: flex;
  width: 36px;
  height: 36px;
  align-items: center;
  justify-content: center;
  padding: 0;
  color: #fff;
  background: var(--el-color-primary);
  border: none;
  border-radius: 50%;
  box-shadow: 0 6px 16px rgb(64 158 255 / 35%);
  cursor: grab;
  transition: background-color 0.16s ease, box-shadow 0.16s ease;
}

.slider-captcha-handle:active {
  cursor: grabbing;
}

.slider-captcha-track.verified .slider-captcha-handle {
  background: var(--el-color-success);
  box-shadow: 0 6px 16px rgb(103 194 58 / 32%);
}

.slider-captcha-arrow {
  font-size: 18px;
  font-weight: 600;
  line-height: 1;
}

.login-button {
  border-radius: 5px;
  width: 200px;
  height: 35px;
  margin: 0 auto;
  display: block;
}

.login-fields {
  width: 230px;
  min-height: 146px;
}

.login-action-row {
  display: flex;
  width: 230px;
  height: 24px;
  align-items: center;
  justify-content: flex-end;
  margin: 0 0 16px;
}

.login-action-row--split {
  justify-content: space-between;
}

.account-login-form {
  .account-phone-link {
    display: inline-flex;
    margin: 0;
    text-align: right;
  }
}

.sms-login-form {
  :deep(.el-form-item) {
    margin-bottom: 16px;
  }

  :deep(.el-form-item__label) {
    margin-bottom: 6px;
    padding-bottom: 0;
  }
}

.sms-phone-form {
  :deep(.el-form-item) {
    margin-bottom: 16px;
  }
}

.sms-phone-form--captcha {
  .login-fields--sms-phone {
    min-height: 170px;
  }
}

.sms-code-form {
  padding-top: 4px;
}

.sms-phone-summary {
  display: flex;
  width: 230px;
  align-items: center;
  justify-content: space-between;
  margin: 0 0 18px;
  color: var(--el-text-color-secondary);
  font-size: 14px;

  span {
    color: var(--el-text-color-regular);
    font-size: 15px;
  }
}

.sms-code-item {
  :deep(.el-form-item__label) {
    margin-bottom: 2px;
  }

  :deep(.el-form-item__content) {
    line-height: 1;
  }
}

.sms-code-field {
  display: flex;
  width: 100%;
  flex-direction: column;
  align-items: flex-end;

  :deep(.el-input-otp) {
    --el-input-otp-size: 28px;
    --el-input-otp-field-width: 30px;
    --el-input-otp-gap: 8px;

    width: 100%;
    justify-content: space-between;
    height: 28px;
  }

  :deep(.el-input-otp__input-field) {
    width: 30px;
    height: 28px;
  }

  :deep(.el-input-otp__input) {
    font-size: 18px;
    font-weight: 500;
  }
}

.sms-code-button {
  height: 20px;
  padding: 0;
}

.sms-action-row {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  margin: 0;
}

.sms-account-link {
  display: inline-flex;
  margin: 0;
  text-align: right;
}

.el-form-item__label {
  justify-content: flex-start !important;
}

.el-form-item {
  width: 230px;
}

.avatar {
  position: relative;
  width: 70px;
  height: 70px;
  background-color: transparent;
  border-radius: 5px;
  border: transparent;
  margin: 5px;
}

a {
  color: #1677ff;
  text-decoration: none;
  background-color: transparent;
  font-size: 14px;
  outline: none;
  cursor: pointer;
  transition: color 0.3s;
}

.qr-code {
  margin-top: 10px;
  width: 200px;
  height: 200px;
  margin: 0 auto;

  img {
    width: 100%;
    height: 100%;
  }
}

.login-switch-button {
  position: absolute;
  right: 0;
  bottom: 0;
  display: flex;
  width: 42px;
  height: 42px;
  align-items: flex-end;
  justify-content: flex-end;
  padding: 0;
  color: #409eff;
  background: transparent;
  border: none;
  cursor: pointer;
  overflow: hidden;
  transition: filter 0.18s ease;

  &:hover {
    filter: brightness(1.06);
  }
}

.login-svg {
  display: block;
  transform: translate(-8px, -8px) rotateX(180deg);
  transform-origin: center;
}

.send-code-button {
  color: var(--el-color-primary);
}
</style>
