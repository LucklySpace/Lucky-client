/**
 * 图片压缩 Worker（离主线程，原生解码/缩放/编码，快且不卡 UI）。
 *
 * 用 createImageBitmap 原生解码 + OffscreenCanvas 缩放 + convertToBlob 原生编码 JPEG。
 * 任何异常都回传 ok:false，主线程据此回退原图。
 */

interface CompressRequest {
  id: number;
  file: Blob;
  maxDimension: number;
  quality: number;
}

self.onmessage = async (e: MessageEvent<CompressRequest>) => {
  const { id, file, maxDimension, quality } = e.data;
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;

    // 仅在超过上限时按比例缩小；否则保持原尺寸只做重编码
    const scale = Math.min(1, maxDimension / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));

    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      (self as unknown as Worker).postMessage({ id, ok: false, error: "no 2d context" });
      return;
    }
    // 白底：JPEG 无透明通道，透明像素填白（对标主流 IM，避免变黑）
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();

    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
    (self as unknown as Worker).postMessage({ id, ok: true, blob });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: String(err) });
  }
};

export {};
