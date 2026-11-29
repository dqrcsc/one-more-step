import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface VideoShotInput {
  clipPath?: string;
  clipBase64?: string;
  subtitleLine?: string;
}

export interface VideoAssembleOptions {
  outputDir: string;
  outputFilePath?: string;
  aspectRatio?: "9:16" | "16:9" | string;
  resolution?: "720p" | "1080p" | string;
  transitionStyle?: "crossfade" | "fade_black" | "cut" | string;
  burnSubtitles?: boolean;
  bgmPath?: string;
  bgmBase64?: string;
  returnBase64?: boolean;
  shots: VideoShotInput[];
}

export interface VideoAssembleResult {
  ok: boolean;
  outputPath: string;
  sizeBytes: number;
  width: number;
  height: number;
  durationSec: number;
  outputBase64?: string;
}

interface ProbedClip {
  filePath: string;
  durationSec: number;
  hasAudio: boolean;
  subtitlePngPath?: string;
}

const CANDIDATE_BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

function resolveBin(name: string): string | null {
  for (const dir of CANDIDATE_BIN_DIRS) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  try {
    const out = execFileSync("/usr/bin/which", [name], { encoding: "utf8", timeout: 1500 }).trim();
    return out || null;
  } catch {
    return null;
  }
}

export function findFfmpegBinaries(): { ffmpeg: string | null; ffprobe: string | null } {
  return {
    ffmpeg: resolveBin("ffmpeg"),
    ffprobe: resolveBin("ffprobe"),
  };
}

function probeMediaClip(ffprobeBin: string, filePath: string): { durationSec: number; hasAudio: boolean } {
  const raw = execFileSync(
    ffprobeBin,
    ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", filePath],
    { encoding: "utf8", timeout: 8000 },
  );
  const parsed = JSON.parse(raw) as {
    streams?: Array<{ codec_type?: string }>;
    format?: { duration?: string };
  };
  const dur = Math.max(0.5, Number(parsed.format?.duration) || 3.0);
  const hasAudio = (parsed.streams || []).some((s) => s.codec_type === "audio");
  return { durationSec: dur, hasAudio };
}

/**
 * Renders crisp anti-aliased PingFang SC / system-font cinema subtitle PNG overlays via macOS AppKit/CoreGraphics,
 * avoiding any dependency on optional ffmpeg `libass` or `libfreetype` filters.
 */
function renderSubtitlePngBatchDarwin(
  width: number,
  height: number,
  items: Array<{ text: string; outPath: string }>,
): void {
  if (process.platform !== "darwin" || items.length === 0) return;
  const manifestPath = path.join(
    os.tmpdir(),
    `oms_sub_manifest_${process.pid}_${Date.now()}.json`,
  );
  fs.writeFileSync(manifestPath, JSON.stringify({ width, height, items }), "utf8");

  const swiftScript = `
import AppKit
import Foundation

struct SubItem: Decodable { let text: String; let outPath: String }
struct Manifest: Decodable { let width: Int; let height: Int; let items: [SubItem] }

let args = CommandLine.arguments
guard args.count > 1,
      let data = try? Data(contentsOf: URL(fileURLWithPath: args[1])),
      let manifest = try? JSONDecoder().decode(Manifest.self, from: data) else {
    exit(0)
}

let w = CGFloat(manifest.width)
let h = CGFloat(manifest.height)
let fontSize = max(22.0, round(min(w, h) * 0.042))
let font = NSFont(name: "PingFangSC-Semibold", size: fontSize) ?? NSFont.boldSystemFont(ofSize: fontSize)

let style = NSMutableParagraphStyle()
style.alignment = .center
style.lineBreakMode = .byWordWrapping

let shadow = NSShadow()
shadow.shadowColor = NSColor.black.withAlphaComponent(0.75)
shadow.shadowBlurRadius = 4.0
shadow.shadowOffset = NSSize(width: 0, height: -1.5)

let attrs: [NSAttributedString.Key: Any] = [
    .font: font,
    .foregroundColor: NSColor.white,
    .paragraphStyle: style,
    .shadow: shadow
]

for item in manifest.items {
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: manifest.width,
        pixelsHigh: manifest.height,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else { continue }

    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSColor.clear.setFill()
    NSRect(x: 0, y: 0, width: w, height: h).fill()

    let maxBoxW = w * 0.84
    let attrStr = NSAttributedString(string: item.text, attributes: attrs)
    let bound = attrStr.boundingRect(with: NSSize(width: maxBoxW, height: h * 0.28), options: [.usesLineFragmentOrigin, .usesFontLeading])
    let padX: CGFloat = 22.0
    let padY: CGFloat = 11.0
    let pillW = min(w * 0.90, ceil(bound.width) + padX * 2)
    let pillH = ceil(bound.height) + padY * 2
    let pillX = (w - pillW) / 2.0
    let bottomMargin = h > w ? h * 0.11 : h * 0.08
    let pillY = bottomMargin

    let pillPath = NSBezierPath(roundedRect: NSRect(x: pillX, y: pillY, width: pillW, height: pillH), xRadius: 14, yRadius: 14)
    NSColor(calibratedWhite: 0.05, alpha: 0.58).setFill()
    pillPath.fill()

    let textRect = NSRect(x: pillX + padX, y: pillY + padY - 2.0, width: pillW - padX * 2, height: ceil(bound.height) + 4.0)
    attrStr.draw(in: textRect)
    NSGraphicsContext.restoreGraphicsState()

    if let png = rep.representation(using: .png, properties: [:]) {
        try? png.write(to: URL(fileURLWithPath: item.outPath))
    }
}
`;

  const cachedBin = path.join(os.tmpdir(), "oms-sub-renderer-v1");
  try {
    if (!fs.existsSync(cachedBin)) {
      const srcPath = `${cachedBin}.swift`;
      fs.writeFileSync(srcPath, swiftScript, "utf8");
      execFileSync("/usr/bin/swiftc", ["-O", srcPath, "-o", cachedBin], {
        timeout: 25_000,
        stdio: "ignore",
      });
      try {
        fs.rmSync(srcPath, { force: true });
      } catch {}
    }
    execFileSync(cachedBin, [manifestPath], {
      timeout: 5_000,
      stdio: "ignore",
    });
  } catch {
    // Non-fatal: continue assembly without burned-in PNG if Swift toolchain unavailable
  } finally {
    try {
      fs.rmSync(manifestPath, { force: true });
    } catch {}
  }
}

