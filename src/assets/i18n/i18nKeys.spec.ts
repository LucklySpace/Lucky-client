import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import enUS from "./en-US.json";
import zhCN from "./zh-CN.json";

/**
 * i18n 词条校验。
 *
 * vue-i18n 找不到 key 时会**静默把 key 原样渲染出来**（只在 console 留一条 warn），
 * 界面上就出现 `chat.typing` 这种东西 —— 曾因组件里写成 `t("chat.typing")`
 * 而真实路径是 `pages.chat.typing`，在标题栏直接显示了原始 key。只能靠测试拦。
 *
 * 注意：i18n 文件的根是 `messages`（见 i18n/index.ts 的 setLocaleMessage(lang, file.messages)），
 * 所以代码里的 key 不带 `messages.` 前缀。
 */

type Json = Record<string, unknown>;

/** 递归摊平成 "a.b.c" 形式的 key 集合。 */
function flatten(obj: unknown, prefix = "", out = new Set<string>()): Set<string> {
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj as Json)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, path, out);
      else out.add(path);
    }
  }
  return out;
}

const zhKeys = flatten((zhCN as Json).messages);
const enKeys = flatten((enUS as Json).messages);

const SRC = join(__dirname, "../..");

/** 去掉 // 行注释、/* 块注释 *\/ 与 <!-- --> 模板注释，避免把注释里的旧 key 当成使用中。 */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1"); // 避开 http:// 这类
}

function walk(dir: string, files: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "node_modules" || name === "assets") continue;
      walk(full, files);
    } else if (/\.(ts|vue)$/.test(name) && !/\.spec\.ts$/.test(name)) {
      files.push(full);
    }
  }
  return files;
}

describe("i18n 词条", () => {
  it("zh-CN 与 en-US 的 key 集合一致（无漏译）", () => {
    const missingInEn = [...zhKeys].filter((k) => !enKeys.has(k)).sort();
    const missingInZh = [...enKeys].filter((k) => !zhKeys.has(k)).sort();

    expect(missingInEn, `en-US 缺失: ${missingInEn.join(", ")}`).toEqual([]);
    expect(missingInZh, `zh-CN 缺失: ${missingInZh.join(", ")}`).toEqual([]);
  });

  it("代码中 t()/$t() 用到的 key 必须都已定义", () => {
    // 只校验字面量 key；动态拼接的 key（t(变量)）无法静态分析，跳过
    const pattern = /\$?\bt\(\s*["'`]([a-zA-Z][\w.]*\.[\w.]+)["'`]/g;
    const missing = new Map<string, Set<string>>();

    for (const file of walk(SRC)) {
      // 注释里常留着旧 key（如 `// return t("time.justNow")`），扫进来就是误报
      const text = stripComments(readFileSync(file, "utf8"));
      for (const m of text.matchAll(pattern)) {
        const key = m[1];
        if (!zhKeys.has(key)) {
          const rel = relative(SRC, file);
          if (!missing.has(key)) missing.set(key, new Set());
          missing.get(key)!.add(rel);
        }
      }
    }

    const report = [...missing.entries()]
      .map(([k, files]) => `  ${k}  ←  ${[...files].join(", ")}`)
      .join("\n");
    expect(
      [...missing.keys()],
      `这些 key 在代码中使用但词典未定义（界面会显示原始 key）:\n${report}`
    ).toEqual([]);
  });
});
