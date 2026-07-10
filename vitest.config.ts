import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// 纯逻辑单测配置：node 环境即可，不加载 vue/tauri 插件。
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.{test,spec}.ts"],
  },
});
