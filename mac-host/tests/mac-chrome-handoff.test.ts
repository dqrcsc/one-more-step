import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MacChromeHandoffController, validateHttpUrl } from "../src/daemon/mac-chrome-handoff.js";

describe("MacChromeHandoffController", () => {
  test("rejects non-http(s) URLs in both openUrl and enqueueOffline with 0 command invocations", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-chrome-"));
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const notices: Array<{ title: string; body: string }> = [];
    const ctrl = new MacChromeHandoffController({
      stateDir: dir,
      runCommand: (cmd, args) => {
        calls.push({ cmd, args });
        return { ok: true, stdout: "" };
      },
      notify: (title, body) => notices.push({ title, body }),
    });

    for (const bad of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "chrome://settings",
      "ftp://example.com",
      "smb://192.168.1.2/share",
      "   ",
    ]) {
      expect(validateHttpUrl(bad)).toBeNull();

      const openRes = ctrl.openUrl({
        requestId: `bad-open-${bad}`,
        url: bad,
        title: "bad",
        openInBackground: false,
      });
      expect(openRes.ok).toBe(false);
      expect(openRes.code).toBe("INVALID_URL_SCHEME");

      const enqRes = ctrl.enqueueOffline({
        requestId: `bad-enq-${bad}`,
        url: bad,
        title: "bad",
        openInBackground: false,
      });
      expect(enqRes.ok).toBe(false);
      expect(enqRes.code).toBe("INVALID_URL_SCHEME");
    }

    expect(calls.length).toBe(0);
    expect(notices.length).toBe(0);
    expect(ctrl.listPending().length).toBe(0);
  });

  test("opens foreground and background tabs in Google Chrome, falls back to default browser, and deduplicates requestId for 24h", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-chrome-"));
    const calls: Array<{ cmd: string; args: string[] }> = [];
    let now = 1_700_000_000_000;
    let failChrome = false;

    const ctrl = new MacChromeHandoffController({
      stateDir: dir,
      nowMs: () => now,
      runCommand: (cmd, args) => {
        calls.push({ cmd, args });
        if (failChrome && args.includes("Google Chrome")) {
          return { ok: false, stdout: "", stderr: "Unable to find application named 'Google Chrome'" };
        }
        return { ok: true, stdout: "true" };
      },
      notify: () => {},
    });

    const fg = ctrl.openUrl({
      requestId: "req-1",
      url: "https://arxiv.org/abs/2501.00001",
      title: "Paper",
      openInBackground: false,
    });
    expect(fg.ok).toBe(true);
    expect(fg.status).toBe("OPENED_IN_CHROME");
    expect(fg.fallbackBrowser).toBe(false);
    expect(calls[0]).toEqual({
      cmd: "/usr/bin/open",
      args: ["-a", "Google Chrome", "https://arxiv.org/abs/2501.00001"],
    });

    // Idempotent replay within 24h does not open twice
    const replay = ctrl.openUrl({
      requestId: "req-1",
      url: "https://arxiv.org/abs/2501.00001",
      title: "Paper",
      openInBackground: false,
    });
    expect(replay.ok).toBe(true);
    expect(replay.status).toBe("ALREADY_HANDLED");
    expect(calls.length).toBe(1);

    // Background mode passes -g flag to Google Chrome
    const bg = ctrl.openUrl({
      requestId: "req-2",
      url: "https://github.com/dqrcsc/oms-browser",
      title: "Repo",
      openInBackground: true,
    });
    expect(bg.ok).toBe(true);
    expect(bg.status).toBe("OPENED_IN_CHROME_BACKGROUND");
    expect(bg.fallbackBrowser).toBe(false);
    expect(calls[1]).toEqual({
      cmd: "/usr/bin/open",
      args: ["-g", "-a", "Google Chrome", "https://github.com/dqrcsc/oms-browser"],
    });

    // Fallback to system default browser when Chrome launch fails
    failChrome = true;
    const fb = ctrl.openUrl({
      requestId: "req-3",
      url: "https://example.com/fallback",
      title: "Fallback",
      openInBackground: true,
    });
    expect(fb.ok).toBe(true);
    expect(fb.status).toBe("OPENED_FALLBACK_BROWSER");
    expect(fb.fallbackBrowser).toBe(true);
    expect(calls[2]).toEqual({
      cmd: "/usr/bin/open",
      args: ["-g", "-a", "Google Chrome", "https://example.com/fallback"],
    });
    expect(calls[3]).toEqual({
      cmd: "/usr/bin/open",
      args: ["-g", "https://example.com/fallback"],
    });

    // After 24h TTL expires, the same requestId can be opened again
    failChrome = false;
    now += 24 * 60 * 60 * 1000 + 1;
    const afterTtl = ctrl.openUrl({
      requestId: "req-1",
      url: "https://arxiv.org/abs/2501.00001",
      title: "Paper",
      openInBackground: false,
    });
    expect(afterTtl.ok).toBe(true);
    expect(afterTtl.status).toBe("OPENED_IN_CHROME");
    expect(calls.length).toBe(5);
  });

  test("queues offline links without auto-opening, persists queue, notifies user, and supports openPending / dismissPending", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-chrome-"));
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const notices: Array<{ title: string; body: string }> = [];
    const ctrl = new MacChromeHandoffController({
      stateDir: dir,
      runCommand: (cmd, args) => {
        calls.push({ cmd, args });
        return { ok: true, stdout: "" };
      },
      notify: (title, body) => notices.push({ title, body }),
    });

    const enq1 = ctrl.enqueueOffline({
      requestId: "off-1",
      url: "https://docs.example.com/v2",
      title: "Docs v2",
      openInBackground: false,
    });
    expect(enq1.ok).toBe(true);
    expect(enq1.status).toBe("QUEUED_FOR_USER");
    expect(enq1.pendingCount).toBe(1);
    expect(calls.length).toBe(0);
    expect(notices.length).toBe(1);
    expect(ctrl.listPending().length).toBe(1);

    // Duplicate offline enqueue is idempotent
    const enq1Dup = ctrl.enqueueOffline({
      requestId: "off-1",
      url: "https://docs.example.com/v2",
      title: "Docs v2",
      openInBackground: false,
    });
    expect(enq1Dup.ok).toBe(true);
    expect(enq1Dup.status).toBe("ALREADY_HANDLED");
    expect(notices.length).toBe(1);

    // Enqueue a second item and verify disk persistence
    const enq2 = ctrl.enqueueOffline({
      requestId: "off-2",
      url: "https://news.ycombinator.com/",
      title: "HN",
      openInBackground: true,
    });
    expect(enq2.ok).toBe(true);
    expect(enq2.pendingCount).toBe(2);

    const queueFile = path.join(dir, "chrome-handoff-queue.json");
    expect(fs.existsSync(queueFile)).toBe(true);

    // Reload controller from the same stateDir and confirm persistence
    const reloaded = new MacChromeHandoffController({
      stateDir: dir,
      runCommand: (cmd, args) => {
        calls.push({ cmd, args });
        return { ok: true, stdout: "" };
      },
      notify: (title, body) => notices.push({ title, body }),
    });
    expect(reloaded.listPending().length).toBe(2);

    // Dismiss one pending item
    expect(reloaded.dismissPending("off-2")).toBe(true);
    expect(reloaded.dismissPending("nonexistent")).toBe(false);
    expect(reloaded.listPending().map((i) => i.requestId)).toEqual(["off-1"]);

    // Open remaining pending item by requestId
    const opened = reloaded.openPending("off-1");
    expect(opened.ok).toBe(true);
    expect(opened.openedCount).toBe(1);
    expect(opened.remainingCount).toBe(0);
    expect(reloaded.listPending().length).toBe(0);
    expect(calls.length).toBe(1);
    expect(calls[0]).toEqual({
      cmd: "/usr/bin/open",
      args: ["-a", "Google Chrome", "https://docs.example.com/v2"],
    });

    // Enqueue two more items and open all via openPending() with no requestId
    reloaded.enqueueOffline({ requestId: "off-3", url: "https://example.com/a", title: "A", openInBackground: false });
    reloaded.enqueueOffline({ requestId: "off-4", url: "https://example.com/b", title: "B", openInBackground: true });
    expect(reloaded.listPending().length).toBe(2);
    const openAll = reloaded.openPending();
    expect(openAll.ok).toBe(true);
    expect(openAll.openedCount).toBe(2);
    expect(openAll.remainingCount).toBe(0);
    expect(calls.length).toBe(3);
  });
});
