import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SecretaryCore, inferMemoryDimension } from "../src/memory/secretary-core.js";

describe("SecretaryCore V2", () => {
  test("auto-migrates v1 secretary_state.json without losing entries", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oms-memv2-"));
    try {
      const chatDir = path.join(tmp, "chat");
      fs.mkdirSync(chatDir, { recursive: true });
      fs.writeFileSync(
        path.join(chatDir, "secretary_state.json"),
        JSON.stringify({
          profileItems: ["主力用 Codex", "回复先给结论"],
          profileEntries: [
            { id: "mem_1", text: "主力用 Codex", source: "auto", observations: 2, createdAtMs: 1000, lastSeenAtMs: 2000 },
            { id: "mem_2", text: "回复先给结论", source: "manual", observations: 1, createdAtMs: 1000, lastSeenAtMs: 2000 },
          ],
          commitments: [],
          dismissedNudges: {},
          updatedAtIso: "2026-11-29T00:00:00.000Z",
        }),
        "utf8"
      );

      const core = new SecretaryCore(tmp);
      const entries = core.getLivingProfileEntries();
      expect(entries.length).toBe(2);
      expect(entries[0].dimension).toBe("workflow");
      expect(entries[1].dimension).toBe("style");
      expect(entries[1].confidence).toBeGreaterThanOrEqual(0.95);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("applyMemoryDeltas supersedes conflicting memory in-place, deduplicates opId, and respects tombstones", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oms-memv2-"));
    try {
      const core = new SecretaryCore(tmp);
      const added = core.addOrUpdateMemoryEntry({
        text: "主力 Agent 使用 Codex",
        dimension: "workflow",
        source: "auto",
      });

      const res = core.applyMemoryDeltas({
        opId: "op_1",
        deltas: [
          {
            op: "update",
            id: added.id,
            text: "主力 Agent 已切换为 Antigravity，OMS 诊断固定派 Antigravity",
            dimension: "workflow",
            source: "explicit_tool",
            pinned: true,
          },
        ],
      });
      expect(res.deduped).toBe(false);
      expect(res.updated).toBe(1);
      const all = core.getLivingProfileEntries();
      expect(all.length).toBe(1);
      expect(all[0].text).toContain("Antigravity");
      expect(all[0].pinned).toBe(true);
      expect(all[0].supersededFromId).toBe(added.id);

      const replay = core.applyMemoryDeltas({
        opId: "op_1",
        deltas: [{ op: "reinforce", id: all[0].id }],
      });
      expect(replay.deduped).toBe(true);

      core.applyMemoryDeltas({ deltas: [{ op: "forget", id: all[0].id }] });
      expect(core.getLivingProfileEntries().length).toBe(0);

      // Tombstone blocks automatic resurrection
      core.applyMemoryDeltas({
        deltas: [
          {
            op: "add",
            text: "主力 Agent 已切换为 Antigravity，OMS 诊断固定派 Antigravity",
            dimension: "workflow",
            source: "auto",
          },
        ],
      });
      expect(core.getLivingProfileEntries().length).toBe(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("extracts read-only 72h Mac active session focus items without creating Vault files", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oms-memv2-"));
    try {
      const core = new SecretaryCore(tmp);
      const now = Date.now();
      const brief = core.buildTodayBrief({
        vaultRoot: path.join(tmp, "vault"),
        wechatDbPath: "",
        nowMs: now,
        agentSessions: [
          {
            sessionId: "s1",
            backend: "agy",
            origin: "desktop",
            title: "多 Agent 路由与记忆 V2 设计",
            workspacePath: "/Users/test/one_more_step",
            projectDisplayName: "one_more_step",
            status: "idle",
            lastSummary: "",
            updatedAtMs: now - 3600_000,
            canContinue: true,
          },
          {
            sessionId: "s2",
            backend: "codex",
            origin: "desktop",
            title: "过期旧会话",
            workspacePath: "/Users/test/old",
            projectDisplayName: "old",
            status: "completed",
            lastSummary: "",
            updatedAtMs: now - 100 * 3600_000,
            canContinue: true,
          },
        ],
      });
      expect(brief.desktopFocusItems?.length).toBe(1);
      expect(brief.desktopFocusItems?.[0]).toContain("Antigravity · one_more_step");
      expect(fs.existsSync(path.join(tmp, "vault"))).toBe(false);
      expect(inferMemoryDimension("周三晚上一般不排会")).toBe("habits");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
