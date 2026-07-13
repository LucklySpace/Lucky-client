/**
 * 发送前图片压缩（快、省、离主线程）。
 *
 * - 用 Web Worker + OffscreenCanvas 做原生解码/缩放/JPEG 编码，不阻塞 UI、无 IPC 序列化开销。
 * - 只压真正需要的：跳过 GIF(动图)/SVG(矢量)/已很小的图；压完反而更大则用原图。
 * - 任何环境不支持或异常都回退原图，绝不阻断发送。
 */

import { logger } from "@/hooks/useLogger";

/** 压缩档位：original=原图直发(不压) / hd=高清 / normal=普通。 */
export type CompressTier = "original" | "hd" | "normal";

/** 各档位预设（original 不压，不在此表）。 */
const TIER_PRESETS: Record<Exclude<CompressTier, "original">, { maxDimension: number; quality: number }> = {
  hd: { maxDimension: 3840, quality: 0.9 },
  normal: { maxDimension: 2560, quality: 0.82 },
};

/** 从环境变量 VITE_IMAGE_COMPRESS_TIER 解析档位（缺省/非法回退 normal）。 */
function resolveTier(): CompressTier {
  const raw = String(import.meta.env.VITE_IMAGE_COMPRESS_TIER ?? "normal").trim().toLowerCase();
  return raw === "original" || raw === "hd" || raw === "normal" ? raw : "normal";
}

export interface CompressOptions {
  /** 档位；不传则取环境变量 VITE_IMAGE_COMPRESS_TIER。 */
  tier?: CompressTier;
  /** 最长边上限（px），超过则等比缩小。默认取档位预设。 */
  maxDimension?: number;
  /** JPEG 质量 0~1。默认取档位预设。 */
  quality?: number;
  /** 小于该字节数不压缩（小图压缩收益低）。默认 80KB。 */
  minBytes?: number;
  /** 单张压缩超时（ms），超时回退原图。默认 8000。 */
  timeout?: number;
}

interface WorkerReply {
  id: number;
  ok: boolean;
  blob?: Blob;
  error?: string;
}

let worker: Worker | null = null;
let workerBroken = false;
let seq = 0;
const pending = new Map<number, { resolve: (b: Blob | null) => void }>();

function getWorker(): Worker | null {
  if (workerBroken) return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL("../worker/imageCompress.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<WorkerReply>) => {
      const { id, ok, blob } = e.data || ({} as WorkerReply);
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      p.resolve(ok && blob ? blob : null);
    };
    worker.onerror = () => {
      // Worker 整体失效：标记不可用，未决请求全部回退原图
      workerBroken = true;
      worker = null;
      for (const [, p] of pending) p.resolve(null);
      pending.clear();
    };
  } catch (e) {
    workerBroken = true;
    worker = null;
    logger.warn("image-compress", "创建压缩 Worker 失败，跳过压缩", e);
  }
  return worker;
}

const isCompressible = (file: File): boolean =>
  file.type.startsWith("image/") &&
  file.type !== "image/gif" && // 动图不压（会丢动画）
  file.type !== "image/svg+xml"; // 矢量无需压

const toJpegName = (name: string): string =>
  name.replace(/\.[^./\\]+$/, "") + ".jpg";

/**
 * 压缩单张图片；不适用/失败时原样返回。
 */
export async function compressImage(file: File, opts: CompressOptions = {}): Promise<File> {
  const tier = opts.tier ?? resolveTier();
  if (tier === "original") return file; // 原图直发，不压缩

  const preset = TIER_PRESETS[tier];
  const {
    maxDimension = preset.maxDimension,
    quality = preset.quality,
    minBytes = 80 * 1024,
    timeout = 8000,
  } = opts;

  if (!isCompressible(file) || file.size <= minBytes) return file;
  if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") return file;

  const w = getWorker();
  if (!w) return file;

  try {
    const id = ++seq;
    const blob = await new Promise<Blob | null>((resolve) => {
      pending.set(id, { resolve });
      w.postMessage({ id, file, maxDimension, quality });
      setTimeout(() => {
        if (pending.delete(id)) resolve(null); // 超时回退
      }, timeout);
    });

    // 压完更大或失败 → 用原图
    if (blob && blob.size > 0 && blob.size < file.size) {
      return new File([blob], toJpegName(file.name), { type: "image/jpeg", lastModified: Date.now() });
    }
    return file;
  } catch (e) {
    logger.warn("image-compress", "压缩失败，改发原图", e);
    return file;
  }
}
