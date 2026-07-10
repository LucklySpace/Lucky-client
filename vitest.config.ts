import { fileURLToPath } from "node:url";
import AutoImport from "unplugin-auto-import/vite";
import { defineConfig } from "vitest/config";

// 单测配置：默认 node 环境，不加载 vue/tauri 插件。
// - 需要 DOM 的用例（如 directive/contextmenu）在文件首行用 `// @vitest-environment jsdom` 声明。
// - 必须挂 AutoImport：src/store 里的 defineStore / useLogger 依赖自动导入，
//   否则 store 模块在测试里直接抛 ReferenceError，这正是此前「零 store 测试」的原因。
export default defineConfig({
  plugins: [
    AutoImport({
      imports: ["vue", "@vueuse/core", "pinia", "vue-router", "vue-i18n"],
      dirs: ["src/hooks"],
      dts: false,
      include: [/\.[tj]sx?$/],
    }),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.{test,spec}.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "html"],
      reportsDirectory: "coverage",
      // 只统计纯逻辑层：.vue 组件与入口不在单测范围内，计入会淹没真实基线。
      include: [
        "src/utils/**/*.ts",
        "src/models/**/*.ts",
        "src/hooks/**/*.ts",
        "src/store/**/*.ts",
        "src/directive/**/*.ts",
        "src/database/sync/**/*.ts",
      ],
      exclude: ["**/*.spec.ts", "**/*.d.ts"],
      // 暂不设硬阈值：先让覆盖率可见，拿到基线后再逐步收紧。
    },
  },
});
