/**
 * 输入编辑器核心逻辑
 * 处理光标、选区、内容解析、草稿管理、文件队列等
 */

import type { IMessagePart } from "@/models";
import { storage } from "@/utils/Storage";
import type { Ref } from "vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";

// ==================== 文件队列项类型 ====================

export interface PendingFile {
  id: string;
  file: File;
  name: string;
  size: number;
  type: string;
  kind: "image" | "video" | "file";
  preview?: string;
  uploading?: boolean;
  progress?: number;
}

// 零宽字符正则
const ZERO_WIDTH_REGEX = /[\u200B\uFEFF\u200C\u200D]/g;

// 草稿存储 key
const DRAFT_STORAGE_KEY = "chat_drafts";

/**
 * 草稿 HTML 是否含实际内容：纯文本 / 图片表情 / @提及 chip 才算有内容。
 * 空编辑器产生的 `<br>`、`<div><br></div>`、`&nbsp;`、零宽字符等一律视为空——
 * 避免「没有内容却显示草稿」。与编辑器 hasTextContent() 口径一致（文本或 img/mention）。
 */
export const draftHtmlHasContent = (html?: string | null): boolean => {
  if (!html) return false;
  if (/<img\b/i.test(html)) return true; // 图片 / 自定义表情
  const text = html
    .replace(/<[^>]*>/g, "") // 去标签（含 <br>、<div> 等）
    .replace(/&nbsp;/gi, " ")
    .replace(/[​﻿\s]/g, ""); // 去零宽 + 所有空白
  return text.length > 0;
};

type DetectedFileKind = "image" | "video" | "file";

/**
 * 判断字节序列是否匹配目标魔数
 */
const matchBytes = (source: Uint8Array, target: number[], offset = 0): boolean => {
  if (source.length < offset + target.length) return false;
  for (let i = 0; i < target.length; i++) {
    if (source[offset + i] !== target[i]) return false;
  }
  return true;
};

/**
 * 判断某一段是否等于指定 ASCII 字符串
 */
