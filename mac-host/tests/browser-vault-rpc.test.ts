import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  depositBrowserVaultPayload,
  searchRelatedVaultNotes,
  type BrowserVaultRpcDepositPayload,
} from "../src/inbox/browser-vault-depositor.js";

function makeTempVault(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "oms-vault-rpc-"));
}

function writeVaultFile(vaultRoot: string, relPath: string, content: string): void {
  const abs = path.join(vaultRoot, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

describe("depositBrowserVaultPayload", () => {
  test("deposits ARTICLE, PAPER, and VIDEO into canonical Vault directories and patches source_path in _note.md and 03_ideas/seeds", () => {
    const vaultRoot = makeTempVault();

    const articlePayload: BrowserVaultRpcDepositPayload = {
      approvedByUser: true,
      captureId: "cap-art-1",
      sourceKind: "ARTICLE",
      canonicalUrl: "https://example.com/blog/knowledge-graphs",
      title: "Building Practical Knowledge Graphs",
      datePrefix: "2026_11_29",
      createdDateIso: "2026-11-29",
      englishSlug: "building_practical_knowledge_graphs",
      triage: "process_later",
      processLevel: "light",
      rawSourceMarkdown: "---\ntype: source\nsource_url: \"https://example.com/blog/knowledge-graphs\"\n---\n\n# Building Practical Knowledge Graphs\n\nRaw article body.",
      companionNoteMarkdown: "---\ntype: source_note\nsource_path: \"PLACEHOLDER\"\nsource_url: \"https://example.com/blog/knowledge-graphs\"\n---\n\n# Companion Note\n\n- Key takeaway 1",
      personalThoughtSeedMarkdown: "---\ntype: idea\nstatus: seed\nsource_path: \"PLACEHOLDER\"\n---\n\n# Personal Seed\n\nCould combine this with ontology extraction.",
    };

    const artRes = depositBrowserVaultPayload(articlePayload, vaultRoot);
    expect(artRes.deposited).toBe(true);
    expect(artRes.skippedReason).toBeUndefined();
    expect(artRes.depositedRelativePaths).toEqual([
      "01_inputs/articles/web/2026_11_29_building_practical_knowledge_graphs.md",
      "01_inputs/articles/web/2026_11_29_building_practical_knowledge_graphs_note.md",
      "03_ideas/seeds/2026_11_29_building_practical_knowledge_graphs_seed.md",
    ]);

    const noteContent = fs.readFileSync(
      path.join(vaultRoot, "01_inputs/articles/web/2026_11_29_building_practical_knowledge_graphs_note.md"),
      "utf8"
    );
    expect(noteContent).toContain(
      'source_path: "01_inputs/articles/web/2026_11_29_building_practical_knowledge_graphs.md"'
    );
    expect(noteContent).not.toContain("PLACEHOLDER");

    const seedContent = fs.readFileSync(
      path.join(vaultRoot, "03_ideas/seeds/2026_11_29_building_practical_knowledge_graphs_seed.md"),
      "utf8"
    );
    expect(seedContent).toContain(
      'source_path: "01_inputs/articles/web/2026_11_29_building_practical_knowledge_graphs.md"'
    );
    expect(seedContent).not.toContain("PLACEHOLDER");

    // PAPER goes to 01_inputs/papers/ and companion note goes to 01_inputs/papers/ai_readings/
    const paperRes = depositBrowserVaultPayload(
      {
        approvedByUser: true,
        sourceKind: "PAPER",
        canonicalUrl: "https://arxiv.org/abs/2501.12345",
        title: "Agentic Memory Architectures",
        datePrefix: "2026_11_29",
        englishSlug: "agentic_memory_architectures",
        triage: "process_now",
        rawSourceMarkdown: "# Agentic Memory Architectures\n\nAbstract text.",
        companionNoteMarkdown: "---\ntype: source_note\nsource_path: \"PLACEHOLDER\"\n---\n\n# Paper Reading\n\n- Method summary",
      },
      vaultRoot
    );
    expect(paperRes.deposited).toBe(true);
    expect(paperRes.depositedRelativePaths).toEqual([
      "01_inputs/papers/2026_11_29_agentic_memory_architectures.md",
      "01_inputs/papers/ai_readings/2026_11_29_agentic_memory_architectures_note.md",
    ]);
    const paperNote = fs.readFileSync(
      path.join(vaultRoot, "01_inputs/papers/ai_readings/2026_11_29_agentic_memory_architectures_note.md"),
      "utf8"
    );
    expect(paperNote).toContain('source_path: "01_inputs/papers/2026_11_29_agentic_memory_architectures.md"');

    // VIDEO goes to 01_inputs/video/
    const videoRes = depositBrowserVaultPayload(
      {
        approvedByUser: true,
        sourceKind: "VIDEO",
        canonicalUrl: "https://www.youtube.com/watch?v=abc123",
        title: "Deep Dive into SQLite FTS5",
        datePrefix: "2026_11_29",
        englishSlug: "deep_dive_sqlite_fts5",
        triage: "reference",
        rawSourceMarkdown: "# Deep Dive into SQLite FTS5\n\nTranscript lines.",
        companionNoteMarkdown: "---\ntype: source_note\nsource_path: \"PLACEHOLDER\"\n---\n\n# Video Note\n\n- BM25 ranking",
      },
      vaultRoot
    );
    expect(videoRes.deposited).toBe(true);
    expect(videoRes.depositedRelativePaths).toEqual([
      "01_inputs/video/2026_11_29_deep_dive_sqlite_fts5.md",
      "01_inputs/video/2026_11_29_deep_dive_sqlite_fts5_note.md",
    ]);
    const videoNote = fs.readFileSync(
      path.join(vaultRoot, "01_inputs/video/2026_11_29_deep_dive_sqlite_fts5_note.md"),
      "utf8"
    );
    expect(videoNote).toContain('source_path: "01_inputs/video/2026_11_29_deep_dive_sqlite_fts5.md"');

    // keep_raw skips companion note even when provided
    const keepRawRes = depositBrowserVaultPayload(
      {
        approvedByUser: true,
        sourceKind: "ARTICLE",
        datePrefix: "2026_11_29",
        englishSlug: "raw_only_clip",
        triage: "keep_raw",
        rawSourceMarkdown: "# Raw Only Clip\n\nBody.",
        companionNoteMarkdown: "---\nsource_path: \"PLACEHOLDER\"\n---\nShould be skipped",
      },
      vaultRoot
    );
    expect(keepRawRes.deposited).toBe(true);
    expect(keepRawRes.depositedRelativePaths).toEqual([
      "01_inputs/articles/web/2026_11_29_raw_only_clip.md",
    ]);
  });

  test("is idempotent on exact SHA-256 replay and auto-disambiguates _2 when content differs without overwriting", () => {
    const vaultRoot = makeTempVault();
    const basePayload: BrowserVaultRpcDepositPayload = {
      approvedByUser: true,
      sourceKind: "ARTICLE",
      canonicalUrl: "https://example.com/post",
      title: "Same Slug Post",
      datePrefix: "2026_11_29",
      englishSlug: "same_slug_post",
      triage: "process_later",
      rawSourceMarkdown: "# Version 1\n\nOriginal content.",
      companionNoteMarkdown: "---\nsource_path: \"PLACEHOLDER\"\n---\n\nNote v1",
      personalThoughtSeedMarkdown: "---\nsource_path: \"PLACEHOLDER\"\n---\n\nSeed v1",
    };

    const first = depositBrowserVaultPayload(basePayload, vaultRoot);
    expect(first.deposited).toBe(true);
    expect(first.depositedRelativePaths).toEqual([
      "01_inputs/articles/web/2026_11_29_same_slug_post.md",
      "01_inputs/articles/web/2026_11_29_same_slug_post_note.md",
      "03_ideas/seeds/2026_11_29_same_slug_post_seed.md",
    ]);

    // Exact replay must return the same paths and must NOT create _2
    const replay = depositBrowserVaultPayload(basePayload, vaultRoot);
    expect(replay.deposited).toBe(true);
    expect(replay.depositedRelativePaths).toEqual(first.depositedRelativePaths);
    expect(fs.existsSync(path.join(vaultRoot, "01_inputs/articles/web/2026_11_29_same_slug_post_2.md"))).toBe(false);

    // Different content with same stem must auto-disambiguate to _2 and preserve original file intact
    const second = depositBrowserVaultPayload(
      {
        ...basePayload,
        rawSourceMarkdown: "# Version 2\n\nUpdated different content.",
        companionNoteMarkdown: "---\nsource_path: \"PLACEHOLDER\"\n---\n\nNote v2",
        personalThoughtSeedMarkdown: "---\nsource_path: \"PLACEHOLDER\"\n---\n\nSeed v2",
      },
      vaultRoot
    );
    expect(second.deposited).toBe(true);
    expect(second.depositedRelativePaths).toEqual([
      "01_inputs/articles/web/2026_11_29_same_slug_post_2.md",
      "01_inputs/articles/web/2026_11_29_same_slug_post_2_note.md",
      "03_ideas/seeds/2026_11_29_same_slug_post_2_seed.md",
    ]);

    // Original raw file untouched
    expect(
      fs.readFileSync(path.join(vaultRoot, "01_inputs/articles/web/2026_11_29_same_slug_post.md"), "utf8")
    ).toBe("# Version 1\n\nOriginal content.");

    // _2 note and seed point to _2 raw path
    expect(
      fs.readFileSync(path.join(vaultRoot, "01_inputs/articles/web/2026_11_29_same_slug_post_2_note.md"), "utf8")
    ).toContain('source_path: "01_inputs/articles/web/2026_11_29_same_slug_post_2.md"');
    expect(
      fs.readFileSync(path.join(vaultRoot, "03_ideas/seeds/2026_11_29_same_slug_post_2_seed.md"), "utf8")
    ).toContain('source_path: "01_inputs/articles/web/2026_11_29_same_slug_post_2.md"');
  });

  test("rejects unapproved requests, missing rawSourceMarkdown, and missing vault root", () => {
    const vaultRoot = makeTempVault();

    const unapproved = depositBrowserVaultPayload(
      {
        approvedByUser: false,
        sourceKind: "ARTICLE",
        englishSlug: "should_not_write",
        rawSourceMarkdown: "# Should not write",
      },
      vaultRoot
    );
    expect(unapproved.deposited).toBe(false);
    expect(unapproved.depositedRelativePaths).toEqual([]);
    expect(unapproved.skippedReason).toBeTruthy();

    const missingRaw = depositBrowserVaultPayload(
      {
        approvedByUser: true,
        sourceKind: "ARTICLE",
        englishSlug: "empty_raw",
        rawSourceMarkdown: "   ",
      },
      vaultRoot
    );
    expect(missingRaw.deposited).toBe(false);
    expect(missingRaw.depositedRelativePaths).toEqual([]);
    expect(missingRaw.skippedReason).toBeTruthy();

    // Nothing written to vault
    expect(fs.readdirSync(vaultRoot)).toEqual([]);

    const missingVault = depositBrowserVaultPayload(
      {
        approvedByUser: true,
        sourceKind: "ARTICLE",
        englishSlug: "valid_slug",
        rawSourceMarkdown: "# Content",
      },
      path.join(vaultRoot, "nonexistent_dir")
    );
    expect(missingVault.deposited).toBe(false);
    expect(missingVault.skippedReason).toBe("VAULT_ROOT_NOT_FOUND");
  });
});

describe("searchRelatedVaultNotes", () => {
  test("scans 01_inputs, 02_notes, 03_ideas, ignores system/meta files, and ranks URL, English/Chinese titles & headings highest", () => {
    const vaultRoot = makeTempVault();

    // Ignored files containing exact URL and keywords — MUST NOT appear in results
    writeVaultFile(
      vaultRoot,
      "_system/system_index.md",
      "---\nsource_url: \"https://arxiv.org/abs/2501.99999\"\n---\n# 本体论知识工程 Agentic Ontology\nSystem prompt."
    );
    writeVaultFile(
      vaultRoot,
      ".git/hooks_note.md",
      "# 本体论知识工程 Agentic Ontology\nhttps://arxiv.org/abs/2501.99999"
    );
    writeVaultFile(
      vaultRoot,
      "02_notes/node_modules/pkg/readme.md",
      "# 本体论知识工程 Agentic Ontology\nhttps://arxiv.org/abs/2501.99999"
    );
    writeVaultFile(
      vaultRoot,
      "01_inputs/articles/instruction.md",
      "# Instruction\n本体论知识工程 Agentic Ontology https://arxiv.org/abs/2501.99999"
    );
    writeVaultFile(
      vaultRoot,
      "AGENTS.md",
      "# AGENTS\n本体论知识工程 Agentic Ontology https://arxiv.org/abs/2501.99999"
    );
    writeVaultFile(
      vaultRoot,
      "02_notes/AGENTS.md",
      "# Nested AGENTS\n本体论知识工程 Agentic Ontology"
    );

    // #1 expected: exact URL match in 01_inputs
    writeVaultFile(
      vaultRoot,
      "01_inputs/papers/2026_11_20_agentic_ontology.md",
      "---\ntype: source\nsource_url: \"https://arxiv.org/abs/2501.99999\"\n---\n\n# Agentic Ontology Extraction\n\nThis paper explores hybrid symbolic graphs."
    );

    // #2 expected: strong Chinese + English title & heading match in 02_notes
    writeVaultFile(
      vaultRoot,
      "02_notes/ontology_knowledge_engineering.md",
      "---\ntype: note\ntags: [ontology, 知识工程]\n---\n\n# 本体论与知识工程实践\n\n## Agentic Knowledge Graph 演进\n\n系统梳理本体论建模与知识图谱落地方法。"
    );

    // #3 expected: idea seed matching Chinese concept in heading & body
    writeVaultFile(
      vaultRoot,
      "03_ideas/seeds/2026_11_25_ontology_seed.md",
      "---\ntype: idea\nstatus: seed\n---\n\n# 个人本体论沉淀思路\n\n## 知识工程自动化\n\n把每日阅读自动映射为轻量本体节点。"
    );

    // #4 weaker body-only mention (should be cut off when limit = 3)
    writeVaultFile(
      vaultRoot,
      "02_notes/misc_reading_log.md",
      "# 每周阅读杂记\n\n今天顺便看了一段关于知识工程的简短评论，其余内容都在讨论前端动画性能。"
    );

    // Unrelated note (must not match)
    writeVaultFile(
      vaultRoot,
      "02_notes/sourdough_baking.md",
      "# Sourdough Bread Recipe\n\nFlour, water, salt, fermentation temperature."
    );

    const hits = searchRelatedVaultNotes(
      {
        url: "https://arxiv.org/abs/2501.99999?utm_source=rss",
        title: "本体论与知识工程：Agentic Ontology 架构",
        keywords: ["本体论", "知识工程", "ontology"],
      },
      vaultRoot
    );

    // Default limit is 3
    expect(hits.length).toBe(3);

    // None of the ignored files may appear
    for (const h of hits) {
      expect(h.relativePath).not.toContain("_system/");
      expect(h.relativePath).not.toContain(".git/");
      expect(h.relativePath).not.toContain("node_modules/");
      expect(h.relativePath.toLowerCase()).not.toEndWith("instruction.md");
      expect(h.relativePath.toLowerCase()).not.toEndWith("agents.md");
      expect(h.score).toBeGreaterThan(0);
      expect(h.title.length).toBeGreaterThan(0);
      expect(h.excerpt.length).toBeGreaterThan(0);
    }

    // Exact URL hit must rank #1
    expect(hits[0].relativePath).toBe("01_inputs/papers/2026_11_20_agentic_ontology.md");
    expect(hits[0].kind).toBe("input");

    // Strong title/heading hits in 02_notes and 03_ideas must outrank weak body-only note
    const topPaths = hits.map((h) => h.relativePath);
    expect(topPaths).toContain("02_notes/ontology_knowledge_engineering.md");
    expect(topPaths).toContain("03_ideas/seeds/2026_11_25_ontology_seed.md");
    expect(topPaths).not.toContain("02_notes/sourdough_baking.md");

    const noteHit = hits.find((h) => h.relativePath === "02_notes/ontology_knowledge_engineering.md");
    expect(noteHit?.kind).toBe("note");
    const ideaHit = hits.find((h) => h.relativePath === "03_ideas/seeds/2026_11_25_ontology_seed.md");
    expect(ideaHit?.kind).toBe("idea");

    // Respects explicit limit
    const top1 = searchRelatedVaultNotes(
      {
        url: "https://arxiv.org/abs/2501.99999",
        title: "Agentic Ontology",
        limit: 1,
      },
      vaultRoot
    );
    expect(top1.length).toBe(1);
    expect(top1[0].relativePath).toBe("01_inputs/papers/2026_11_20_agentic_ontology.md");

    // Works with Chinese-only unspaced title query without explicit keywords
    const zhOnly = searchRelatedVaultNotes(
      { title: "个人本体论知识图谱沉淀", limit: 2 },
      vaultRoot
    );
    expect(zhOnly.length).toBeGreaterThan(0);
    expect(zhOnly.some((h) => h.relativePath === "02_notes/ontology_knowledge_engineering.md" || h.relativePath === "03_ideas/seeds/2026_11_25_ontology_seed.md")).toBe(true);
  });

  test("returns empty list when vault root does not exist or nothing matches", () => {
    const vaultRoot = makeTempVault();
    writeVaultFile(
      vaultRoot,
      "02_notes/cooking.md",
      "# Ramen Broth\n\nPork bones, kombu, shiitake mushrooms."
    );

    expect(
      searchRelatedVaultNotes(
        { title: "Quantum Error Correction", keywords: ["surface-code", "qubit"] },
        vaultRoot
      )
    ).toEqual([]);

    expect(
      searchRelatedVaultNotes(
        { title: "Ramen Broth" },
        path.join(vaultRoot, "does_not_exist")
      )
    ).toEqual([]);
  });
});
