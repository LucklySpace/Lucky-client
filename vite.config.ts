import vue from "@vitejs/plugin-vue";
import fs from "fs";
import path from "path";
import type { ConfigEnv, Plugin, UserConfig } from "vite";
import { defineConfig } from "vite";

/**
 * 跨平台 emoji：把 `@twemoji/svg` 的图集提供给前端。
 * dev 用中间件按需从 node_modules 读取；build 时全量拷到产物 `twemoji/` 目录。离线可用、无 CDN。
 * 前端按码点拼 `twemoji/{codepoints}.svg` 取图（见 src/utils/twemoji.ts）。
 */
function twemojiAssets(): Plugin {
  const svgDir = path.resolve(__dirname, "node_modules/@twemoji/svg");
  const prefix = "/twemoji/";
  return {
    name: "twemoji-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url || "";
        if (url.startsWith(prefix) && url.includes(".svg")) {
          const file = path.join(svgDir, path.basename(url.split("?")[0]));
          if (fs.existsSync(file)) {
            res.setHeader("Content-Type", "image/svg+xml");
            res.setHeader("Cache-Control", "max-age=31536000, immutable");
            fs.createReadStream(file).pipe(res);
            return;
          }
        }
        next();
      });
    },
    generateBundle() {
      let n = 0;
      for (const f of fs.readdirSync(svgDir)) {
        if (!f.endsWith(".svg")) continue;
        this.emitFile({ type: "asset", fileName: `twemoji/${f}`, source: fs.readFileSync(path.join(svgDir, f)) });
        n++;
      }
      this.info?.(`[twemoji-assets] 拷贝 ${n} 个 emoji svg 到 twemoji/`);
    },
  };
}

import vueDevTools from "vite-plugin-vue-devtools";
import AutoImport from "unplugin-auto-import/vite";
import Components from "unplugin-vue-components/vite";
import IconsResolver from "unplugin-icons/resolver";
import { ElementPlusResolver } from "unplugin-vue-components/resolvers";
import { visualizer } from "rollup-plugin-visualizer";

// 引入本地图标
import { createSvgIconsPlugin } from "vite-plugin-svg-icons";

const host = process.env.TAURI_DEV_HOST;

