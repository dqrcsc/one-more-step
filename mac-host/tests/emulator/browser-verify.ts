/** With both debug apps and the companion test APK installed on a disposable Android emulator:
 * ANDROID_SERIAL=emulator-5586 ADB=/path/to/adb bun mac-host/tests/emulator/browser-verify.ts */
import "../preload";
import { strict as assert } from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OmsDaemon } from "../../src/daemon/oms-daemon";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const serial = process.env.ANDROID_SERIAL ?? "";
assert.match(serial, /^emulator-\d+$/);
const adb = process.env.ADB ?? "adb";
const run = async (cmd: string[], stdin?: string) => {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: stdin ? new Blob([stdin]) : "ignore" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  assert.equal(code, 0, err || out);
  return out.trim();
};
const device = (...args: string[]) => run([adb, "-s", serial, ...args]);
const click = (label: string) => run(["python3", join(import.meta.dir, "tap-label.py"), adb, serial, label]);
async function poll<T>(get: () => Promise<T>, accept: (r: T) => boolean, seconds = 35) {
  let result: T;
  const deadline = Date.now() + seconds * 1000;
  do {
    result = await get();
    if (accept(result)) return result;
    await Bun.sleep(350);
  } while (Date.now() < deadline);
  throw new Error("Timed out: " + JSON.stringify(result));
}
assert.equal(await device("shell", "getprop", "ro.kernel.qemu"), "1");
const home = mkdtempSync(join(tmpdir(), "oms-verify-test-"));
process.env.OMS_DISABLE_WECHAT_WORKER = "1";
process.env.OMS_TEST_ISOLATION = "1";
writeFileSync(join(home, "config.json"), JSON.stringify({ lanPort: 0, enableBluetoothBridge: false, dingtalk: { enabled: false } }));
const daemon = new OmsDaemon(home);
const useCodex = process.env.OMS_TEST_CODEX === "1";
function connectMcp(viaCodex = false) {
  const cli = join(import.meta.dir, "../../src/cli/index.ts");
  const command = viaCodex ? "python3" : process.execPath;
  const args = viaCodex ? [join(import.meta.dir, "codex-verify.py")] : [cli, "mcp", "--browser-verify-only"];
  const proc = spawn(command, args, {
    env: {...process.env, OMS_HOME:home, OMS_TEST_AGENT_HOME:home}, stdio:["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  let sequence = 0;
  return {
    async call(method: string, params: object) {
      const id = ++sequence;
      proc.stdin.write(JSON.stringify({jsonrpc:"2.0", id, method, params}) + "\n");
      const line = await lines.next();
      assert.ok(!line.done, "MCP subprocess stopped");
      const response = JSON.parse(line.value);
      assert.equal(response.id, id);
      return response;
    },
    close: () => proc.kill(),
  };
}
const mcp = connectMcp();
const stranger = connectMcp();
const agent = useCodex ? connectMcp(true) : mcp;
const rpc = async (operation: string, args: object = {}, client = agent) => {
  const res = await client.call("tools/call", { name: "phone_browser_verify", arguments: { operation, ...args } });
  assert.ok(res.result?.content, JSON.stringify(res.error));
  const body = JSON.parse(res.result.content[0].text);
  assert.ok(!JSON.stringify(body).includes("NEVER_SHARE_C"), "unselected page leaked");
  return body;
};
const suffix = Date.now().toString(36);
const highlighted = new Set<string>();
function memoryTable(page: string) {
  const a = page === "A";
  const field = '<th rowspan="2">指标</th>';
  const pro = '<th colspan="2">专业版</th>', basic = '<th colspan="2">标准版</th>';
  const units = '<th>容量</th><th>频率</th>';
  const proValues = '<td id="professional-capacity" rowspan="2">16 GB</td><td>3200</td>';
  const basicValues = '<td>8 GB</td><td>2400</td>';
  const minimum = '<th scope="row">最低内存</th>', recommended = '<th scope="row">推荐内存</th>';
  return `<table><thead><tr>${a ? field + basic + pro + '<th rowspan="2">旗舰版</th>' : pro + field + basic}</tr>
    <tr>${units + units}</tr></thead><tbody>
    <tr>${a ? minimum + basicValues + proValues + '<td>32 GB</td>' : proValues + minimum + basicValues}</tr>
    <tr>${a ? recommended + '<td colspan="2">未公布</td><td>3600</td><td>64 GB</td>'
            : '<td>3600</td>' + recommended + '<td colspan="2">未公布</td>'}</tr></tbody></table>`;
}
const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
  const page = new URL(req.url).pathname.substring(1);
  if (page.startsWith("highlight/")) { highlighted.add(page); return new Response(null, {status:204}); }
  const values: Record<string, string> = { A: "12", B: "13", C: "NEVER_SHARE_C" };
  const value = values[page];
  if (!value) return new Response("", { status: 404 });
  return new Response(`<!doctype html><meta charset=utf-8><title>Spec-${page}-${suffix}</title><main>
    <h1>Requirements</h1><p>Approved release requirements ${page}.</p><table>
    <thead><tr><th>Field</th><th>Value</th></tr></thead><tbody>
    <tr><th>Android</th><td>${value}</td></tr><tr><th>RAM</th><td>8 GB</td></tr>
    </tbody></table>${memoryTable(page)}<a href="/docs">Documentation</a></main>
    <script>document.addEventListener("selectionchange", () => {
      const range = getSelection(); if (!range || !range.rangeCount || range.isCollapsed) return;
      const node = range.getRangeAt(0).commonAncestorContainer;
      const cell = (node.nodeType === 1 ? node : node.parentElement)?.closest("td");
      if (cell?.id) fetch("/highlight/${page}/" + cell.id);
    });</script>`, {headers:{"Content-Type":"text/html; charset=utf-8"}});
}});
const reversePorts: number[] = [];
try {
  await daemon.start({ startTransport: true });
  assert.deepEqual((await mcp.call("tools/list", {})).result.tools.map((t: {name: string}) => t.name), ["phone_browser_verify"]);
  assert.deepEqual((await mcp.call("resources/list", {})).result.resources, []);
  assert.ok((await mcp.call("tools/call", {name:"phone_media_recent",arguments:{}})).result.isError);
  assert.equal((await mcp.call("resources/read", {uri:"oms://inbox/latest"})).error.code, -32602);
  if (useCodex) {
    // Prove Codex uses this test socket before issuing any operation that could reach a phone.
    const handle = daemon.handleIpcAction.bind(daemon);
    let received = false;
    const probe = crypto.randomUUID();
    daemon.handleIpcAction = async (action, params) => {
      if (action === "phone_browser_verify" && params.question === probe) received = true;
      return handle(action, params);
    };
    try {
      const reply = await rpc("request", {requestId:"x".repeat(4200), question:probe});
      assert.equal(reply.code, "INVALID_ARGUMENT");
      assert.ok(received, "Codex did not reach the isolated test daemon");
    } finally {
      daemon.handleIpcAction = handle;
    }
    console.log("PASS registered Codex MCP on isolated omsd socket");
  }
  const port: number = (daemon.session as any).wsServer.port;
  for (const p of [port, site.port!]) {
    await device("reverse", "tcp:" + p, "tcp:" + p);
    reversePorts.push(p);
  }
  const info = await daemon.handleIpcAction("daemon.pair", {});
  const uri = new URL(info.pairingUri);
  uri.searchParams.set("ip", "127.0.0.1");
  uri.searchParams.set("port", String(port));
  await run([adb, "-s", serial, "shell", "run-as com.oms.client sh -c 'mkdir -p files && cat > files/browser-verification-test.pair'"], uri.toString());
  await device("shell", "am", "instrument", "com.oms.client.test/com.oms.client.BrowserPairingFixture");
  await poll(() => rpc("capabilities"), r => r.feature === "multiTabVerify.v1");
  console.log("PASS authenticated emulator pairing + capability discovery");
  await device("shell", "am", "force-stop", "com.oms.browser");
  for (const page of ["A","B","C"]) {
    await device("shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-n", "com.oms.browser/.MainActivity",
      "-d", `http://127.0.0.1:${site.port}/${page}`);
    await Bun.sleep(650);
  }
  const request = { requestId: "e2e", question: "Compare Android requirements", target: "ON_DEVICE" };
  const pending = await rpc("request", request);
  assert.equal(pending.phase, "AWAITING_SELECTION", JSON.stringify(pending));
  const id = { taskId: pending.taskId };
  assert.deepEqual(await rpc("get", id), pending);
  assert.deepEqual(await rpc("request", request), pending);
  assert.equal((await rpc("request", { ...request, question: "Different" })).code, "CONFLICT");
  assert.equal((await rpc("source", id)).code, "SCOPE_DENIED");
  assert.equal((await rpc("search", id)).code, "SCOPE_DENIED");
  assert.equal((await rpc("get", id, stranger)).code, "SCOPE_DENIED");
  console.log("PASS pending scope, idempotency and caller isolation");
  async function select(materials: boolean) {
    await click("桌面查证 · 管理授权");
    await click("选择授权页面");
    if (materials) await click("同时允许检索所选页的表格、正文和链接");
    for (const page of ["A", "B"]) await click(`Spec-${page}-${suffix}`);
    await click("授权并查证（2 页）");
  }
  await select(true);
  const result = await poll(() => rpc("get", id), r => r.state === "COMPLETED");
  assert.equal(result.pages.length, 2);
  const row = result.comparisonRows.find((r: any) => r.statement.includes("Android"));
  assert.deepEqual(row.citations.map((c: any) => c.exact).sort(), ["12", "13"]);
  const c = row.citations.find((v: any) => v.exact === "13");
  const ref = { ...id, pageId: c.pageId, snapshotId: c.snapshotId, quoteId: c.quoteId };
  const table = await rpc("search", { ...ref, mode: "TABLE", limit: 1 });
  assert.deepEqual(table.tables[0].rows[0].cells, ["Android", "13"]);
  assert.equal(table.nextCursor, 1);
  assert.deepEqual((await rpc("search", { ...ref, mode: "TABLE", cursor: 1 })).tables[0].rows[0].cells, ["RAM", "8 GB"]);
  assert.equal((await rpc("source", ref)).citation.exact, "13");
  assert.equal((await rpc("search", { ...ref, pageId:"C" })).code, "SCOPE_DENIED");
  assert.equal((await rpc("source", { ...ref, snapshotId: "other" })).code, "SCOPE_DENIED");
  assert.equal((await rpc("source", ref, stranger)).code, "SCOPE_DENIED");
  assert.ok((await rpc("search", {...ref, mode:"KEYWORD", query:"Approved"})).blocks.length);
  assert.ok((await rpc("search", {...ref, mode:"LINKS", query:"Documentation"})).links.length);
  console.log("PASS two selected pages, comparison 12/13, paginated table, links, text and original citation");
  await device("shell", "input", "keyevent", "4");
  await Bun.sleep(500);
  assert.equal((await rpc("showSource", {...ref, requestId:"open"})).status, "OPEN_REQUESTED");
  await click("桌面查证 · 管理授权");
  await click("查看请求的原文");
  await poll(() => rpc("get", id), r => r.lastSourceResult?.status === "LIVE_MATCH");
  const memory = result.comparisonRows.find((r: any) => r.statement === "推荐内存 · 专业版 / 容量");
  assert.equal(memory.judgment, "SUPPORTED");
  assert.equal(memory.citations.length, 2);
  const missing = result.comparisonRows.find((r: any) => r.statement === "推荐内存 · 旗舰版");
  assert.equal(missing.judgment, "UNVERIFIED");
  assert.deepEqual(missing.citations.map((v: any) => v.pageId), ["A"]);
  for (const citation of memory.citations) {
    const expectedColumn = citation.pageId === "A" ? 3 : 0;
    assert.deepEqual([citation.rowIndex, citation.columnIndex, citation.exact], [1, expectedColumn, "16 GB"]);
    const source = {...id, pageId:citation.pageId, snapshotId:citation.snapshotId, quoteId:citation.quoteId};
    const found = await rpc("search", {...source, mode:"TABLE", query:"推荐内存"});
    assert.equal(found.tables[0].headers[expectedColumn], "专业版 / 容量");
    assert.equal(found.tables[0].rows[0].cells[expectedColumn], "16 GB");
    assert.equal((await rpc("source", source)).citation.exact, "16 GB");
    const requestId = "memory-" + citation.pageId;
    assert.equal((await rpc("showSource", {...source, requestId})).status, "OPEN_REQUESTED");
    await click("桌面查证 · 管理授权");
    await click("查看请求的原文");
    await poll(() => rpc("get", id), r => r.lastSourceResult?.requestId === requestId && r.lastSourceResult.status === "LIVE_MATCH");
    await poll(async () => highlighted.has("highlight/" + citation.pageId + "/professional-capacity"), Boolean);
  }
  console.log("PASS reordered grouped headers, missing edition, both 16 GB quotes highlight the original rowspan cells");
  async function revoke() {
    await click("桌面查证 · 管理授权");
    await click("停止对外共享");
  }
  await revoke();
  assert.equal((await rpc("get", id)).phase, "REVOKED");
  assert.equal((await rpc("search", ref)).code, "SCOPE_DENIED");
  assert.equal((await rpc("source", ref)).code, "SCOPE_DENIED");
  console.log("PASS user-confirmed live source and revocation");
  const limited = await rpc("request", {...request, requestId:"limited"});
  await select(false);
  const only = await poll(() => rpc("get", {taskId:limited.taskId}), r => r.state === "COMPLETED");
  const citation = only.comparisonRows[0].citations[0];
  const narrow = {...citation, taskId:limited.taskId};
  assert.equal((await rpc("source", narrow)).citation.exact, citation.exact);
  assert.equal((await rpc("search", narrow)).code, "SCOPE_DENIED");
  await device("shell","input","keyevent","4");
  await Bun.sleep(500);
  await revoke();
  const cancel = await rpc("request", {...request, requestId:"cancel"});
  assert.equal((await rpc("cancel", {taskId:cancel.taskId})).phase, "CANCELLED");
  const declined = await rpc("request", {...request, requestId:"decline"});
  await click("桌面查证 · 管理授权");
  await click("拒绝请求");
  assert.equal((await rpc("get", {taskId:declined.taskId})).phase, "DECLINED");
  console.log("PASS results-only consent, cancellation and refusal");
} finally {
  await device("shell", "am", "force-stop", "com.oms.client");
  for (const port of reversePorts) await device("reverse", "--remove", "tcp:" + port);
  mcp.close();
  stranger.close();
  if (agent !== mcp) agent.close();
  site.stop(true);
  await daemon.stop();
}
