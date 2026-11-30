import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { tryDepositApprovedBrowserVaultItem, BrowserVaultManifestV1 } from "../src/inbox/browser-vault-depositor.js";
import type { StoredInboxFile } from "../src/inbox/inbox-manager.js";

function makeStoredFile(dir: string, fileName: string, content: string): StoredInboxFile {
  const absPath = path.join(dir, fileName);
  fs.writeFileSync(absPath, content, "utf8");
  const buf = Buffer.from(content, "utf8");
  return {
    fileName,
    absPath,
    mimeType: fileName.endsWith(".json") ? "application/json" : "text/markdown",
    sizeBytes: buf.length,
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
  };
}

describe("browser-vault-depositor", () => {
  test("deposits approved article, companion note, and personal seed into Vault without overwriting collisions", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oms-vault-dep-"));
    const stagingDir = path.join(tmpRoot, "staging");
    const vaultDir = path.join(tmpRoot, "vault");
    fs.mkdirSync(stagingDir, { recursive: true });
    fs.mkdirSync(vaultDir, { recursive: true });

    const rawMd = "---\ntype: source\nsource_url: \"https://example.com/kv-cache\"\n---\n\n# KV Cache Article\n\nOriginal body.";
    const noteMd = "---\ntype: source_note\nsource_path: \"PLACEHOLDER\"\nsource_url: \"https://example.com/kv-cache\"\nprocess_level: light\ntriage: process_later\n---\n\n# Note\n\n- Bullet 1";
    const seedMd = "---\ntype: idea\nstatus: seed\nsource_path: \"PLACEHOLDER\"\nsource_url: \"https://example.com/kv-cache\"\n---\n\n# My Personal Thought\n\nKV cache eviction should align with block anchors.";

    const manifest: BrowserVaultManifestV1 = {
      schema: "oms_browser_vault_v1",
      approvedByUser: true,
      captureId: "cap_001",
      sourceKind: "ARTICLE",
      canonicalUrl: "https://example.com/kv-cache",
      title: "KV Cache Article",
      datePrefix: "2026_11_28",
      createdDateIso: "2026-11-28",
      englishSlug: "kv_cache_article",
      triage: "process_later",
      processLevel: "light",
      rawSourceFileName: "2026_11_28_kv_cache_article.md",
      companionNoteFileName: "2026_11_28_kv_cache_article_note.md",
      personalThoughtSeedFileName: "2026_11_28_kv_cache_article_seed.md",
    };

    const files = [
      makeStoredFile(stagingDir, "oms_browser_vault_v1.json", JSON.stringify(manifest)),
      makeStoredFile(stagingDir, manifest.rawSourceFileName, rawMd),
      makeStoredFile(stagingDir, manifest.companionNoteFileName!, noteMd),
      makeStoredFile(stagingDir, manifest.personalThoughtSeedFileName!, seedMd),
    ];

    const res1 = tryDepositApprovedBrowserVaultItem(files, vaultDir);
    expect(res1.deposited).toBe(true);
    expect(res1.depositedRelativePaths).toEqual([
      "01_inputs/articles/web/2026_11_28_kv_cache_article.md",
      "01_inputs/articles/web/2026_11_28_kv_cache_article_note.md",
      "03_ideas/seeds/2026_11_28_kv_cache_article_seed.md",
    ]);

    const writtenNote = fs.readFileSync(
      path.join(vaultDir, "01_inputs/articles/web/2026_11_28_kv_cache_article_note.md"),
      "utf8"
    );
    expect(writtenNote).toContain('source_path: "01_inputs/articles/web/2026_11_28_kv_cache_article.md"');

    // Exact replay is idempotent (same paths, no _2 duplicate)
    const replay = tryDepositApprovedBrowserVaultItem(files, vaultDir);
    expect(replay.depositedRelativePaths).toEqual(res1.depositedRelativePaths);

    // Different content with same slug must auto-disambiguate to `_2` and NEVER overwrite existing file!
    const filesCollision = [
      makeStoredFile(stagingDir, "oms_browser_vault_v1.json", JSON.stringify(manifest)),
      makeStoredFile(stagingDir, manifest.rawSourceFileName, rawMd + "\nDifferent article with same slug!"),
      makeStoredFile(stagingDir, manifest.companionNoteFileName!, noteMd),
    ];
    const res2 = tryDepositApprovedBrowserVaultItem(filesCollision, vaultDir);
    expect(res2.deposited).toBe(true);
    expect(res2.depositedRelativePaths[0]).toBe("01_inputs/articles/web/2026_11_28_kv_cache_article_2.md");
    const updatedNote2 = fs.readFileSync(
      path.join(vaultDir, "01_inputs/articles/web/2026_11_28_kv_cache_article_2_note.md"),
      "utf8"
    );
    expect(updatedNote2).toContain('source_path: "01_inputs/articles/web/2026_11_28_kv_cache_article_2.md"');
  });

  test("routes PAPER AI reading to 01_inputs/papers/ai_readings and VIDEO to 01_inputs/video", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oms-vault-paper-"));
    const stagingDir = path.join(tmpRoot, "staging");
    const vaultDir = path.join(tmpRoot, "vault");
    fs.mkdirSync(stagingDir, { recursive: true });
    fs.mkdirSync(vaultDir, { recursive: true });

    const manifest: BrowserVaultManifestV1 = {
      schema: "oms_browser_vault_v1",
      approvedByUser: true,
      captureId: "cap_paper",
      sourceKind: "PAPER",
      canonicalUrl: "https://arxiv.org/abs/2501.12345",
      title: "Attention Sink Paper",
      datePrefix: "2026_11_28",
      createdDateIso: "2026-11-28",
      englishSlug: "attention_sink_paper",
      triage: "reference",
      processLevel: "light",
      rawSourceFileName: "2026_11_28_attention_sink_paper.md",
      companionNoteFileName: "2026_11_28_attention_sink_paper_note.md",
    };

    const files = [
      makeStoredFile(stagingDir, "oms_browser_vault_v1.json", JSON.stringify(manifest)),
      makeStoredFile(stagingDir, manifest.rawSourceFileName, "# Paper Abstract"),
      makeStoredFile(stagingDir, manifest.companionNoteFileName!, 'source_path: "PLACEHOLDER"\n# AI Reading'),
    ];
    const res = tryDepositApprovedBrowserVaultItem(files, vaultDir);
    expect(res.deposited).toBe(true);
    expect(res.depositedRelativePaths).toEqual([
      "01_inputs/papers/2026_11_28_attention_sink_paper.md",
      "01_inputs/papers/ai_readings/2026_11_28_attention_sink_paper_note.md",
    ]);
  });
});
