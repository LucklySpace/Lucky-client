import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { arch, homedir, platform } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const CHANNELS = new Set(["stable", "beta", "alpha", "canary", "nightly", "internal", "store"]);
const REQUIRED_FRONTEND_URLS = {
  VITE_API_SERVER: ["https:"],
  VITE_API_SERVER_WS: ["wss:"],
  VITE_API_MEET_SERVER_WS: ["wss:"],
  VITE_LIVEKIT_SERVER_URL: ["wss:"]
};
const ARTIFACT_PATTERN = /(?:\.dmg|\.msi|\.exe|\.appimage|\.deb|\.rpm|\.zip|\.tar\.gz|\.sig)$/i;

function parseArgs(rawArgs) {
  const options = { dryRun: false };
  for (let index = 0; index < rawArgs.length; index += 1) {
    const argument = rawArgs[index];
    if (argument === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    const matched = /^--([a-z-]+)(?:=(.*))?$/.exec(argument);
    if (!matched) throw new Error(`不支持的参数：${argument}`);
    const key = matched[1];
    const value = matched[2] ?? rawArgs[++index];
    if (!value || value.startsWith("--")) throw new Error(`参数 --${key} 缺少值`);
    if (key === "version") options.version = value;
    else if (key === "channel") options.channel = value;
    else if (key === "target") options.target = value;
    else if (key === "bundles") options.bundles = value;
    else if (key === "output") options.output = value;
    else throw new Error(`不支持的参数：--${key}`);
  }
  return options;
}

function parseEnvFile(path) {
  if (!existsSync(path)) return {};
  const result = {};
  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const matched = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!matched) continue;
    let value = matched[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    result[matched[1]] = value;
  }
  return result;
}

function effectiveEnv(fileEnv, key) {
  return process.env[key]?.trim() || fileEnv[key]?.trim() || "";
}

function validatePublicUrl(name, rawValue, protocols) {
  if (!rawValue) throw new Error(`生产配置缺少 ${name}`);
  let url;
  try {
    url = new URL(rawValue);
  } catch {
    throw new Error(`${name} 必须是合法绝对 URL`);
  }
  if (!protocols.includes(url.protocol)) {
    throw new Error(`${name} 必须使用 ${protocols.join(" / ")}`);
  }
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host === "0.0.0.0" || host === "::1" || host.startsWith("127.")) {
    throw new Error(`${name} 不能指向本机地址`);
  }
  if (url.username || url.password) throw new Error(`${name} 不得包含 URL 凭据`);
  if (url.search || url.hash) throw new Error(`${name} 不得包含查询参数或片段`);
  return url.toString();
}

function collectFiles(directory, notBefore) {
  const files = [];
  if (!existsSync(directory)) return files;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectFiles(path, notBefore));
    else if (
      entry.isFile() &&
      ARTIFACT_PATTERN.test(entry.name) &&
      statSync(path).mtimeMs >= notBefore
    ) {
      files.push(path);
    }
  }
  return files;
}

function sha256(path) {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("error", rejectHash);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
}

function safeReset(directory, outputRoot) {
  const resolvedDirectory = resolve(directory);
  const resolvedRoot = resolve(outputRoot);
  if (resolvedRoot === resolve(sep) || resolvedRoot === ROOT || resolvedRoot === resolve(homedir())) {
    throw new Error(`拒绝使用过宽的产物根目录：${resolvedRoot}`);
  }
  const child = relative(resolvedRoot, resolvedDirectory);
  if (!child || child.startsWith("..") || isAbsolute(child) || child.split(sep).length < 2) {
    throw new Error(`拒绝清理不安全的产物目录：${resolvedDirectory}`);
  }
  rmSync(resolvedDirectory, { recursive: true, force: true });
  mkdirSync(resolvedDirectory, { recursive: true });
}

function run(command, args, env) {
  const result = spawnSync(command, args, { cwd: ROOT, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`命令执行失败（exit ${result.status ?? 1}）`);
}

try {
  const options = parseArgs(process.argv.slice(2));
  const tauriConfig = JSON.parse(readFileSync(join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));
  const version = (options.version || process.env.APP_VERSION || tauriConfig.version || "").trim();
  if (!VERSION_PATTERN.test(version)) throw new Error("版本号必须是标准 SemVer，例如：1.2.3");

  const productionEnv = parseEnvFile(join(ROOT, ".env.production"));
  const channel = (options.channel || effectiveEnv(productionEnv, "VITE_RELEASE_CHANNEL") || "stable").toLowerCase();
  if (!CHANNELS.has(channel)) throw new Error(`不支持的发布渠道：${channel}`);

  const releaseApiBaseUrl = validatePublicUrl(
    "RELEASE_API_BASE_URL",
    process.env.RELEASE_API_BASE_URL?.trim() || "",
    ["https:"]
  );
  const frontendUrls = {};
  for (const [name, protocols] of Object.entries(REQUIRED_FRONTEND_URLS)) {
    frontendUrls[name] = validatePublicUrl(name, effectiveEnv(productionEnv, name), protocols);
  }
  for (const name of ["VITE_BASE_API", "VITE_API_SERVER_SRS", "VITE_API_SERVER_WEBRTC"]) {
    const value = effectiveEnv(productionEnv, name);
    if (value) validatePublicUrl(name, value, name === "VITE_API_SERVER_WEBRTC" ? ["webrtc:"] : ["https:"]);
  }

  const signingConfigured = Boolean(process.env.TAURI_SIGNING_PRIVATE_KEY?.trim());
  if (!options.dryRun && !signingConfigured) {
    throw new Error("正式包缺少 TAURI_SIGNING_PRIVATE_KEY，无法生成可验签的 updater 资产");
  }

  const targetLabel = options.target || `${platform()}-${arch()}`;
  const outputRoot = resolve(ROOT, options.output || "release/lucky-client");
  const destination = join(outputRoot, version, targetLabel);
  const plan = {
    appCode: "lucky-desktop",
    version,
    channel,
    target: options.target || "native",
    bundles: options.bundles || "all",
    releaseApiBaseUrl,
    frontendUrls,
    signingConfigured,
    output: destination
  };
  process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
  if (options.dryRun) process.exit(0);

  const childEnv = {
    ...process.env,
    APP_VERSION: version,
    VITE_RELEASE_CHANNEL: channel
  };
  const tauriArgs = ["scripts/tauri.mjs", "build"];
  if (options.target) tauriArgs.push("--target", options.target);
  if (options.bundles) tauriArgs.push("--bundles", options.bundles);
  const buildStartedAt = Date.now() - 2000;
  run(process.execPath, tauriArgs, childEnv);

  const bundleRoot = options.target
    ? join(ROOT, "src-tauri/target", options.target, "release/bundle")
    : join(ROOT, "src-tauri/target/release/bundle");
  const artifacts = collectFiles(bundleRoot, buildStartedAt);
  if (!artifacts.length) throw new Error(`未在 ${bundleRoot} 找到安装包或 updater 资产`);

  safeReset(destination, outputRoot);
  const files = [];
  for (const source of artifacts) {
    const relativeSource = relative(bundleRoot, source);
    const flattenedName = relativeSource.split(sep).join("_");
    const target = join(destination, flattenedName);
    copyFileSync(source, target);
    files.push({
      name: basename(target),
      source: relativeSource,
      size: statSync(target).size,
      sha256: await sha256(target)
    });
  }
  const manifest = { ...plan, createdAt: new Date().toISOString(), files };
  writeFileSync(join(destination, "release-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`桌面发布产物已汇总：${destination}\n`);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[package-release] ${message}\n`);
  process.exitCode = 1;
}
