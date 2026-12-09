import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GoogleDriveRadarService } from "../src/radar/drive-radar.js";

function makeTempWorkspace(): { homeDir: string; driveRoot: string; cleanup: () => void } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "oms-drive-radar-"));
  const homeDir = path.join(base, "home");
  const driveRoot = path.join(base, "drive", "小君协作");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(path.join(driveRoot, "论文雷达", "03_每日简报"), { recursive: true });
  fs.mkdirSync(path.join(driveRoot, "RSI 递归自我改进｜入门与经典论文"), { recursive: true });
  return {
    homeDir,
    driveRoot,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

describe("GoogleDriveRadarService", () => {
  test("prioritizes files modified in the last 24h and falls back to reading_order evergreen index items without repeats", async () => {
    const { homeDir, driveRoot, cleanup } = makeTempWorkspace();
    try {
      const nowMs = Date.parse("2026-12-09T09:00:00+08:00");
      const oldDate = new Date(nowMs - 72 * 3600 * 1000);
      const freshDate = new Date(nowMs - 2 * 3600 * 1000);

      const briefPath = path.join(driveRoot, "论文雷达", "03_每日简报", "arXiv-简报-2026-12-09.md");
      fs.writeFileSync(
        briefPath,
        "# arXiv 每日论文雷达｜2026-12-09\n\n### 1. EgoProof：结论答对了，画面证据也对吗？\n评估多模态模型是否真正看懂画面证据。\n",
        "utf8"
      );
      fs.utimesSync(briefPath, freshDate, freshDate);

      const idxPath = path.join(driveRoot, "RSI 递归自我改进｜入门与经典论文", "02_RSI论文索引.json");
      fs.writeFileSync(
        idxPath,
        JSON.stringify({
          title: "RSI 文献索引",
          reading_order: ["09", "01"],
          papers: [
            {
              id: "01",
              title: "Recursive Self-Improvement Survey",
              section_title_zh: "RSI 综述",
              authors: "Chen et al.",
              reading_level: "入门",
              theme: "综述",
              arxiv_id: "2607.07663",
              official_url: "https://arxiv.org/abs/2607.07663v1",
            },
            {
              id: "09",
              title: "Darwin Gödel Machine",
              section_title_zh: "达尔文哥德尔机",
              authors: "Zhang et al.",
              reading_level: "进阶",
              theme: "自进化",
              arxiv_id: "2505.22954",
              official_url: "https://arxiv.org/abs/2505.22954",
            },
          ],
        }),
        "utf8"
      );
      fs.utimesSync(idxPath, oldDate, oldDate);

      const deepReadPath = path.join(driveRoot, "RSI 递归自我改进｜入门与经典论文", "01_RSI_23篇逐篇深读.md");
      fs.writeFileSync(
        deepReadPath,
        "# 逐篇深读\n\n## 09. 达尔文哥德尔机\n通过开放式演化代码修改自身架构，在 SWE-bench 上实现持续自提升。\n\n## 01. RSI 综述\n系统梳理从有界自我修正到自主研究闭环。\n",
        "utf8"
      );
      fs.utimesSync(deepReadPath, oldDate, oldDate);

      const pdfPath = path.join(driveRoot, "RSI 递归自我改进｜入门与经典论文", "00_RSI零基础导读.pdf");
      fs.writeFileSync(pdfPath, Buffer.from("%PDF-1.4 fake binary content"));
      fs.utimesSync(pdfPath, oldDate, oldDate);

      const svc = new GoogleDriveRadarService({
        homeDir,
        watchPaths: [driveRoot],
        llmInvoker: async () => null,
      });

      // Day 1: fresh file within 24h wins
      const day1 = await svc.buildDailyPush({ nowMs });
      expect(day1.ok).toBe(true);
      expect(day1.mode).toBe("new_updates");
      expect(day1.items.length).toBe(1);
      expect(day1.markdown).toContain("EgoProof");

      // Day 2: 48h later, no new files -> picks reading_order[0] = paper "09" with sibling deep-read excerpt
      const day2Ms = nowMs + 48 * 3600 * 1000;
      const day2 = await svc.buildDailyPush({ nowMs: day2Ms });
      expect(day2.ok).toBe(true);
      expect(day2.mode).toBe("evergreen_pick");
      expect(day2.markdown).toContain("达尔文哥德尔机");
      expect(day2.markdown).toContain("SWE-bench");

      // Day 3: next day -> picks reading_order[1] = paper "01" (no repeat)
      const day3Ms = day2Ms + 24 * 3600 * 1000;
      const day3 = await svc.buildDailyPush({ nowMs: day3Ms });
      expect(day3.ok).toBe(true);
      expect(day3.mode).toBe("evergreen_pick");
      expect(day3.markdown).toContain("RSI 综述");

      // Search matches both JSON index and Markdown docs
      const hits = svc.search("达尔文");
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]!.title).toContain("达尔文哥德尔机");

      // Snapshot summary is compact and informative
      const snap = svc.getSnapshotSummary();
      expect(snap.ok).toBe(true);
      expect(snap.totalIndexPapers).toBe(2);
      expect(snap.totalDocs).toBeGreaterThanOrEqual(2);
    } finally {
      cleanup();
    }
  });

  test("skips reading binary PDF contents and respects dryRun without mutating pushed history", async () => {
    const { homeDir, driveRoot, cleanup } = makeTempWorkspace();
    try {
      const nowMs = Date.parse("2026-12-09T09:00:00+08:00");
      const oldDate = new Date(nowMs - 48 * 3600 * 1000);
      const guideMd = path.join(driveRoot, "RSI 递归自我改进｜入门与经典论文", "00_RSI零基础导读.md");
      fs.writeFileSync(guideMd, "# RSI 零基础导读\n这是零基础导读正文，介绍递归自我改进的核心闭环。\n", "utf8");
      fs.utimesSync(guideMd, oldDate, oldDate);

      const standalonePdf = path.join(driveRoot, "论文雷达", "02_精选原文", "AlphaEvolve.pdf");
      fs.mkdirSync(path.dirname(standalonePdf), { recursive: true });
      fs.writeFileSync(standalonePdf, Buffer.alloc(1024, 0x25));
      fs.utimesSync(standalonePdf, oldDate, oldDate);

      const svc = new GoogleDriveRadarService({
        homeDir,
        watchPaths: [driveRoot],
        llmInvoker: async () => null,
      });

      const dry1 = await svc.buildDailyPush({ nowMs, dryRun: true });
      const dry2 = await svc.buildDailyPush({ nowMs, dryRun: true });
      expect(dry1.ok).toBe(true);
      expect(dry1.items[0]!.key).toBe(dry2.items[0]!.key);
      expect(dry1.markdown).not.toContain("%PDF");
    } finally {
      cleanup();
    }
  });
});
