// ESLint 扁平配置（ESLint 9 / Vue3 + TypeScript）
// 迁移自旧的 .eslintrc.cjs；格式类规则交由 Prettier（eslint-config-prettier 关闭冲突项）。
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import pluginVue from "eslint-plugin-vue";
import configPrettier from "eslint-config-prettier";
import globals from "globals";

export default tseslint.config(
  {
    // 生成物 / 三方 / 声明文件 / 资源，不参与 lint
    ignores: [
      "dist/**",
      "node_modules/**",
      "src-tauri/**",
      "public/**",
      "picture/**",
      "src/proto/**",
      "src/assets/**", // 矢量图标字体等三方/压缩资源
      ".claude/**", // 子代理工作树中的仓库副本
      ".agents/**",
      "**/*.min.js",
      "**/*.d.ts",
      "**/.eslintrc-auto-import.json",
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs["flat/recommended"],

  // .vue 的 <script> 交给 TS 解析器
  {
    files: ["**/*.vue"],
    languageOptions: {
      parserOptions: { parser: tseslint.parser },
    },
  },

  // 通用语言环境与规则
  {
    files: ["**/*.{ts,tsx,vue,js,cjs,mjs}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.browser,
        ...globals.node,
        __TAURI__: "readonly",
        __TAURI_IPC__: "readonly",
      },
    },
    rules: {
      // TypeScript
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": [
        "error",
        // 未使用的 catch 绑定不视为死代码（常用于调试/占位），不报错；参数/变量仍需 _ 前缀显式忽略
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
      ],
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/explicit-module-boundary-types": "off",
      "@typescript-eslint/no-non-null-assertion": "warn",
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", disallowTypeAnnotations: false },
      ],
      // TS 自身负责未定义检查；关闭 no-undef 以兼容 unplugin-auto-import 的全局 API
      "no-undef": "off",

      // Vue
      "vue/multi-word-component-names": "off",
      "vue/no-v-html": "warn",
      "vue/require-default-prop": "off",
      "vue/require-explicit-emits": "error",
      "vue/component-name-in-template-casing": ["error", "PascalCase", { registeredComponentsOnly: true }],
      "vue/component-definition-name-casing": ["error", "PascalCase"],
      "vue/prop-name-casing": ["error", "camelCase"],
      "vue/attribute-hyphenation": ["error", "never"],
      "vue/v-on-event-hyphenation": ["error", "never"],

      // 通用（格式类交给 Prettier）
      "no-console": ["warn", { allow: ["warn", "error"] }],
      "no-debugger": "warn",
      "prefer-const": "error",
      "no-var": "error",
      // null 处保留 == / != 的"空或未定义"惯用法，避免 --fix 误改成 === null 引入 bug
      eqeqeq: ["error", "always", { null: "ignore" }],
    },
  },

  // 日志基础设施本身即 console 落地，豁免 no-console，保持告警信号纯净
  {
    files: ["src/hooks/useLogger.ts", "src/utils/Log.ts"],
    rules: { "no-console": "off" },
  },

  // 关闭与 Prettier 冲突的格式化规则（须置于最后）
  configPrettier
);
