import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AgentRoutingPolicyStore,
  createDefaultAgentRoutingPolicy,
  normalizeRoutingBackend,
  normalizeTaskCategory,
} from "../src/agent/routing-policy-store.js";
import { AgentSessionHub, parseScutilProxyOutput } from "../src/agent/agent-session-hub.js";

describe("AgentRoutingPolicyStore", () => {
  test("bootstraps default policy with agy default and strict one_more_step binding", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oms-routing-"));
    try {
      const store = new AgentRoutingPolicyStore(tmp);
      const policy = store.getPolicy();
      expect(policy.version).toBe(1);
      expect(policy.defaultBackend).toBe("agy");
      expect(policy.quotaFallbackMode).toBe("ask_before_fallback");
      expect(policy.categoryRules.oms_self_heal.primary).toBe("agy");
      expect(policy.categoryRules.oms_self_heal.strictPin).toBe(true);
      expect(policy.categoryRules.coding_core.primary).toBe("agy");
      expect(policy.categoryRules.coding_parallel_review.primary).toBe("codex");
      expect(policy.categoryRules.office_collab.primary).toBe("workbuddy");

      const omsBinding = policy.projectBindings.find((b) => b.projectKey === "one_more_step");
      expect(omsBinding?.backend).toBe("agy");
      expect(omsBinding?.strictPin).toBe(true);
      expect(omsBinding?.aliases).toContain("青简");
      expect(fs.existsSync(path.join(tmp, "routing_policy.json"))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("persists custom project binding, category update, and unbind across reloads", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oms-routing-"));
    try {
      const store = new AgentRoutingPolicyStore(tmp);
      store.bindProject({
        projectKey: "cad",
        backend: "codex",
        aliases: ["3d", "openscad"],
        strictPin: false,
      });
      store.setCategoryRule("office_collab", "workbuddy", "agy", false);
      const saved = store.savePolicy({
        ...store.getPolicy(),
        quotaFallbackMode: "auto",
        lowQuotaThresholdPercent: 15,
      });
      expect(saved.quotaFallbackMode).toBe("auto");
      expect(saved.lowQuotaThresholdPercent).toBe(15);

      const reloaded = new AgentRoutingPolicyStore(tmp);
      const p = reloaded.getPolicy();
      expect(p.quotaFallbackMode).toBe("auto");
      expect(p.lowQuotaThresholdPercent).toBe(15);
      expect(p.projectBindings.some((b) => b.projectKey === "cad" && b.backend === "codex")).toBe(true);

      const afterUnbind = reloaded.unbindProject("cad");
      expect(afterUnbind.projectBindings.some((b) => b.projectKey === "cad")).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("normalizes backend and task category aliases cleanly", () => {
    expect(normalizeRoutingBackend("Antigravity")).toBe("agy");
    expect(normalizeRoutingBackend("chatgpt")).toBe("codex");
    expect(normalizeRoutingBackend("codebuddy")).toBe("workbuddy");
    expect(normalizeRoutingBackend("unknown", "agy")).toBe("agy");
    expect(normalizeTaskCategory("self_heal")).toBe("oms_self_heal");
    expect(normalizeTaskCategory("code_review")).toBe("coding_parallel_review");
    expect(normalizeTaskCategory("dingtalk")).toBe("office_collab");
    expect(createDefaultAgentRoutingPolicy().defaultBackend).toBe("agy");
  });

  test("parseScutilProxyOutput extracts HTTP/HTTPS proxy and NO_PROXY cleanly", () => {
    const sample = `
<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : 192.168.0.0/16
    2 : localhost
    3 : *.local
    4 : <local>
  }
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7897
  SOCKSProxy : 127.0.0.1
}
`;
    const env = parseScutilProxyOutput(sample);
    expect(env.HTTP_PROXY).toBe("http://127.0.0.1:7897");
    expect(env.HTTPS_PROXY).toBe("http://127.0.0.1:7897");
    expect(env.http_proxy).toBe("http://127.0.0.1:7897");
    expect(env.https_proxy).toBe("http://127.0.0.1:7897");
    expect(env.ALL_PROXY).toBeUndefined();
    expect(env.NO_PROXY).toContain("127.0.0.1");
    expect(env.NO_PROXY).toContain("localhost");
    expect(env.NO_PROXY).toContain(".local");
    expect(env.NO_PROXY).not.toContain("<local>");

    const disabled = parseScutilProxyOutput("<dictionary> {\n  HTTPEnable : 0\n  HTTPSEnable : 0\n  SOCKSEnable : 0\n}");
    expect(Object.keys(disabled).length).toBe(0);
  });

  test("AgentSessionHub.resolveWorkspace resolves one_more_step aliases and sibling workspaces reliably", () => {
    const prevIso = process.env.OMS_TEST_ISOLATION;
    process.env.OMS_TEST_ISOLATION = "1";
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oms-ws-resolve-"));
    try {
      const homeDir = path.join(tmpRoot, "oms_home");
      const projectsRoot = path.join(tmpRoot, "x_project");
      const omsDir = path.join(projectsRoot, "one_more_step");
      const cadDir = path.join(projectsRoot, "cad");
      fs.mkdirSync(omsDir, { recursive: true });
      fs.mkdirSync(cadDir, { recursive: true });

      const store = new AgentRoutingPolicyStore(homeDir);
      store.bindProject({
        projectKey: "cad",
        backend: "codex",
        aliases: ["3d硬件"],
        strictPin: false,
      });

      const hub = new AgentSessionHub({
        omsHomeDir: homeDir,
        defaultWorkspacePath: omsDir,
      });

      expect(hub.resolveWorkspace("one_more_step")).toBe(omsDir);
      expect(hub.resolveWorkspace("oms")).toBe(omsDir);
      expect(hub.resolveWorkspace("青简")).toBe(omsDir);
      expect(hub.resolveWorkspace("咫尺")).toBe(omsDir);
      expect(hub.resolveWorkspace("one-more-step")).toBe(omsDir);
      expect(hub.resolveWorkspace("cad")).toBe(cadDir);
      expect(hub.resolveWorkspace("3d硬件")).toBe(cadDir);
      expect(hub.resolveWorkspace(`${omsDir}/`)).toBe(omsDir);
      expect(hub.resolveWorkspace("")).toBe(omsDir);
    } finally {
      if (prevIso === undefined) delete process.env.OMS_TEST_ISOLATION;
      else process.env.OMS_TEST_ISOLATION = prevIso;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