export async function assembleMultiShotVideo(
  opts: VideoAssembleOptions,
): Promise<VideoAssembleResult> {
  const bins = findFfmpegBinaries();
  if (!bins.ffmpeg || !bins.ffprobe) {
    throw new Error("ffmpeg / ffprobe is not installed on Mac host");
  }
  if (!Array.isArray(opts.shots) || opts.shots.length === 0) {
    throw new Error("assembleMultiShotVideo requires at least 1 shot");
  }

  fs.mkdirSync(opts.outputDir, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(opts.outputDir, ".assemble_work_"));
  const isPortrait = opts.aspectRatio === "9:16";
  const is1080 = opts.resolution === "1080p";
  const width = isPortrait ? (is1080 ? 1080 : 720) : is1080 ? 1920 : 1280;
  const height = isPortrait ? (is1080 ? 1920 : 1280) : is1080 ? 1080 : 720;

  try {
    const probed: ProbedClip[] = [];
    const subRenderJobs: Array<{ text: string; outPath: string; shotIdx: number }> = [];

    for (let i = 0; i < opts.shots.length; i++) {
      const s = opts.shots[i]!;
      let clipPath = s.clipPath ? path.resolve(s.clipPath) : "";
      if (!clipPath && s.clipBase64) {
        clipPath = path.join(workDir, `input_shot_${i}.mp4`);
        fs.writeFileSync(clipPath, Buffer.from(s.clipBase64, "base64"));
      }
      if (!clipPath || !fs.existsSync(clipPath)) {
        throw new Error(`Shot ${i + 1} clip file missing`);
      }
      const meta = probeMediaClip(bins.ffprobe, clipPath);
      const item: ProbedClip = {
        filePath: clipPath,
        durationSec: meta.durationSec,
        hasAudio: meta.hasAudio,
      };
      const subText = (s.subtitleLine || "").trim();
      if (opts.burnSubtitles !== false && subText.length > 0) {
        const pngPath = path.join(workDir, `sub_${i}.png`);
        subRenderJobs.push({ text: subText, outPath: pngPath, shotIdx: i });
      }
      probed.push(item);
    }

    if (subRenderJobs.length > 0) {
      renderSubtitlePngBatchDarwin(
        width,
        height,
        subRenderJobs.map(({ text, outPath }) => ({ text, outPath })),
      );
      for (const job of subRenderJobs) {
        if (fs.existsSync(job.outPath)) {
          probed[job.shotIdx]!.subtitlePngPath = job.outPath;
        }
      }
    }

    let bgmFile = opts.bgmPath ? path.resolve(opts.bgmPath) : "";
    if (!bgmFile && opts.bgmBase64) {
      bgmFile = path.join(workDir, "bgm_input.mp3");
      fs.writeFileSync(bgmFile, Buffer.from(opts.bgmBase64, "base64"));
    }
    const hasBgm = Boolean(bgmFile && fs.existsSync(bgmFile));

    const ffmpegArgs: string[] = ["-y"];
    for (const c of probed) {
      ffmpegArgs.push("-i", c.filePath);
    }
    const subInputIndexByShot = new Map<number, number>();
    let nextInputIdx = probed.length;
    for (let i = 0; i < probed.length; i++) {
      const png = probed[i]!.subtitlePngPath;
      if (png) {
        ffmpegArgs.push("-i", png);
        subInputIndexByShot.set(i, nextInputIdx++);
      }
    }
    let bgmInputIdx = -1;
    if (hasBgm) {
      ffmpegArgs.push("-stream_loop", "-1", "-i", bgmFile);
      bgmInputIdx = nextInputIdx++;
    }

    const filterParts: string[] = [];
    for (let i = 0; i < probed.length; i++) {
      const c = probed[i]!;
      const normLabel = `vnorm${i}`;
      filterParts.push(
        `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=24,format=yuv420p[${normLabel}]`,
      );
      const subIn = subInputIndexByShot.get(i);
      if (subIn !== undefined) {
        filterParts.push(`[${normLabel}][${subIn}:v]overlay=0:0:format=auto,format=yuv420p[v${i}]`);
      } else {
        filterParts.push(`[${normLabel}]null[v${i}]`);
      }

      if (c.hasAudio) {
        filterParts.push(
          `[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`,
        );
      } else {
        filterParts.push(
          `anullsrc=channel_layout=stereo:sample_rate=44100,atrim=0:${c.durationSec.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`,
        );
      }
    }

    const useXfade =
      probed.length >= 2 &&
      opts.transitionStyle !== "cut" &&
      probed.every((c) => c.durationSec >= 1.1);
    const transDur = useXfade ? 0.35 : 0;
    const xfadeName = opts.transitionStyle === "fade_black" ? "fadeblack" : "fade";

    let finalVideoLabel = "v0";
    let baseAudioLabel = "a0";
    let expectedTotalDuration = probed[0]!.durationSec;

    if (probed.length === 1) {
      finalVideoLabel = "v0";
      baseAudioLabel = "a0";
    } else if (useXfade) {
      let cumOffset = probed[0]!.durationSec - transDur;
      for (let i = 1; i < probed.length; i++) {
        const nextV = `vx${i}`;
        const nextA = `ax${i}`;
        filterParts.push(
          `[${finalVideoLabel}][v${i}]xfade=transition=${xfadeName}:duration=${transDur}:offset=${Math.max(0.1, cumOffset).toFixed(3)}[${nextV}]`,
        );
        filterParts.push(
          `[${baseAudioLabel}][a${i}]acrossfade=d=${transDur}:c1=tri:c2=tri[${nextA}]`,
        );
        finalVideoLabel = nextV;
        baseAudioLabel = nextA;
        if (i < probed.length - 1) {
          cumOffset += probed[i]!.durationSec - transDur;
        } else {
          expectedTotalDuration = cumOffset + probed[i]!.durationSec;
        }
      }
    } else {
      const concatInputs = probed.map((_, idx) => `[v${idx}][a${idx}]`).join("");
      filterParts.push(`${concatInputs}concat=n=${probed.length}:v=1:a=1[vcat][acat]`);
      finalVideoLabel = "vcat";
      baseAudioLabel = "acat";
      expectedTotalDuration = probed.reduce((acc, c) => acc + c.durationSec, 0);
    }

    let finalAudioLabel = baseAudioLabel;
    if (hasBgm && bgmInputIdx >= 0) {
      const hasAnySpeechSub = subRenderJobs.length > 0 || probed.some((c) => c.hasAudio);
      const bgmVol = hasAnySpeechSub ? "0.28" : "0.65";
      const fadeStart = Math.max(0.2, expectedTotalDuration - 1.0).toFixed(3);
      filterParts.push(
        `[${bgmInputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${expectedTotalDuration.toFixed(3)},asetpts=PTS-STARTPTS,volume=${bgmVol},afade=t=out:st=${fadeStart}:d=1.0[bgm_trimmed]`,
      );
      filterParts.push(
        `[${baseAudioLabel}][bgm_trimmed]amix=inputs=2:duration=first:dropout_transition=0,loudnorm=I=-14:TP=-1.5:LRA=11[amixed]`,
      );
      finalAudioLabel = "amixed";
    } else {
      filterParts.push(`[${baseAudioLabel}]loudnorm=I=-14:TP=-1.5:LRA=11[anorm]`);
      finalAudioLabel = "anorm";
    }

    const outPath =
      opts.outputFilePath ||
      path.join(opts.outputDir, `oms_studio_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.mp4`);

    ffmpegArgs.push(
      "-filter_complex",
      filterParts.join(";"),
      "-map",
      `[${finalVideoLabel}]`,
      "-map",
      `[${finalAudioLabel}]`,
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-crf",
      "21",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      outPath,
    );

    await execFileAsync(bins.ffmpeg, ffmpegArgs, {
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
    });

    const stat = fs.statSync(outPath);
    const outProbe = probeMediaClip(bins.ffprobe, outPath);
    const res: VideoAssembleResult = {
      ok: true,
      outputPath: outPath,
      sizeBytes: stat.size,
      width,
      height,
      durationSec: outProbe.durationSec,
    };
    if (opts.returnBase64) {
      res.outputBase64 = fs.readFileSync(outPath).toString("base64");
    }
    return res;
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {}
  }
}
