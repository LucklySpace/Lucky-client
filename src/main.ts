import "element-plus/dist/index.css";
import "element-plus/theme-chalk/dark/css-vars.css";
import "@/assets/style/scss/theme.scss";
import "@/assets/style/scss/index.scss";
import "@/assets/style/scss/setting.scss";

// 创建 vue web 容器
import { createApp } from "vue";
import App from "./App.vue";

// 全局错误处理
import errorHandler from "./utils/ErrorHandler";
import type { ErrorCaptureConfig } from "./utils/ErrorTypes";

// 注册 i18n
import { useI18n } from "@/i18n";

// 注册插件
import plugins from "./plugins/index";

// 注册自定义指令
import directive from "@/directive";

// 注册自定义组件
import components from "@/components/index";

// 注册 自定义store
import { logger } from "@/hooks/useLogger";
import { getTauriStore } from "@/store/plugins/TauriStorage";
import { boot } from "@/utils/logMessage";

// 主题选择
import { useThemeColor } from "@/hooks/useThemeColor";
import { initPluginService } from "@/hooks/usePluginService";

/**
 * 应用启动入口
 * 负责初始化 Vue 应用及其依赖项
 */
async function bootstrap(): Promise<void> {
  try {
    const app = createApp(App);

    // 配置全局捕获规则
    const captureConfig: ErrorCaptureConfig = {
      enableVueError: true,
      enablePromiseError: true,
      enableScriptError: true,
    };

    // 初始化全局错误捕获(最先执行)
    errorHandler.initGlobalCapture(app, captureConfig);

    // 应用启动时预先初始化 Store 实例
    try {
      await getTauriStore();
    } catch (error) {
      logger.error("store", boot.fail("Tauri Store 初始化"), error);
    }

    // 使用插件和组件
    app.use(plugins);
    app.use(directive);
    app.use(components);

    // 在挂载前初始化语言环境, 异步创建并注册 i18n
    try {
      const { i18n, initI18n } = useI18n();
      await initI18n();
      app.use(i18n);
    } catch (error) {
      logger.error("i18n", boot.fail("国际化初始化"), error);
      throw error;
    }

    // 初始化主题
    try {
      useThemeColor();
    } catch (error) {
      logger.warn("theme", boot.fail("主题初始化"), error);
    }

    // 预初始化插件服务（失败不阻塞主流程，设置页会再次尝试）
    void initPluginService().catch(error => {
      logger.warn("plugin", boot.fail("插件服务预初始化"), error);
    });

    // 最后挂载应用
    app.mount("#app");

    logger.prettySuccess("app", boot.done("应用启动"));
  } catch (error) {
    logger.prettyError("app", boot.fail("应用启动"), error);
    // 可以在这里显示错误提示界面
    document.body.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: center; height: 100vh; font-family: Arial, sans-serif;">
        <div style="text-align: center;">
          <h1 style="color: #f56c6c;">应用启动失败</h1>
          <p style="color: #909399;">请刷新页面重试或联系技术支持</p>
          <p style="color: #909399; font-size: 12px;">${error instanceof Error ? error.message : '未知错误'}</p>
        </div>
      </div>
    `;
  }
}

// 启动应用
bootstrap();
