#!/usr/bin/env bun
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

if (process.platform !== "darwin") {
  console.log("ℹ️ Skipping macOS .app bundle build on non-darwin platform.");
  process.exit(0);
}

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const macHostRoot = path.join(repoRoot, "mac-host");
const hudSrc = path.join(macHostRoot, "mac-hud", "main.swift");
const iconRenderer = path.join(macHostRoot, "mac-hud", "render-icon.swift");
const hudBin = path.join(macHostRoot, "bin", "oms-mac-hud");
const distDir = path.join(macHostRoot, "dist");
const appName = "青简.app";
const bundleId = "com.oms.desktop";
const distAppPath = path.join(distDir, appName);

const args = new Set(process.argv.slice(2));
const shouldInstall = args.has("--install");
const shouldLaunch = args.has("--launch") || args.has("--open");
const launchForeground = args.has("--open");

function readAppVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    return typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : "4.8.1";
  } catch {
    return "4.8.1";
  }
}

function buildIcns(targetIcnsPath: string): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-app-icon-"));
  try {
    const basePng = path.join(tmpDir, "AppIcon-1024.png");
    const iconsetDir = path.join(tmpDir, "AppIcon.iconset");
    fs.mkdirSync(iconsetDir, { recursive: true });

    execFileSync("swift", [iconRenderer, basePng], { stdio: "inherit" });

    const sizes: Array<[string, number]> = [
      ["icon_16x16.png", 16],
      ["icon_16x16@2x.png", 32],
      ["icon_32x32.png", 32],
      ["icon_32x32@2x.png", 64],
      ["icon_128x128.png", 128],
      ["icon_128x128@2x.png", 256],
      ["icon_256x256.png", 256],
      ["icon_256x256@2x.png", 512],
      ["icon_512x512.png", 512],
      ["icon_512x512@2x.png", 1024],
    ];
    for (const [name, px] of sizes) {
      const out = path.join(iconsetDir, name);
      if (px === 1024) {
        fs.copyFileSync(basePng, out);
      } else {
        execFileSync("sips", ["-z", String(px), String(px), basePng, "--out", out], { stdio: "ignore" });
      }
    }

    fs.mkdirSync(path.dirname(targetIcnsPath), { recursive: true });
    execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", targetIcnsPath], { stdio: "inherit" });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function compileHudBinary(): void {
  fs.mkdirSync(path.dirname(hudBin), { recursive: true });
  console.log(`🔨 Compiling native Swift shell: ${hudSrc}`);
  execFileSync(
    "swiftc",
    [
      hudSrc,
      "-framework",
      "Cocoa",
      "-framework",
      "PDFKit",
      "-framework",
      "Quartz",
      "-framework",
      "AVFoundation",
      "-framework",
      "WebKit",
      "-o",
      hudBin,
    ],
    { stdio: "inherit" }
  );
  fs.chmodSync(hudBin, 0o755);
}

