#!/usr/bin/env bun
/**
 * One-command local APK publisher for Tencent Cloud WAN Relay OTA (`/oms-wan/ota/upload`).
 *
 * Usage:
 *   bun run publish:apk [--build] [--channel hotfix|release] [--notes "..."] [--apk <path>] [--notify]
 *
 * Reads defaults from env (`OMS_OTA_BASE_URL`, `OMS_OTA_PUBLISH_TOKEN`) or `~/.one_more_step/config.json`
 * (`wanRelay.wssUrl` and `wanRelay.otaPublishToken`). Also syncs the APK to `~/.one_more_step/OneMoreStep.apk`
 * and `./OneMoreStep.apk` so local LAN OTA and Tencent Cloud OTA stay bit-for-bit identical.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = path.resolve(import.meta.dir, "..");
const gradleFile = path.join(repoRoot, "android-app/app/build.gradle.kts");
const defaultApkPath = path.join(repoRoot, "android-app/app/build/outputs/apk/release/app-release.apk");
const configPath = path.join(os.homedir(), ".one_more_step", "config.json");

function parseArgs(argv: string[]) {
  const opts = {
    build: false,
    notify: false,
    channel: "hotfix" as "hotfix" | "release",
    notes: "",
    apkPath: defaultApkPath,
    baseUrl: "",
    publishToken: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--build") {
      opts.build = true;
    } else if (arg === "--notify") {
      opts.notify = true;
    } else if (arg === "--channel") {
      const val = String(argv[++i] || "").trim().toLowerCase();
      if (val !== "hotfix" && val !== "release") {
        throw new Error(`Invalid --channel: ${val} (expected hotfix or release)`);
      }
      opts.channel = val;
    } else if (arg === "--notes") {
      opts.notes = String(argv[++i] || "");
    } else if (arg === "--apk") {
      opts.apkPath = path.resolve(String(argv[++i] || ""));
    } else if (arg === "--url") {
      opts.baseUrl = String(argv[++i] || "").trim();
    } else if (arg === "--token") {
      opts.publishToken = String(argv[++i] || "").trim();
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun run publish:apk [--build] [--channel hotfix|release] [--notes <text>] [--apk <path>] [--url <https://...>] [--token <token>] [--notify]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function readGradleVersion(): { versionCode: number; versionName: string } {
  const text = fs.readFileSync(gradleFile, "utf8");
  const codeMatch = /^\s*versionCode\s*=\s*(\d+)/m.exec(text);
  const nameMatch = /^\s*versionName\s*=\s*"([^"]+)"/m.exec(text);
  if (!codeMatch || !nameMatch) {
    throw new Error(`Unable to parse versionCode/versionName from ${gradleFile}`);
  }
  return {
    versionCode: Number(codeMatch[1]),
    versionName: nameMatch[1].trim(),
  };
}

function deriveBaseUrlFromWss(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const normalized = trimmed.replace(/^wss:\/\//i, "https://").replace(/^ws:\/\//i, "http://");
  const parsed = new URL(normalized);
  return `${parsed.protocol}//${parsed.host}`;
}

function loadConfigDefaults(): { baseUrl: string; publishToken: string } {
  if (!fs.existsSync(configPath)) return { baseUrl: "", publishToken: "" };
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
    const wr = raw?.wanRelay || {};
    const baseUrl = wr.wssUrl ? deriveBaseUrlFromWss(String(wr.wssUrl)) : "";
    const publishToken = typeof wr.otaPublishToken === "string" ? wr.otaPublishToken.trim() : "";
    return { baseUrl, publishToken };
  } catch {
    return { baseUrl: "", publishToken: "" };
  }
}

function computeFileSha256(filePath: string): Promise<{ sha256: string; sizeBytes: number }> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    let sizeBytes = 0;
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sizeBytes += buf.length;
      hash.update(buf);
    });
    stream.on("error", reject);
    stream.on("end", () => resolve({ sha256: hash.digest("hex"), sizeBytes }));
  });
}

function verifyApkSignatureIfAvailable(apkPath: string): string | null {
  const sdkRoot = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(os.homedir(), "Library/Android/sdk");
  const buildToolsDir = path.join(sdkRoot, "build-tools");
  let apksignerBin = "apksigner";
  if (fs.existsSync(buildToolsDir)) {
    const versions = fs.readdirSync(buildToolsDir).sort();
    for (let i = versions.length - 1; i >= 0; i--) {
      const candidate = path.join(buildToolsDir, versions[i], "apksigner");
      if (fs.existsSync(candidate)) {
        apksignerBin = candidate;
        break;
      }
    }
  }
  const res = spawnSync(apksignerBin, ["verify", "--print-certs", apkPath], { encoding: "utf8" });
  if (res.error) return null;
  if (res.status !== 0) {
    throw new Error(`apksigner verification failed:\n${res.stderr || res.stdout}`);
  }
  const m = /Signer #1 certificate SHA-256 digest:\s*([0-9a-fA-F]+)/.exec(res.stdout || "");
  return m ? m[1].toLowerCase() : null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.build) {
    console.log("==> Building Release APK (`bun run build:apk`)...");
    const buildRes = spawnSync("bun", ["run", "build:apk"], {
      cwd: repoRoot,
      stdio: "inherit",
    });
    if (buildRes.status !== 0) {
      process.exit(buildRes.status ?? 1);
    }
  }

  if (!fs.existsSync(opts.apkPath)) {
    throw new Error(`APK not found: ${opts.apkPath} (pass --build to compile first)`);
  }

  const { versionCode, versionName } = readGradleVersion();
  const certSha = verifyApkSignatureIfAvailable(opts.apkPath);
  const { sha256, sizeBytes } = await computeFileSha256(opts.apkPath);

  // Keep local staged APKs in sync with cloud OTA
  const stagedHome = path.join(os.homedir(), ".one_more_step", "OneMoreStep.apk");
  const stagedRepo = path.join(repoRoot, "OneMoreStep.apk");
  fs.mkdirSync(path.dirname(stagedHome), { recursive: true });
  fs.copyFileSync(opts.apkPath, stagedHome);
  fs.copyFileSync(opts.apkPath, stagedRepo);

  const cfg = loadConfigDefaults();
  const baseUrl = (opts.baseUrl || process.env.OMS_OTA_BASE_URL || cfg.baseUrl).replace(/\/+$/, "");
  const publishToken = opts.publishToken || process.env.OMS_OTA_PUBLISH_TOKEN || cfg.publishToken;

  if (!baseUrl) {
    throw new Error("Missing cloud OTA base URL. Set OMS_OTA_BASE_URL, --url, or wanRelay.wssUrl in ~/.one_more_step/config.json");
  }
  if (!publishToken || publishToken.length < 16) {
    throw new Error(
      "Missing OMS_OTA_PUBLISH_TOKEN (>= 16 chars). Pass --token, set OMS_OTA_PUBLISH_TOKEN env, or save wanRelay.otaPublishToken in ~/.one_more_step/config.json",
    );
  }

  const apkFilename = `OneMoreStep-v${versionName}-${versionCode}-${sha256.slice(0, 8)}.apk`;
  const notes =
    opts.notes ||
    spawnSync("git", ["log", "-1", "--pretty=%s"], { cwd: repoRoot, encoding: "utf8" }).stdout?.trim() ||
    "";
  const notesB64 = Buffer.from(notes, "utf8").toString("base64");

  console.log(`==> Publishing ${apkFilename}`);
  console.log(`    version : v${versionName} (versionCode=${versionCode}, channel=${opts.channel})`);
  console.log(`    size    : ${sizeBytes} bytes (${(sizeBytes / (1024 * 1024)).toFixed(2)} MiB)`);
  console.log(`    sha256  : ${sha256}`);
  if (certSha) {
    console.log(`    cert    : ${certSha}`);
  }
  console.log(`    target  : ${baseUrl}/oms-wan/ota/upload`);

  // Use curl without proxy env vars for reliable direct upload to Tencent Cloud
  const cleanEnv = { ...process.env };
  delete cleanEnv.http_proxy;
  delete cleanEnv.https_proxy;
  delete cleanEnv.HTTP_PROXY;
  delete cleanEnv.HTTPS_PROXY;
  delete cleanEnv.all_proxy;
  delete cleanEnv.ALL_PROXY;

  const uploadRes = spawnSync(
    "curl",
    [
      "-fsS",
      "--retry",
      "2",
      "--max-time",
      "180",
      "-X",
      "PUT",
      `${baseUrl}/oms-wan/ota/upload`,
      "-H",
      `Authorization: Bearer ${publishToken}`,
      "-H",
      "Content-Type: application/vnd.android.package-archive",
      "-H",
      `X-OMS-Version-Name: ${versionName}`,
      "-H",
      `X-OMS-Version-Code: ${versionCode}`,
      "-H",
      `X-OMS-Sha256: ${sha256}`,
      "-H",
      `X-OMS-Apk-Filename: ${apkFilename}`,
      "-H",
      `X-OMS-Channel: ${opts.channel}`,
      "-H",
      `X-OMS-Release-Notes-B64: ${notesB64}`,
      "--data-binary",
      `@${opts.apkPath}`,
    ],
    { env: cleanEnv, encoding: "utf8" },
  );

  if (uploadRes.status !== 0) {
    throw new Error(`Upload failed (exit ${uploadRes.status}):\n${uploadRes.stderr || uploadRes.stdout}`);
  }

  const uploaded = JSON.parse(uploadRes.stdout || "{}");
  if (!uploaded.ok || uploaded.manifest?.sha256 !== sha256) {
    throw new Error(`Unexpected upload response: ${uploadRes.stdout}`);
  }

  // Verify live manifest
  const verifyRes = spawnSync(
    "curl",
    [
      "-fsS",
      "--max-time",
      "15",
      "-H",
      `Authorization: Bearer ${publishToken}`,
      `${baseUrl}/oms-wan/ota/latest.json`,
    ],
    { env: cleanEnv, encoding: "utf8" },
  );
  if (verifyRes.status !== 0) {
    throw new Error(`Manifest verification failed:\n${verifyRes.stderr || verifyRes.stdout}`);
  }
  const latest = JSON.parse(verifyRes.stdout || "{}");
  if (!latest.available || latest.sha256 !== sha256 || latest.sizeBytes !== sizeBytes) {
    throw new Error(`Manifest mismatch after upload: ${verifyRes.stdout}`);
  }

  console.log(`✅ Cloud OTA published & verified: ${baseUrl}${latest.downloadPath}`);

  if (opts.notify) {
    console.log("==> Triggering phone OTA notification (`bun run oms ota`)...");
    spawnSync("bun", ["run", "oms", "ota"], { cwd: repoRoot, stdio: "inherit" });
  }
}

main().catch((err) => {
  console.error(`❌ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
