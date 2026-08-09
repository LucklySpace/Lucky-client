import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import api from "@/api";
import { logger } from "@/hooks/useLogger";

/**
 * 文件断点续传上传编排器（对齐 im-oss 分片直传契约）。
 *
 * 设计要点：
 * - **无状态续传**：分片大小取固定常量 {@link PART_SIZE}，`partNum`/`partSize` 是「文件大小的纯函数」，
 *   进程重启后按同一常量重新切片即字节对齐。续传的**唯一权威**是后端 `check` 返回的
 *   `undoneChunkMap`（仍缺的分片 → 预签名 PUT URL），不依赖任何本地持久化状态。
 * - **秒传优先**：`check` 命中 `isFinish` 直接返回，不传任何字节。
 * - **小文件走单发**：≤ {@link PART_SIZE} 的文件用原 `/file/upload`（含服务端 md5 秒传），
 *   语义与旧 `api.UploadFile` 完全一致，避免为小文件引入分片开销。
 * - **分片直传 S3/MinIO**：预签名 PUT 走 {@link tauriFetch} 直连对象存储，**绕过**应用的鉴权/签名
 *   拦截器与 baseURL；dev 环境放行自签证书（与 `Http.ts` 同策略）。
 *
 * 后端契约（im-oss `FileController`）：
 * - `GET  /file/multipart/check`  → `FileUploadProgressVo{ isNew, isFinish, path, uploadId, undoneChunkMap }`
 * - `POST /file/multipart/init`   → `FileChunkVo{ uploadUrl: {partNo→URL}, uploadId }`
 * - `POST /file/multipart/merge`  → `FileVo{ path, ... }`（幂等：已完成按成功重放）
 */

/** 分片大小（字节）。S3 分片下限 5MiB，取 8MiB 更稳；作为常量保证切片确定性。 */
export const PART_SIZE = 8 * 1024 * 1024;

/** 触发分片续传的阈值：大于一个分片才走分片（≤ 一片直接单发）。 */
const MULTIPART_THRESHOLD = PART_SIZE;

/** 分片直传的并发度。 */
const MAX_CONCURRENCY = 3;

/** 单个分片的最大重试次数（网络抖动兜底）。 */
const MAX_PART_RETRY = 3;

export interface UploadProgress {
  /** 已上传字节数（含续传时已在服务端的分片） */
  loaded: number;
  /** 文件总字节数 */
  total: number;
}

export interface ResumableUploadOptions {
  /** MIME 类型（缺省取 file.type） */
  contentType?: string;
  /** 进度回调 */
  onProgress?: (progress: UploadProgress) => void;
  /** 取消信号 */
  signal?: AbortSignal;
}

/** 后端 FileVo 的最小子集 —— 上层只关心 identifier / path。 */
export interface UploadedFileVo {
  identifier?: string;
  path?: string;
  url?: string;
  [key: string]: unknown;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 计算切片计划：partNum/partSize 纯由文件大小与常量决定（无状态续传的关键）。 */
function planParts(size: number): { partSize: number; partNum: number } {
  const partSize = PART_SIZE;
  const partNum = Math.max(1, Math.ceil(size / partSize));
  return { partSize, partNum };
}

/** 单个分片 [start, end) 的字节数。 */
function partByteLength(partNo: number, partSize: number, total: number): number {
  const start = (partNo - 1) * partSize;
  return Math.min(start + partSize, total) - start;
}

/** 把 undoneChunkMap 里所有缺片的字节数求和（用于续传初始进度）。 */
function sumUndoneBytes(urls: Record<string, string>, partSize: number, total: number): number {
  return Object.keys(urls).reduce((acc, partNoStr) => acc + partByteLength(Number(partNoStr), partSize, total), 0);
}

/** 直传单个分片到预签名 PUT URL（绕过应用拦截器）。 */
async function putPart(url: string, body: Uint8Array, signal?: AbortSignal): Promise<void> {
  const options: Record<string, unknown> = { method: "PUT", body, signal };
  // dev 后端/对象存储可能是自签 HTTPS（对齐 Http.ts）；生产构建 import.meta.env.DEV=false，绝不携带。
  if (import.meta.env.DEV) {
    options.danger = { acceptInvalidCerts: true, acceptInvalidHostnames: true };
  }
  const resp = await tauriFetch(url, options as any);
  if (!resp.ok) {
    throw new Error(`分片上传失败 HTTP ${resp.status}`);
  }
}

/** 并发上传给定分片集合（key=分片号，value=预签名 URL），带逐片重试。 */
async function uploadParts(
  file: File,
  urls: Record<string, string>,
  partSize: number,
  onChunkDone: (bytes: number) => void,
  signal?: AbortSignal
): Promise<void> {
  const entries = Object.entries(urls);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < entries.length) {
      if (signal?.aborted) throw new DOMException("上传已取消", "AbortError");
      const [partNoStr, url] = entries[cursor++];
      const partNo = Number(partNoStr);
      const start = (partNo - 1) * partSize;
      const end = Math.min(start + partSize, file.size);
      const body = new Uint8Array(await file.slice(start, end).arrayBuffer());

      let attempt = 0;
      for (;;) {
        try {
          await putPart(url, body, signal);
          break;
        } catch (err) {
          if (signal?.aborted) throw err;
          if (++attempt >= MAX_PART_RETRY) throw err;
          await sleep(300 * attempt);
        }
      }
      onChunkDone(end - start);
    }
  };

  const parallel = Math.min(MAX_CONCURRENCY, entries.length);
  await Promise.all(Array.from({ length: parallel }, () => worker()));
}

