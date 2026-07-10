import type { App } from "vue";
// @ts-expect-error 第三方库缺少类型声明
import VMdEditor from "@kangc/v-md-editor";
import "@kangc/v-md-editor/lib/style/base-editor.css";
// @ts-expect-error 第三方库缺少类型声明
import githubTheme from "@kangc/v-md-editor/lib/theme/github.js";
import "@kangc/v-md-editor/lib/theme/style/github.css";
import highlightjs from "highlight.js";
// @ts-expect-error 第三方库缺少类型声明
import VMdPreview from "@kangc/v-md-editor/lib/preview";
import "@kangc/v-md-editor/lib/style/preview.css";

export default {
  install: (app: App) => {
    // 注意：github 主题读取的是 `Hljs`（首字母大写）选项键，传错 key 会导致其内部
    // hljs 为 undefined，渲染代码块时报 "undefined is not an object (evaluating '...getLanguage')"。
    VMdEditor.use(githubTheme, {
      Hljs: highlightjs
    });
    VMdPreview.use(githubTheme, {
      Hljs: highlightjs
    });
    app.use(VMdEditor);
    app.use(VMdPreview);
  }
};
