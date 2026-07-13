import { ref } from "vue";
import { logger } from "@/hooks/useLogger";

// —— 自动播放解锁（模块级，仅注册一次）——
// 浏览器/webview 的自动播放策略：无用户手势时 audio.play() 会被拒(NotAllowedError)，
// 表现为「只有在用户刚操作过(前台活跃)时才出声」。首次用户手势时静音预播一次即可取得
// 后续「无手势也能播放」的许可(document 级 media engagement)，让后台/收到消息即时提示音能响。
let audioUnlocked = false;
const unlockAudioOnce = () => {
  if (audioUnlocked || typeof window === "undefined") return;
  audioUnlocked = true;
  try {
    const url = new URL(audioSrcMap[AudioEnum.MESSAGE_ALERT], import.meta.url).href;
    const a = new Audio(url);
    a.muted = true;
    a.play().then(() => { a.pause(); a.currentTime = 0; }).catch(() => void 0);
  } catch { /* ignore */ }
};
if (typeof window !== "undefined") {
  const onGesture = () => {
    unlockAudioOnce();
    window.removeEventListener("pointerdown", onGesture);
    window.removeEventListener("keydown", onGesture);
  };
  window.addEventListener("pointerdown", onGesture, { once: true });
  window.addEventListener("keydown", onGesture, { once: true });
}

export function useAudioPlayer() {
  // 缓存 Audio 实例
  const audios = new Map<AudioEnum, HTMLAudioElement>();
  // 循环播放的定时器 ID
  const loopTimers = new Map<AudioEnum, number>();
  // 上次单次播放时间戳（1s 限频）
  const lastPlayTime = ref(0);

  // 组件卸载时，自动停止所有循环，释放资源
  function clear() {
    loopTimers.forEach((_, tip) => stopLoop(tip));
    audios.clear();
    lastPlayTime.value = 0;
  }

  /** 获取或创建 Audio 元素 */
  function getAudio(tip: AudioEnum) {
    if (!audios.has(tip)) {
      const url = new URL(audioSrcMap[tip], import.meta.url).href;
      const audio = new Audio(url);
      audio.preload = "auto";
      audios.set(tip, audio);
    }
    return audios.get(tip)!;
  }

  /**
   * 播放一次提示音（1s 内限频）
   */
  function play(tip: AudioEnum) {
    const now = Date.now();
    if (now - lastPlayTime.value < 1000) return;
    lastPlayTime.value = now;

    const audio = getAudio(tip);
    audio.currentTime = 0;
    audio.play().catch(e => {
      logger.error("audio", "播放失败", e);
    });
  }

  /**
   * 循环播放提示音，可传入持续时长（毫秒），不传则无限循环
   */
  function playLoop(tip: AudioEnum, duration?: number) {
    stopLoop(tip); // 先清理已有

    const audio = getAudio(tip);
    audio.loop = true;
    audio.currentTime = 0;
    audio.play().catch(e => {
      logger.error("audio", "循环播放失败", e);
    });

    if (duration != null) {
      const timer = window.setTimeout(() => {
        stopLoop(tip);
      }, duration);
      loopTimers.set(tip, timer);
    }
  }

  /**
   * 停止循环播放
   */
  function stopLoop(tip: AudioEnum) {
    // 清定时器
    const timer = loopTimers.get(tip);
    if (timer != null) {
      clearTimeout(timer);
      loopTimers.delete(tip);
    }
    // 停掉 audio
    const audio = audios.get(tip);
    if (audio) {
      audio.loop = false;
      audio.pause();
      audio.currentTime = 0;
    }
  }

  return {
    play,
    playLoop,
    stopLoop,
    clear
  };
}

/** 枚举及对应音频文件映射，请根据项目实际路径修改 */
export enum AudioEnum {
  /** 消息提醒 */
  MESSAGE_ALERT = "message_alert",
  /** 通话提醒 */
  CALL_ALERT = "call_alert",
  /** 通话挂断提示音 */
  HAND_UP_ALERT = "handup_alert",
  /** 正在通话中提醒 */
  ONCALL_ALERT = "oncall_alert"
}

const audioSrcMap: Record<AudioEnum, string> = {
  [AudioEnum.MESSAGE_ALERT]: "../assets/audio/tip.wav",
  [AudioEnum.CALL_ALERT]: "../assets/audio/call.wav",
  [AudioEnum.HAND_UP_ALERT]: "../assets/audio/handup.wav",
  [AudioEnum.ONCALL_ALERT]: "../assets/audio/oncall.wav"
};