const matchAscii = (source: Uint8Array, text: string, offset = 0): boolean => {
  if (source.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (source[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
};

/**
 * 读取文件头部字节，避免加载整个文件
 */
const readHeadBytes = async (file: File, maxBytes = 64): Promise<Uint8Array> => {
  const chunk = file.slice(0, maxBytes);
  const buffer = await chunk.arrayBuffer();
  return new Uint8Array(buffer);
};

/**
 * 通过文件魔数识别文件大类（image / video / file）
 * 仅在魔数无法识别时，才回退使用 MIME，避免后缀名欺骗
 */
const detectFileKindByMagicNumber = async (file: File): Promise<DetectedFileKind> => {
  try {
    const head = await readHeadBytes(file, 64);

    // ===== 图片魔数 =====
    if (matchBytes(head, [0xff, 0xd8, 0xff])) return "image"; // JPEG
    if (matchBytes(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image"; // PNG
    if (matchAscii(head, "GIF8")) return "image"; // GIF
    if (matchAscii(head, "BM")) return "image"; // BMP
    if (matchAscii(head, "RIFF") && matchAscii(head, "WEBP", 8)) return "image"; // WEBP
    if (matchAscii(head, "ftyp", 4) && (matchAscii(head, "heic", 8) || matchAscii(head, "heif", 8) || matchAscii(head, "avif", 8))) return "image"; // HEIC/HEIF/AVIF

    // ===== 视频魔数 =====
    if (matchAscii(head, "ftyp", 4)) return "video"; // MP4/MOV 等 ISO BMFF 容器
    if (matchAscii(head, "RIFF") && matchAscii(head, "AVI ", 8)) return "video"; // AVI
    if (matchBytes(head, [0x1a, 0x45, 0xdf, 0xa3])) return "video"; // MKV / WEBM
    if (matchAscii(head, "FLV")) return "video"; // FLV
  } catch {
    // 读取失败时走 MIME 回退
  }

  // 魔数无法识别时，使用浏览器 MIME 作为保底
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  return "file";
};

/**
 * 将识别结果映射为消息体 part.type
 */
const toMessagePartType = (kind: DetectedFileKind): "image" | "video" | "file" => {
  if (kind === "image") return "image";
  if (kind === "video") return "video";
  return "file";
};

/** 移除零宽字符 */
export const stripZero = (s = "") => s.replace(ZERO_WIDTH_REGEX, "");

/** 获取 Selection 对象（兼容性处理） */
export const getSelection = (): Selection | null => {
  try {
    return window.getSelection();
  } catch {
    return null;
  }
};

/** 带取消功能的防抖 */
export function debounceWithCancel<T extends (...args: any[]) => any>(fn: T, wait = 300) {
  let tid: number | undefined;
  const wrapped = (...args: Parameters<T>) => {
    if (tid) clearTimeout(tid);
    tid = window.setTimeout(() => fn(...args), wait);
  };
  wrapped.cancel = () => {
    if (tid) {
      clearTimeout(tid);
      tid = undefined;
    }
  };
  return wrapped as T & { cancel: () => void };
}

// ==================== 草稿管理器（单例） ====================

class DraftManager {
  private static instance: DraftManager;
  private draftMap: Record<string, string> = {};
  // 已加载草稿所属的用户 id（null=未加载）。切号时据此重载，避免把 A 的草稿写进 B 的桶。
  private loadedUserId: string | null = null;

  private constructor() { }

  static getInstance(): DraftManager {
    if (!DraftManager.instance) {
      DraftManager.instance = new DraftManager();
    }
    return DraftManager.instance;
  }

  /**
   * 确保 draftMap 与当前登录用户一致：首次或切号时按 userId 从对应桶重载。
   * 草稿属用户私有内容，必须分用户隔离（否则未发文本跨账号可见）。
   */
  init(): void {
    const uid = storage.get<string>("userId", "") || "guest";
    if (this.loadedUserId === uid) return;
    this.draftMap = storage.getUser<Record<string, string>>(DRAFT_STORAGE_KEY, {}) || {};
    this.loadedUserId = uid;
    // 清理历史遗留的全局键（旧版本未分用户），避免残留串号
    storage.remove(DRAFT_STORAGE_KEY);
  }

  /** 获取草稿 */
  get(chatId: string | number): string | undefined {
    this.init();
    return this.draftMap[String(chatId)] || undefined;
  }

  /** 设置草稿 */
  set(chatId: string | number, html: string): void {
    this.init();
    const id = String(chatId);
    if (!id) return;

    if (draftHtmlHasContent(html)) {
      this.draftMap[id] = html;
    } else {
      // 空内容（<br>/空白/仅零宽字符）不存草稿，避免残留导致「无内容却显示草稿」
      delete this.draftMap[id];
    }
    this.persist();
  }

  /** 清除草稿 */
  clear(chatId: string | number): void {
    this.init();
    delete this.draftMap[String(chatId)];
    this.persist();
  }

  /** 获取所有草稿 */
  getAll(): Record<string, string> {
    this.init();
    return { ...this.draftMap };
  }

  /** 检查是否有草稿（以实际内容为准，空 HTML 不算） */
  has(chatId: string | number): boolean {
    this.init();
    return draftHtmlHasContent(this.draftMap[String(chatId)]);
  }

  /** 持久化到当前用户维度的存储（Storage 负责序列化，无需手工 JSON）。 */
  private persist(): void {
    storage.setUser(DRAFT_STORAGE_KEY, this.draftMap);
  }
}

/** 草稿管理器实例 */
export const draftManager = DraftManager.getInstance();

// ==================== Hook 接口 ====================

export interface UseInputEditorOptions {
  /** 编辑器元素引用 */
  editorRef: Ref<HTMLElement | null>;
  /** 当前会话 ID 获取器 */
  getChatId?: () => string | number | undefined;
  /** 草稿变更回调（用于通知外部更新预览等） */
  onDraftChange?: (chatId: string | number, html: string) => void;
}

export function useInputEditor(options: UseInputEditorOptions) {
  const { editorRef, getChatId, onDraftChange } = options;

  // 存储粘贴的文件（用于映射 <img data-file-index>）
  const fileList = ref<File[]>([]);

  // ==================== 文件队列管理 ====================

  const pendingFiles = ref<PendingFile[]>([]);
  const MAX_FILE_COUNT = 9;
  const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB

  /** 生成唯一 ID */
  const generateFileId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  /** 创建文件预览 URL */
  const createPreview = async (file: File, kind: DetectedFileKind): Promise<string | undefined> => {
    if (kind !== "image") return undefined;
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(file);
    });
  };

  /** 添加文件到队列 */
  const addFiles = async (files: FileList | File[]): Promise<{ added: number; skipped: number; errors: string[] }> => {
    const errors: string[] = [];
    let added = 0;
    let skipped = 0;

    for (const file of Array.from(files)) {
      // 检查数量限制
      if (pendingFiles.value.length >= MAX_FILE_COUNT) {
        errors.push(`最多只能添加 ${MAX_FILE_COUNT} 个文件`);
        skipped++;
        continue;
      }

      // 检查大小限制
      if (file.size > MAX_FILE_SIZE) {
        errors.push(`文件 "${file.name}" 超过 100MB 限制`);
        skipped++;
        continue;
      }

      // 检查重复
      const isDuplicate = pendingFiles.value.some(
        (f) => f.name === file.name && f.size === file.size
      );
      if (isDuplicate) {
        skipped++;
        continue;
      }

      const kind = await detectFileKindByMagicNumber(file);
      const preview = await createPreview(file, kind);
      pendingFiles.value.push({
        id: generateFileId(),
        file,
        name: file.name,
        size: file.size,
        type: file.type,
        kind,
        preview,
      });
      added++;
    }

    return { added, skipped, errors };
  };

  /** 从队列移除文件 */
  const removeFile = (index: number): void => {
    if (index >= 0 && index < pendingFiles.value.length) {
      const file = pendingFiles.value[index];
      // 释放预览 URL
      if (file.preview?.startsWith("blob:")) {
        URL.revokeObjectURL(file.preview);
      }
      pendingFiles.value.splice(index, 1);
    }
  };

  /** 清空文件队列 */
  const clearFiles = (): void => {
    pendingFiles.value.forEach((f) => {
      if (f.preview?.startsWith("blob:")) {
        URL.revokeObjectURL(f.preview);
      }
    });
    pendingFiles.value = [];
  };

  /** 获取待发送的文件部分 */
  const getFileParts = (): IMessagePart[] => {
    return pendingFiles.value.map((item) => {
      const partType = toMessagePartType(item.kind);
      return { type: partType, content: "", file: item.file };
    });
  };

  /** 文件队列是否为空 */
  const hasFiles = computed(() => pendingFiles.value.length > 0);

  // ==================== 光标操作 ====================

  /** 将光标移动到编辑器末尾 */
  const moveCursorToEnd = () => {
    const el = editorRef.value;
    if (!el) return;

    el.focus();
    const sel = getSelection();
    if (!sel) return;

    sel.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.addRange(range);
  };

  /** 获取当前光标所在节点 */
  const getFocusNode = (): Node | null => {
    const sel = getSelection();
    return sel?.focusNode ?? null;
  };

  /** 获取光标在当前节点的偏移 */
  const getFocusOffset = (): number => {
    const sel = getSelection();
    return sel?.focusOffset ?? 0;
  };

  /** 获取当前选区的可视矩形位置 */
  const getSelectionRect = () => {
    const sel = getSelection();
    if (!sel || sel.rangeCount === 0) {
      const el = editorRef.value;
      if (!el) return { x: 0, y: 0 };
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.bottom };
    }

    try {
      const range = sel.getRangeAt(0);
      const rects = range.getClientRects();
      if (!rects?.length) {
        const r = range.getBoundingClientRect();
        return { x: r.left || 0, y: (r.top || 0) + (r.height || 0) };
      }
      const rect = rects[0];
      return { x: rect.x || rect.left || 0, y: (rect.y || rect.top || 0) + (rect.height || 0) };
    } catch {
      return { x: 0, y: 0 };
    }
  };

  // ==================== 内容操作 ====================

  const isRangeInEditor = (range: Range) => {
    const el = editorRef.value;
    if (!el) return false;
    const container = range.commonAncestorContainer;
    return container === el || el.contains(container);
  };

  const placeCaretAfter = (node: Node) => {
    const sel = getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  };

  // 最近一次「编辑器内」的光标位置。点表情面板会让 contenteditable 失焦、
  // 后续 focus() 后实时 selection 可能被复位（多次插表情就错位）。这里持续记录，
  // 插入时优先用它，保证每个表情都插到光标原位。
  let savedRange: Range | null = null;
  const saveSelectionIfInEditor = () => {
    const sel = getSelection();
    if (!sel?.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (isRangeInEditor(range)) savedRange = range.cloneRange();
  };
  onMounted(() => document.addEventListener("selectionchange", saveSelectionIfInEditor));
  onBeforeUnmount(() => document.removeEventListener("selectionchange", saveSelectionIfInEditor));

  const appendInlineText = (text: string) => {
    const el = editorRef.value;
    if (!el) return;
    const node = document.createTextNode(text);
    el.appendChild(node);
    placeCaretAfter(node);
  };

  /** 插入文本到当前光标位置 */
  const insertText = (text: string) => {
    const el = editorRef.value;
    if (!el) return;

    el.focus();

    // 选插入位置：优先失焦前保存的编辑器内 caret（focus() 后实时 selection 可能被复位），
    // 其次用当前实时 selection，都不在编辑器内则追加到末尾。
    let range: Range | null = null;
    if (savedRange && isRangeInEditor(savedRange)) {
      range = savedRange.cloneRange();
    } else {
      const sel = getSelection();
      if (sel?.rangeCount) {
        const live = sel.getRangeAt(0);
        if (isRangeInEditor(live)) range = live;
      }
    }
    if (!range) {
      appendInlineText(text);
      return;
    }

    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    placeCaretAfter(node);
  };

  /** 插入图片到编辑器 */
  const insertImage = (file: File, url: string) => {
    const idx = fileList.value.push(file) - 1;
    const sel = getSelection();
    const img = new Image();
    img.style.height = "90px";
    img.src = url;
    img.setAttribute("data-file-index", String(idx));

    if (sel?.rangeCount) {
      const range = sel.getRangeAt(0);
      range.insertNode(img);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      editorRef.value?.appendChild(img);
    }
  };

  /** 清空编辑器内容（包括文件队列） */
  const clearContent = () => {
    if (editorRef.value) {
      editorRef.value.innerHTML = "";
    }
    fileList.value = [];
    clearFiles();
  };

  /** 设置编辑器内容 */
  const setContent = (html: string) => {
    if (editorRef.value) {
      editorRef.value.innerHTML = html;
    }
  };

  /** 获取编辑器内容 */
  const getContent = (): string => editorRef.value?.innerHTML ?? "";

  /** 是否存在可发送的文本内容 */
  const hasTextContent = (): boolean => {
    const el = editorRef.value;
    if (!el) return false;
    const text = stripZero(el.innerText || el.textContent || "").trim();
    if (text.length > 0) return true;
    return !!el.querySelector("span.active-text, img");
  };

  // ==================== 内容解析 ====================

  /** @所有人 标识常量 */
  const MENTION_ALL_ID = "all";

  /**
   * 解析编辑器内容为消息部分（包含文件队列）
   * 
   * 返回的 IMessagePart 数组中：
   * - type: "text" | "image" | "video" | "file" | "at"
   * - mentionedUserIds: 被 @ 的用户 ID 数组
   * - mentionAll: 是否 @所有人
   */
  const extractParts = (): IMessagePart[] => {
    const out: IMessagePart[] = [];
    const el = editorRef.value;

    // 先添加文件队列中的文件
    out.push(...getFileParts());

    if (!el) return out;

    let textBuf = "";
    const mentionedIds = new Set<string>();
    let hasMentionAll = false;
    const nodes = Array.from(el.childNodes);

    const isWhitespace = (ch?: string) => !!ch && /\s/.test(ch);

    const flushText = () => {
      const txt = stripZero(textBuf).trim();
      if (txt.length > 0) {
        const part: IMessagePart = {
          type: "text",
          content: txt,
          mentionedUserIds: Array.from(mentionedIds),
        };
        // 标记是否 @所有人
        if (hasMentionAll) {
          part.mentionAll = true;
        }
        out.push(part);
      }
      textBuf = "";
      mentionedIds.clear();
      // 注意：hasMentionAll 不重置，保持整条消息的状态
    };

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];

      if (node.nodeType === Node.TEXT_NODE) {
        textBuf += stripZero((node as Text).nodeValue || "");
        continue;
      }

      if (node.nodeType !== Node.ELEMENT_NODE) continue;

      const element = node as HTMLElement;
      const tag = element.tagName;

      // @ 标签
      if (tag === "SPAN" && element.classList.contains("active-text")) {
        if (textBuf.length > 0 && !isWhitespace(textBuf.charAt(textBuf.length - 1))) {
          textBuf += " ";
        }

        const id = element.getAttribute("data-id") || "";
        const name = element.getAttribute("data-name") || element.innerText || "";
        const isMentionAllTag = element.hasAttribute("data-mention-all") || id === MENTION_ALL_ID;

        textBuf += `@${name}`;

        // 记录 @ 信息
        if (isMentionAllTag) {
          hasMentionAll = true;
        } else if (id) {
          mentionedIds.add(id);
        }

        // 检查下一节点是否需要补空格
        const next = nodes[i + 1];
        if (next?.nodeType === Node.TEXT_NODE) {
          const nextStart = stripZero((next as Text).nodeValue || "").charAt(0);
          if (nextStart && !isWhitespace(nextStart)) textBuf += " ";
        }
        continue;
      }

      // 图片
      if (tag === "IMG") {
        flushText();
        const idxAttr = element.getAttribute("data-file-index");
        if (idxAttr != null) {
          const idx = parseInt(idxAttr, 10);
          const file = fileList.value[idx];
          if (file) {
            out.push({ type: "image", content: "", file });
          } else {
            out.push({ type: "image", content: (element as HTMLImageElement).src });
          }
        } else {
          out.push({ type: "image", content: (element as HTMLImageElement).src });
        }
        continue;
      }

      // 换行
      if (tag === "BR") {
        textBuf += "\n";
        continue;
      }

      // 其他元素：提取文本
      textBuf += stripZero(element.innerText || element.textContent || "");
    }

    // 最后的文本
    const final = stripZero(textBuf).trim();
    if (final.length) {
      const part: IMessagePart = {
        type: "text",
        content: final,
        mentionedUserIds: Array.from(mentionedIds),
      };
      if (hasMentionAll) {
        part.mentionAll = true;
      }
      out.push(part);
    }

    return out;
  };

  /**
   * 检查编辑器内容中是否包含 @所有人
   */
  const hasMentionAll = (): boolean => {
    const el = editorRef.value;
    if (!el) return false;

    const atTags = el.querySelectorAll("span.active-text");
    for (const tag of atTags) {
      if (
        tag.hasAttribute("data-mention-all") ||
        tag.getAttribute("data-id") === MENTION_ALL_ID
      ) {
        return true;
      }
    }
    return false;
  };

  /**
   * 获取编辑器中所有被 @ 的用户 ID
   */
  const getMentionedUserIds = (): string[] => {
    const el = editorRef.value;
    if (!el) return [];

    const ids: string[] = [];
    const atTags = el.querySelectorAll("span.active-text");

    for (const tag of atTags) {
      const id = tag.getAttribute("data-id");
      if (id && id !== MENTION_ALL_ID && !ids.includes(id)) {
        ids.push(id);
      }
    }

    return ids;
  };

  // ==================== 草稿管理 ====================

  /** 获取草稿 */
  const getDraft = (chatId: string | number): string | undefined => {
    return draftManager.get(chatId);
  };

  /** 设置草稿 */
  const setDraft = (chatId: string | number, html: string): void => {
    draftManager.set(chatId, html);
    onDraftChange?.(chatId, html);
  };

  /** 清除草稿 */
  const clearDraft = (chatId: string | number): void => {
    draftManager.clear(chatId);
    onDraftChange?.(chatId, "");
  };

  /** 检查是否有草稿 */
  const hasDraft = (chatId: string | number): boolean => {
    return draftManager.has(chatId);
  };

  /** 保存当前编辑器内容为草稿（防抖） */
  const saveDraftDebounced = debounceWithCancel((chatId?: string | number) => {
    const id = chatId ?? getChatId?.();
    if (!id) return;
    setDraft(id, getContent());
  }, 400);

  /** 立即保存草稿 */
  const saveDraftNow = (chatId?: string | number): void => {
    const id = chatId ?? getChatId?.();
    if (!id) return;
    setDraft(id, getContent());
  };

  /** 恢复草稿到编辑器 */
  const restoreDraft = async (chatId: string | number): Promise<void> => {
    const html = getDraft(chatId) ?? "";
    setContent(html);
    await nextTick();
    moveCursorToEnd();
  };

  /** 清理（组件卸载时调用） */
  const cleanup = (chatId?: string | number): void => {
    const id = chatId ?? getChatId?.();
    if (id) {
      saveDraftNow(id);
    }
    saveDraftDebounced.cancel();
  };

  // ==================== 文件处理 ====================

  /** 从文件列表创建消息部分 */
  const createPartsFromFiles = async (files: FileList | File[]): Promise<IMessagePart[]> => {
    const parts: IMessagePart[] = [];
    for (const file of Array.from(files)) {
      const kind = await detectFileKindByMagicNumber(file);
      const partType = toMessagePartType(kind);
      parts.push({ type: partType, content: "", file });
    }
    return parts;
  };

  return {
    fileList,
    // 光标操作
    moveCursorToEnd,
    getFocusNode,
    getFocusOffset,
    getSelectionRect,
    // 内容操作
    insertText,
    insertImage,
    clearContent,
    setContent,
    getContent,
    hasTextContent,
    // 解析
    extractParts,
    hasMentionAll,
    getMentionedUserIds,
    // 草稿管理
    getDraft,
    setDraft,
    clearDraft,
    hasDraft,
    saveDraftDebounced,
    saveDraftNow,
    restoreDraft,
    cleanup,
    // 文件队列管理
    pendingFiles,
    hasFiles,
    addFiles,
    removeFile,
    clearFiles,
    getFileParts,
    createPartsFromFiles,
  };
}

// ==================== 导出草稿管理器供外部使用 ====================

export { DraftManager };
