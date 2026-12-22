import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SkillMcpGateway } from "../src/chief/skill-mcp-gateway.js";
import { DurableWorkflowRunner } from "../src/chief/workflow-runner.js";
import type { ProactiveCard } from "../src/chief/proactive-engine.js";

function makeTempHome(): { homeDir: string; cleanup: () => void } {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-v53-"));
  return {
    homeDir,
    cleanup: () => fs.rmSync(homeDir, { recursive: true, force: true }),
  };
}

describe("v5.3 SkillMcpGateway (On-Demand Discovery & Safe Dispatch)", () => {
  test("indexes local Codex skills, MCP tools & CLI adapters, enforces write confirmation, and invokes cleanly", async () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const skillsDir = path.join(homeDir, "fake-skills");
      fs.mkdirSync(path.join(skillsDir, "weread-notes"), { recursive: true });
      fs.writeFileSync(
        path.join(skillsDir, "weread-notes", "SKILL.md"),
        "---\nname: weread-notes\ndescription: 微信读书笔记划线与书架检索助手\n---\n# Body"
      );
      fs.mkdirSync(path.join(skillsDir, "post-to-weibo"), { recursive: true });
      fs.writeFileSync(
        path.join(skillsDir, "post-to-weibo", "SKILL.md"),
        "---\nname: post-to-weibo\ndescription: 发布微博图文动态\n---\n# Body"
      );

      const invokedSkills: string[] = [];
      const mcpCalls: Array<{ url: string; body: any }> = [];

      const gw = new SkillMcpGateway(homeDir, {
        skillsRootDir: skillsDir,
        executeChiefTool: async (toolName, args) => ({
          ok: true,
          spokenSummary: `chief:${toolName} executed (${JSON.stringify(args)})`,
          data: { toolName },
        }),
        invokeSkillOverride: async (skill) => {
          invokedSkills.push(skill.toolId);
          return { ok: true, spokenSummary: `skill ${skill.name} done` };
        },
        httpFetch: async (url, init) => {
          mcpCalls.push({ url, body: JSON.parse(String(init.body || "{}")) });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              jsonrpc: "2.0",
              id: "1",
              result: { content: [{ type: "text", text: "上海今日多云 18°C" }] },
            }),
          };
        },
      });

      gw.saveRegistryFile({
        v: 1,
        mcpTools: [
          {
            toolId: "mcp:weather_query",
            name: "weather_query",
            description: "查询城市实时天气预报",
            endpointUrl: "https://mcp.example.com/rpc",
            mcpToolName: "get_weather",
            riskLevel: "read_only",
            tags: ["天气", "weather", "预报"],
          },
        ],
        cliAdapters: [
          {
            toolId: "cli:echo_safe",
            name: "echo_safe",
            description: "安全回显本地文本",
            command: "/bin/echo",
            argsTemplate: ["hello", "{{target}}"],
            riskLevel: "read_only",
            tags: ["echo", "测试"],
          },
        ],
      });

      // 1. Discover local Codex skill by Chinese keyword
      const wereadHits = gw.search("微信读书 笔记", 3);
      expect(wereadHits.some((t) => t.toolId === "skill:weread-notes")).toBe(true);
      const skillRes = await gw.invoke("skill:weread-notes", { prompt: "查一下我最近读的书" });
      expect(skillRes.ok).toBe(true);
      expect(invokedSkills).toContain("skill:weread-notes");

      // 2. Discover & invoke external MCP server tool
      const weatherHits = gw.search("天气预报", 3);
      expect(weatherHits[0]!.toolId).toBe("mcp:weather_query");
      const mcpRes = await gw.invoke("mcp:weather_query", { city: "上海" });
      expect(mcpRes.ok).toBe(true);
      expect(mcpRes.spokenSummary).toContain("上海今日多云");
      expect(mcpCalls.length).toBe(1);
      expect(mcpCalls[0]!.body.params.name).toBe("get_weather");

      // 3. Safe allowlisted CLI adapter (execFile without shell)
      const cliRes = await gw.invoke("cli:echo_safe", { target: "OMS53" });
      expect(cliRes.ok).toBe(true);
      expect(cliRes.markdown).toContain("hello OMS53");

      // 4. Write-confirm skill blocked unless confirmed=true
      const blocked = await gw.invoke("skill:post-to-weibo", { prompt: "发一条微博" });
      expect(blocked.ok).toBe(false);
      expect(blocked.requiresConfirmation).toBe(true);

      const allowed = await gw.invoke("skill:post-to-weibo", { prompt: "发一条微博" }, { confirmed: true });
      expect(allowed.ok).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("v5.3 DurableWorkflowRunner (Checkpoint Approval + Restart Resilience + Routines)", () => {
  test("pauses at waiting_user checkpoint, survives simulated omsd restart, resumes to completion, and saves reusable routine", async () => {
    const { homeDir, cleanup } = makeTempHome();
    try {
      const deliveredCards: ProactiveCard[] = [];
      let synthInputs: string[] = [];

      const makeHooks = () => ({
        executeChiefTool: async (toolName: string) => ({
          ok: true,
          spokenSummary: `拉取到 3 封重点邮件和 2 场会议 (${toolName})`,
          markdown: "重点邮件：王总确认方案；会议：下午架构评审",
        }),
        llmInvoker: async (prompt: string) => {
          synthInputs.push(prompt);
          return "最终整理结论：优先回复王总方案邮件，并准备好下午架构评审的 2 个拍板问题。";
        },
        deliverCard: async (card: ProactiveCard) => {
          deliveredCards.push(card);
          return true;
        },
      });

      // Phase 1: Start 3-step workflow on Runner instance #1
      const runner1 = new DurableWorkflowRunner(homeDir, makeHooks());
      const created = await runner1.createWorkflow({
        title: "每日工作汇总与行动拍板",
        goal: "先汇总今日重点信息，经我拍板后产出今日行动方案",
        steps: [
          { name: "收集邮件与日程", kind: "chief_tool", toolName: "chief_daily_brief" },
          {
            name: "等待用户拍板",
            kind: "user_approval",
            approvalQuestion: "已收集好前置资料（{{prev.summary}}），是否继续生成最终行动方案？",
          },
          {
            name: "生成最终行动方案",
            kind: "llm_synthesize",
            prompt: "请结合前置步骤产出整理最终方案。",
          },
        ],
      });

      expect(created.status).toBe("waiting_user");
      expect(created.currentStepIndex).toBe(1);
      expect(created.steps[0]!.status).toBe("completed");
      expect(created.steps[1]!.status).toBe("waiting_user");
      expect(created.steps[2]!.status).toBe("pending");
      expect(deliveredCards.some((c) => c.kind === "workflow_checkpoint" && c.cardId.includes("ckpt"))).toBe(true);

      // Simulate full omsd daemon restart: close SQLite and open brand-new DurableWorkflowRunner instance!
      runner1.close();
      const runner2 = new DurableWorkflowRunner(homeDir, makeHooks());
      try {
        const reloaded = runner2.getWorkflow(created.workflowId)!;
        expect(reloaded.status).toBe("waiting_user");
        expect(reloaded.steps[0]!.status).toBe("completed");

        // Approve checkpoint after restart -> seamlessly runs step 3 and completes!
        const finished = await runner2.approveCheckpoint(created.workflowId, "确认继续，重点聚焦邮件和会议");
        expect(finished.status).toBe("completed");
        expect(finished.steps.every((s) => s.status === "completed")).toBe(true);
        expect(finished.steps[2]!.summary).toContain("最终整理结论");
        expect(synthInputs.length).toBe(1);
        expect(deliveredCards.some((c) => c.cardId === `workflow:done:${created.workflowId}`)).toBe(true);

        // Save proven workflow as a reusable Saved Routine and start a fresh run from it
        const routine = runner2.saveAsRoutine(created.workflowId, "每日拍板模板");
        expect(routine.stepCount).toBe(3);
        expect(runner2.listRoutines().length).toBe(1);

        const rerun = await runner2.startFromRoutine(routine.routineId, "明天的重点安排");
        expect(rerun.workflowId).not.toBe(created.workflowId);
        expect(rerun.status).toBe("waiting_user");
        expect(runner2.listRoutines()[0]!.runCount).toBe(1);

        const cancelled = runner2.cancelWorkflow(rerun.workflowId);
        expect(cancelled?.status).toBe("cancelled");
      } finally {
        runner2.close();
      }
    } finally {
      cleanup();
    }
  });
});