/** 小文件单发（含服务端 md5 秒传），与旧 `api.UploadFile` 语义一致。 */
async function singleShotUpload(file: File, identifier: string): Promise<UploadedFileVo> {
  const formData = new FormData();
  formData.append("file", file);
  return (await api.UploadFile(identifier, formData)) as UploadedFileVo;
}

/**
 * 断点续传上传一个文件，返回后端 FileVo。失败抛异常（AbortError 表示主动取消）。
 *
 * @param file       浏览器 File
 * @param identifier 文件内容 md5（与 im-oss 秒传/去重键的硬约定一致）
 */
export async function resumableUploadFile(
  file: File,
  identifier: string,
  options: ResumableUploadOptions = {}
): Promise<UploadedFileVo> {
  const total = file.size;

  // 小文件：单发（含秒传），不引入分片开销
  if (total <= MULTIPART_THRESHOLD) {
    return singleShotUpload(file, identifier);
  }

  const { partSize, partNum } = planParts(total);
  const contentType = options.contentType || file.type || "application/octet-stream";
  const fileName = file.name || "file";

  // 1. 查进度：续传/秒传的单一权威
  const progress = (await api.CheckMultipartUpload({ identifier })) as {
    isNew?: number | string;
    isFinish?: number | string;
    path?: string;
    uploadId?: string;
    undoneChunkMap?: Record<string, string>;
  };

  const isFinish = progress?.isFinish === 1 || progress?.isFinish === "1";
  if (isFinish) {
    // 秒传：整文件已存在且扫描通过，直接返回地址
    logger.info("file", "[上传] 秒传命中，跳过传输", { identifier });
    return { identifier, path: progress.path, url: progress.path };
  }

  let uploadUrls: Record<string, string>;
  const isNew = progress?.isNew === 1 || progress?.isNew === "1";
  if (isNew) {
    // 全新：初始化分片，拿每片预签名 PUT URL
    const initRes = (await api.InitMultipartUpload({
      identifier,
      fileName,
      fileSize: total,
      partSize,
      partNum,
      contentType,
    })) as { uploadUrl?: Record<string, string>; uploadId?: string };
    uploadUrls = initRes?.uploadUrl || {};
    logger.info("file", "[上传] 分片初始化完成", { identifier, partNum, uploadId: initRes?.uploadId });
  } else {
    // 续传：只补 undoneChunkMap 里的缺片
    uploadUrls = progress?.undoneChunkMap || {};
    logger.info("file", "[上传] 命中未完成任务，续传缺片", {
      identifier,
      remaining: Object.keys(uploadUrls).length,
    });
  }

  // 2. 上传缺片（并发 + 逐片重试）。初始进度 = 总量 − 缺片字节。
  let loaded = total - sumUndoneBytes(uploadUrls, partSize, total);
  options.onProgress?.({ loaded, total });
  await uploadParts(
    file,
    uploadUrls,
    partSize,
    (bytes) => {
      loaded += bytes;
      options.onProgress?.({ loaded, total });
    },
    options.signal
  );

  // 3. 合并（幂等：已完成按成功重放返回）
  const fileVo = (await api.MergeMultipartUpload({ identifier })) as UploadedFileVo;
  logger.info("file", "[上传] 分片合并完成", { identifier, path: fileVo?.path });
  return fileVo;
}
