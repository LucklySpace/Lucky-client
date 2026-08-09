import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TAURI_CLI = fileURLToPath(
  new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url)
);
const DEV_CONFIG = "src-tauri/tauri.dev.conf.json";
const RELEASE_PATH =
  "/system/api/v1/releases/lucky-desktop/tauri/{{target}}/{{arch}}/{{current_version}}";

const [command, ...commandArgs] = process.argv.slice(2);
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function releaseEndpoint() {
  const configuredBaseUrl = process.env.RELEASE_API_BASE_URL?.trim();
  if (!configuredBaseUrl) {
    throw new Error(
      "正式构建缺少 RELEASE_API_BASE_URL，例如：https://api.example.com"
    );
  }

  let baseUrl;
  try {
    baseUrl = new URL(configuredBaseUrl);
  } catch {
    throw new Error("RELEASE_API_BASE_URL 必须是合法的绝对 URL");
  }
  if (baseUrl.protocol !== "https:") {
    throw new Error("正式构建的 RELEASE_API_BASE_URL 必须使用 HTTPS");
  }
  if (baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
    throw new Error("RELEASE_API_BASE_URL 不得包含凭据、查询参数或片段");
  }

  const normalizedBaseUrl = baseUrl.toString().replace(/\/+$/, "");
  return `${normalizedBaseUrl}${RELEASE_PATH}`;
}

function runTauri(args) {
  const result = spawnSync(process.execPath, [TAURI_CLI, ...args], {
    cwd: process.cwd(),
    env: process.env,
    stdio: "inherit"
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

try {
  if (command === "build") {
    const endpoint = releaseEndpoint();
    const version = process.env.APP_VERSION?.trim();
    if (version && !VERSION_PATTERN.test(version)) {
      throw new Error("APP_VERSION 必须是标准 SemVer，例如：1.2.3");
    }
    const releaseConfig = JSON.stringify({
      ...(version ? { version } : {}),
      build: { beforeBuildCommand: "pnpm build:release" },
      plugins: { updater: { endpoints: [endpoint] } }
    });

    if (commandArgs.includes("--print-release-config")) {
      process.stdout.write(`${releaseConfig}\n`);
    } else {
      runTauri([command, ...commandArgs, "--config", releaseConfig]);
    }
  } else if (command === "dev") {
    runTauri([command, "--config", DEV_CONFIG, ...commandArgs]);
  } else {
    runTauri(process.argv.slice(2));
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[tauri] ${message}\n`);
  process.exitCode = 1;
}
