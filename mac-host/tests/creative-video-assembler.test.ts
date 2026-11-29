import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assembleMultiShotVideo, findFfmpegBinaries } from "../src/creative/video-assembler.js";

describe("CreativeVideoAssembler multi-shot ffmpeg post-production", () => {
  test("normalizes multi-shot clips, burns cinema subtitles, applies xfade transition, mixes BGM, and outputs valid MP4", async () => {
    const bins = findFfmpegBinaries();
    expect(bins.ffmpeg).toBeTruthy();
    expect(bins.ffprobe).toBeTruthy();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-video-assembler-test-"));
    try {
      const clip1 = path.join(tmpDir, "shot1.mp4");
      const clip2 = path.join(tmpDir, "shot2_silent.mp4");
      const bgm = path.join(tmpDir, "bgm.wav");
      const outMp4 = path.join(tmpDir, "final_assembled.mp4");

      // Generate Shot 1 (2.0s 640x360 with sine audio)
      execFileSync(bins.ffmpeg!, [
        "-y",
        "-f", "lavfi", "-i", "color=c=0x1e3a8a:s=640x360:r=24:d=2.0",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=2.0",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
        "-c:a", "aac", "-shortest",
        clip1,
      ], { stdio: "ignore" });

      // Generate Shot 2 (2.0s 360x640 portrait WITHOUT audio stream to verify silent fallback!)
      execFileSync(bins.ffmpeg!, [
        "-y",
        "-f", "lavfi", "-i", "color=c=0x065f46:s=360x640:r=24:d=2.0",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
        clip2,
      ], { stdio: "ignore" });

      // Generate synthetic 5s BGM track
      execFileSync(bins.ffmpeg!, [
        "-y",
        "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=5.0",
        bgm,
      ], { stdio: "ignore" });

      const result = await assembleMultiShotVideo({
        outputDir: tmpDir,
        outputFilePath: outMp4,
        aspectRatio: "9:16",
        resolution: "720p",
        transitionStyle: "crossfade",
        burnSubtitles: true,
        bgmPath: bgm,
        shots: [
          { clipPath: clip1, subtitleLine: "带着手机去海边吹风" },
          { clipPath: clip2, subtitleLine: "家里 Mac 自动把代码改完" },
        ],
      });

      expect(result.ok).toBe(true);
      expect(fs.existsSync(result.outputPath)).toBe(true);
      expect(result.sizeBytes).toBeGreaterThan(4_000);
      expect(result.width).toBe(720);
      expect(result.height).toBe(1280);
      // 2.0s + 2.0s - 0.35s crossfade ~= 3.65s
      expect(result.durationSec).toBeGreaterThan(3.1);
      expect(result.durationSec).toBeLessThan(4.3);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    },
    25_000,
  );
});