// https://vitejs.dev/config/
export default defineConfig(({ mode: _mode }: ConfigEnv): UserConfig => {
  return {
    assetsInclude: ["**/*.xml"], // https://cn.vitejs.dev/config/#server-host
    plugins: [
      vue(),
      twemojiAssets(),
      vueDevTools(),
      // 自动导入参考： https://github.com/sxzz/element-plus-best-practices/blob/main/vite.config.ts
      AutoImport({
        // 自动导入 Vue 相关函数，如：ref, shallowReactive, toRef 等
        imports: ["vue", "@vueuse/core", "pinia", "vue-router", "vue-i18n"],
        // 自动导入 hooks 目录下的 composable（如 useLogger）。缺此配置会使未显式 import
        // useLogger 的文件运行时抛 ReferenceError: Can't find variable: useLogger
        dirs: ["src/hooks"],
        resolvers: [
          // 自动导入 Element Plus 相关函数，如：ElMessage, ElMessageBox... (带样式)
          ElementPlusResolver({ importStyle: "sass" }),
          // 自动导入图标组件
          IconsResolver({})
        ],
        eslintrc: {
          // 是否自动生成 eslint 规则，建议生成之后设置 false
          enabled: false,
          // 指定自动导入函数 eslint 规则的文件
          filepath: "./.eslintrc-auto-import.json",
          globalsPropValue: true
        },
        // 是否在 vue 模板中自动导入
        vueTemplate: true,
        // 指定自动导入函数TS类型声明文件路径 (false:关闭自动生成)
        dts: false,
        // 自动导入你自己的模块
        include: [/\.[tj]sx?$/, /\.vue$/, /\.vue\?vue/, /\.md$/]
        // dts: "src/types/auto-imports.d.ts",
      }),
      // 打包代码视图分析工具
      visualizer({
        open: false,
        gzipSize: true,
        filename: "stats.html", //分析图生成的文件名
        brotliSize: true
      }),
      Components({
        resolvers: [
          // 自动导入 Element Plus 组件
          ElementPlusResolver(),
          // 自动注册图标组件
          IconsResolver({
            // element-plus图标库，其他图标库 https://icon-sets.iconify.design/
            enabledCollections: ["ep"]
          })
        ],
        globs: ["src/components/**/*.vue", "src/**/components/**/*.vue", "!src/components/Setting/Notification.vue", "!src/components/Bubble/sticker.vue"],
        // 指定自动导入组件TS类型声明文件路径 (false:关闭自动生成)
        dts: false
        // dts: "src/types/components.d.ts",
      }),
      createSvgIconsPlugin({
        // 指定需要缓存的图标文件夹
        iconDirs: [path.resolve(process.cwd(), "src/assets/style/svg")],
        // 指定symbolId格式
        symbolId: "icon-[dir]-[name]"
      })
    ],
    base: "./",
    resolve: {
      //设置别名
      alias: [
        { find: "@", replacement: path.resolve(__dirname, "src") },
        { find: /^@vue-office\/docx$/, replacement: "@vue-office/docx/lib/v3/index.js" },
        { find: /^@vue-office\/excel$/, replacement: "@vue-office/excel/lib/v3/index.js" },
        { find: /^@vue-office\/pdf$/, replacement: "@vue-office/pdf/lib/v3/index.js" },
        { find: "vue-i18n", replacement: "vue-i18n/dist/vue-i18n.cjs.js" }
      ],
      extensions: [".mjs", ".js", ".ts", ".jsx", ".tsx", ".json", ".vue", ".xml"]
    },
    // to make use of `TAURI_DEBUG` and other env variables
    // https://tauri.studio/v1/api/config#buildconfig.beforedevcommand
    envPrefix: ["VITE_", "TAURI_"],
    // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
    //
    // 1. prevent vite from obscuring rust errors
    clearScreen: false,
    worker: {
      format: "es" // ES 模块格式，支持 import
    },
    optimizeDeps: {
      entries: ["release/**/*.{js,ts,jsx,tsx,vue}"],
      include: ["@bufbuild/protobuf", "element-plus"] // 强制引入避免重新加载
    },
    // 2. tauri expects a fixed port, fail if that port is not available
    build: {
      minify: "terser", // 必须开启：使用terserOptions才有效果
      rollupOptions: {
        output: {
          chunkFileNames: "js/[name]-[hash].js",
          entryFileNames: "js/[name]-[hash].js",
          assetFileNames: "static/[ext]/[name]-[hash].[ext]",
          // 只把「几乎每屏都要用」的大依赖固定成独立 vendor chunk：业务代码变更时其 hash 不变，
          // 可持续命中缓存。其余 node_modules 一律返回 undefined，交回 rollup 默认分包——
          // 切勿加 catch-all `return "vendor"`：那会把 ffmpeg-wasm 等按需动态 import 的重依赖
          // 也拖进一个 eager 巨包（实测 6.3MB），反而破坏懒加载。
          // 顺序敏感：vue-virtual-scroller 必须先于 vue 规则判断，否则会被 /vue/ 规则吞掉。
          manualChunks(id: string) {
            if (!id.includes("node_modules")) return;
            if (id.includes("element-plus") || id.includes("@element-plus")) return "vendor-element-plus";
            if (id.includes("vue-virtual-scroller")) return "vendor-virtual-scroller";
            if (/node_modules[\\/](vue|@vue|pinia|vue-router|vue-i18n)[\\/]/.test(id)) return "vendor-vue";
            return undefined;
          }
        }
      },
      terserOptions: {
        compress: {
          keep_infinity: true, // 防止 Infinity 被压缩成 1/0，这可能会导致 Chrome 上的性能问题
          drop_console: true, // 生产环境去除 console
          drop_debugger: true // 生产环境去除 debugger
        },
        format: {
          comments: false // **移除所有注释**
        }
      }
    },
    css: {
      preprocessorOptions: {
        scss: {
          api: "modern-compiler",
          silenceDeprecations: ["legacy-js-api"]
        }
      }
    },
    server: {
      port: 1420,
      strictPort: true,
      host: host || false,
      hmr: host
        ? {
          protocol: "ws",
          host,
          port: 1421
        }
        : undefined,
      watch: {
        // 3. tell vite to ignore watching `src-tauri`
        ignored: ["**/src-tauri/**"]
      }
    }
  };
});
