# Lucky Desktop 正式打包

桌面正式包必须使用生产前端配置、HTTPS Release API 和与 updater 公钥配对的签名私钥。脚本不会把 `localhost`、HTTP 或明文 WS 地址打进正式包。

## 准备配置

```shell
cp .env.production.example .env.production
```

填写真实的 API、WebSocket、LiveKit 和媒体服务地址。签名私钥只通过环境变量或 CI Secret 注入，不得写入仓库：

```shell
export RELEASE_API_BASE_URL=https://api.example.com
export TAURI_SIGNING_PRIVATE_KEY="$(security find-generic-password -w -s lucky-tauri-updater)"
# 私钥有密码时同时设置：
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=******
```

`TAURI_SIGNING_PRIVATE_KEY` 必须与 `src-tauri/tauri.conf.json` 中的 `plugins.updater.pubkey` 配对。macOS/Windows 安装包的系统代码签名证书仍按 Tauri 平台规范在构建机或 CI 中配置。

## 执行打包

```shell
pnpm install --frozen-lockfile
pnpm package:release --version 1.2.3 --channel stable
```

常用选项：

- `--target <rust-target>`：指定 Rust/Tauri target；不传时构建当前平台。
- `--bundles dmg,app`：限制 Tauri bundle 类型。
- `--output <dir>`：修改产物根目录。
- `--dry-run`：只校验配置并打印计划，不读取或输出私钥。

桌面安装包、updater 压缩包及 `.sig` 会汇总到 `release/lucky-client/<version>/<target>/`，同时生成包含文件大小和 SHA-256 的 `release-manifest.json`。Windows、macOS、Linux 应分别在对应系统构建机执行，避免依赖不可靠的跨平台签名。