function buildInfoPlist(version: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh-Hans</string>
  <key>CFBundleDisplayName</key>
  <string>青简</string>
  <key>CFBundleExecutable</key>
  <string>oms-mac-hud</string>
  <key>CFBundleGetInfoString</key>
  <string>青简·咫尺 (OneMoreStep) ${version}</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>${bundleId}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>青简</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
  <key>CFBundleVersion</key>
  <string>${version}</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <false/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
`;
}

function assembleAppBundle(): void {
  const version = readAppVersion();
  const contentsDir = path.join(distAppPath, "Contents");
  const macOSDir = path.join(contentsDir, "MacOS");
  const resourcesDir = path.join(contentsDir, "Resources");
  const zhDir = path.join(resourcesDir, "zh-Hans.lproj");
  const enDir = path.join(resourcesDir, "en.lproj");

  fs.rmSync(distAppPath, { recursive: true, force: true });
  fs.mkdirSync(macOSDir, { recursive: true });
  fs.mkdirSync(zhDir, { recursive: true });
  fs.mkdirSync(enDir, { recursive: true });

  const bundledExec = path.join(macOSDir, "oms-mac-hud");
  fs.copyFileSync(hudBin, bundledExec);
  fs.chmodSync(bundledExec, 0o755);

  fs.writeFileSync(path.join(contentsDir, "Info.plist"), buildInfoPlist(version), "utf8");
  fs.writeFileSync(path.join(contentsDir, "PkgInfo"), "APPL????", "utf8");

  // Keep Dock & Menu Bar name consistent ("青简") while exposing "OneMoreStep" for Spotlight discovery
  fs.writeFileSync(
    path.join(zhDir, "InfoPlist.strings"),
    `"CFBundleDisplayName" = "青简";\n"CFBundleName" = "青简";\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(enDir, "InfoPlist.strings"),
    `"CFBundleDisplayName" = "青简";\n"CFBundleName" = "青简";\n`,
    "utf8"
  );

  console.log("🎨 Generating macOS AppIcon.icns...");
  buildIcns(path.join(resourcesDir, "AppIcon.icns"));

  // Ad-hoc codesign so macOS LaunchServices, Gatekeeper & permissions recognize a stable Bundle ID
  try {
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", "--identifier", bundleId, distAppPath], {
      stdio: "inherit",
    });
  } catch (err: any) {
    console.warn(`⚠️ codesign warning: ${err?.message || err}`);
  }

  console.log(`✅ Built macOS app bundle: ${distAppPath} (v${version})`);
}

function quitRunningHudInstances(): void {
  // Gracefully quit any existing 青简.app or legacy bare oms-mac-hud instances before swapping bundle
  spawnSync("osascript", ["-e", `tell application id "${bundleId}" to quit`], { stdio: "ignore", timeout: 3000 });
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const check = spawnSync("pgrep", ["-x", "oms-mac-hud"], { stdio: "ignore" });
    if (check.status !== 0) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
  }
  spawnSync("pkill", ["-TERM", "-x", "oms-mac-hud"], { stdio: "ignore" });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
}

function resolveInstallTarget(): string {
  const systemApps = "/Applications";
  try {
    fs.accessSync(systemApps, fs.constants.W_OK);
    return path.join(systemApps, appName);
  } catch {
    const userApps = path.join(os.homedir(), "Applications");
    fs.mkdirSync(userApps, { recursive: true });
    return path.join(userApps, appName);
  }
}

function installAppBundle(): string {
  const targetPath = resolveInstallTarget();
  quitRunningHudInstances();

  const stagingPath = `${targetPath}.staging-${process.pid}`;
  fs.rmSync(stagingPath, { recursive: true, force: true });
  execFileSync("ditto", [distAppPath, stagingPath], { stdio: "inherit" });
  fs.rmSync(targetPath, { recursive: true, force: true });
  fs.renameSync(stagingPath, targetPath);

  // Add bilingual Spotlight comment so typing "OneMoreStep" or "OMS" finds 青简.app immediately
  spawnSync(
    "osascript",
    [
      "-e",
      `tell application "Finder" to set comment of (POSIX file "${targetPath}" as alias) to "OneMoreStep OMS 青简 咫尺 工作台"`,
    ],
    { stdio: "ignore", timeout: 4000 }
  );

  // Register bundle in LaunchServices so Spotlight & `open -a 青简` recognize it right away
  const lsregister =
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
  if (fs.existsSync(lsregister)) {
    spawnSync(lsregister, ["-f", targetPath], { stdio: "ignore", timeout: 5000 });
  }

  console.log(`📦 Installed macOS app: ${targetPath}`);
  return targetPath;
}

compileHudBinary();
assembleAppBundle();

let installedPath = distAppPath;
if (shouldInstall) {
  installedPath = installAppBundle();
}

if (shouldLaunch) {
  const openArgs = launchForeground
    ? ["-a", installedPath]
    : ["-g", "-a", installedPath, "--args", "--background"];
  spawnSync("open", openArgs, { stdio: "ignore" });
  console.log(`🚀 Launched: ${installedPath} (${launchForeground ? "foreground" : "background"})`);
}
