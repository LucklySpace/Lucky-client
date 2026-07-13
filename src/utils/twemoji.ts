/**
 * 跨平台 emoji 图片化（Twemoji 方案，零第三方运行时依赖）。
 *
 * 原生 emoji 依赖系统字体：macOS=Apple Color Emoji、Windows=Segoe UI Emoji、Linux 常无彩色 emoji 字体（豆腐块），
 * 且不同系统/版本对同一码点字形不同、部分 ZWJ/肤色/旗帜序列渲染不一致。改用统一的 Twemoji 图片集渲染，
 * 保证 Win/Mac/Linux 像素一致。
 *
 * 资源来自 `@twemoji/svg`：由 vite.config 里的 `twemoji-assets` 插件在 dev 用中间件、build 时全量拷到 `twemoji/`
 * 目录下（离线可用、无 CDN）。这里只内联 Twemoji 的「码点→文件名」算法。取不到（罕见新码点）时由调用方 img 的
 * @error 回退到系统原生字符。
 */

const U200D = "‍"; // ZWJ
const UFE0F_G = /️/g; // 变体选择符 VS16

/** 资源基址：相对当前文档（Tauri base "./"），指向 twemoji-assets 插件产出的目录。 */
const TWEMOJI_BASE = "twemoji/";

/** 把 emoji 串转成用 `-` 连接的十六进制码点序列（处理代理对）。 */
function toCodePoints(text: string): string {
  const out: string[] = [];
  let high = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (high) {
      out.push((0x10000 + ((high - 0xd800) << 10) + (c - 0xdc00)).toString(16));
      high = 0;
    } else if (c >= 0xd800 && c <= 0xdbff) {
      high = c;
    } else {
      out.push(c.toString(16));
    }
  }
  return out.join("-");
}

/** Twemoji 取图规则：无 ZWJ 时去掉 VS16(FE0F)，有 ZWJ 则保留完整码点。 */
function iconName(emoji: string): string {
  return toCodePoints(emoji.indexOf(U200D) < 0 ? emoji.replace(UFE0F_G, "") : emoji);
}

/** 单个 emoji 的本地图片地址。 */
export function emojiImageUrl(emoji: string): string {
  return `${TWEMOJI_BASE}${iconName(emoji)}.svg`;
}
