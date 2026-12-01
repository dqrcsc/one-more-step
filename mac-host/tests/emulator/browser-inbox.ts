/** Install both debug apps and the host pairing-fixture APK on a disposable emulator before running.
 * ANDROID_SERIAL=emulator-5580 ADB=/path/to/adb bun mac-host/tests/emulator/browser-inbox.ts
 */
import "../preload";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { OmsDaemon } from "../../src/daemon/oms-daemon";
import { OmsMcpServer } from "../../src/mcp/server";

const serial = process.env.ANDROID_SERIAL ?? "";
assert.match(serial, /^emulator-\d+$/);
const adb = process.env.ADB ?? "adb";
async function run(args: string[], stdin?: string) {
  const p = Bun.spawn(args, { stdout: "pipe", stderr: "pipe", stdin: stdin ? new Blob([stdin]) : "ignore" });
  const [out, err, status] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  assert.equal(status, 0, err || out);
  return out.trim();
}
const device = (...args: string[]) => run([adb, "-s", serial, ...args]);
const click = (label: string) => run(["python3", join(import.meta.dir, "tap-label.py"), adb, serial, label]);
assert.equal(await device("shell", "getprop", "ro.kernel.qemu"), "1");
const home = mkdtempSync(join(tmpdir(), "oms-browser-inbox-"));
process.env.OMS_DISABLE_WECHAT_WORKER = "1";
process.env.OMS_TEST_ISOLATION = "1";
writeFileSync(join(home, "config.json"), JSON.stringify({ lanPort: 0, enableBluetoothBridge: false, dingtalk: { enabled: false } }));
const daemon = new OmsDaemon(home);
const mcp = new OmsMcpServer(home, false);
const fixture = (mib: number) => Buffer.alloc(mib * 1024 * 1024, mib);
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
  const path = new URL(req.url).pathname;
  if (path === "/article") return new Response("<title>Inbox fixture</title><p>Test document</p>", {
    headers: { "Content-Type":"text/html", "Set-Cookie":"fixture_session=approved; Path=/; HttpOnly" } });
  if (path === "/member.bin") {
    return req.headers.get("cookie")?.includes("fixture_session=approved")
      ? new Response("fixture-only attachment", { headers:{ "Content-Type":"application/octet-stream" } })
      : new Response("", { status:401 });
  }
  const size = Number(path.slice(1));
  return [2,25].includes(size)
    ? new Response(fixture(size), { headers: { "Content-Type":"application/octet-stream" } })
    : new Response("Fixture", { headers: { "Content-Type":"text/plain" } });
}});
const ports: number[] = [];
try {
  await device("shell", "am", "force-stop", "com.oms.browser");
  await daemon.start({ startTransport: true });
  const port = (daemon.session as any).wsServer.port;
  for (const p of [port,site.port!]) {
    await device("reverse", "tcp:"+p, "tcp:"+p);
    ports.push(p);
  }
  const info = await daemon.handleIpcAction("daemon.pair", {});
  const uri = new URL(info.pairingUri);
  uri.searchParams.set("ip","127.0.0.1");
  uri.searchParams.set("port",String(port));
  await run([adb, "-s", serial, "shell", "run-as com.oms.client sh -c 'mkdir -p files && cat > files/browser-verification-test.pair'"], uri.toString());
  const probe = crypto.randomUUID();
  await device("shell", "am", "instrument", "-e", "inboxProbe", probe, "com.oms.client.test/com.oms.client.BrowserPairingFixture");
  const deadline = Date.now()+40000;
  const session = crypto.randomUUID();
  while ((await daemon.handleIpcAction("phone_browser_verify",{ operation:"capabilities", session })).feature !== "multiTabVerify.v1") {
    assert.ok(Date.now() < deadline,"Pairing timed out");
    await Bun.sleep(400);
  }
  let peerResult = "";
  while (!peerResult.startsWith(probe)) {
    assert.ok(Date.now() < deadline, "Receiving Mac identity check timed out");
    peerResult = await device("shell", "run-as com.oms.client sh -c 'if test -f files/browser-inbox-peer-check; then cat files/browser-inbox-peer-check; fi'");
    if (!peerResult.startsWith(probe)) await Bun.sleep(150);
  }
  assert.equal(peerResult, probe + ":PEER_CHANGED");
  assert.equal(existsSync(join(home,"inbox","browser_downloads","wrong-peer.bin")),false);
  console.log("PASS file transfer rejected for a different paired recipient");
  for (const size of [2,25]) {
    const name = `emulator-${Date.now()}-${size}.bin`;
    const sha = digest(fixture(size));
    const result = await mcp.handleRpcRequest({ jsonrpc: "2.0", id: size, method: "tools/call",
      params: { name:"phone_browser_download_to_mac", arguments: { url:`http://127.0.0.1:${site.port}/${size}`, filename:name } } });
    const receipt = JSON.parse(result.result.content[0].text);
    assert.equal(receipt.ok,true,JSON.stringify(receipt));
    assert.equal(basename(receipt.savedPath),name);
    assert.equal(receipt.sha256,sha);
    assert.equal(digest(readFileSync(receipt.savedPath)),sha);
    console.log(`PASS MCP ${size} MiB SHA-256 ${sha}`);

    await device("shell", "am", "start", "-W", "-n","com.oms.browser/.MainActivity", "-a","android.intent.action.VIEW","-d", `http://127.0.0.1:${site.port}/page`);
    await click("更多功能与主题");
    await click("下载管理");
    await click("推 Mac Inbox");
    const copy = join(home, "inbox","browser_downloads",name.replace(".bin","_2.bin"));
    const limit = Date.now()+120000;
    while (!existsSync(copy)) {
      assert.ok(Date.now() < limit,"Download manager transfer timed out");
      await Bun.sleep(350);
    }
    assert.equal(digest(readFileSync(copy)),sha);
    console.log(`PASS download manager ${size} MiB SHA-256 ${sha}`);
    await device("shell","input","keyevent","4");
  }
  const url = `http://127.0.0.1:${site.port}`;
  await device("shell","am","start","-W","-n","com.oms.browser/.MainActivity","-a","android.intent.action.VIEW","-d",url+"/article");
  const protectedFile = async (token?: string) => {
    const msg = await mcp.handleRpcRequest({ jsonrpc:"2.0", id:77, method:"tools/call", params:{
      name:"phone_browser_download_to_mac", arguments:{
        url:url+"/member.bin", filename:"member.bin", ...(token ? { sessionApproval:token } : {}) } } });
    return JSON.parse(msg.result.content[0].text);
  };
  let pending = await protectedFile();
  const loadingDeadline = Date.now()+15000;
  while (pending.code === "LOGIN_REQUIRED" && Date.now() < loadingDeadline) {
    await Bun.sleep(250);
    pending = await protectedFile();
  }
  assert.equal(pending.code,"AWAITING_PHONE_APPROVAL",JSON.stringify(pending));
  await click("允许这一次");
  const granted = await protectedFile(pending.sessionApproval);
  assert.equal(granted.ok,true,JSON.stringify(granted));
  assert.equal(readFileSync(granted.savedPath,"utf8"),"fixture-only attachment");
  assert.equal((await protectedFile(pending.sessionApproval)).ok,false);
  console.log("PASS scoped phone consent, authenticated download and one-use receipt");
} finally {
  await device("shell", "am", "force-stop", "com.oms.client");
  for (const p of ports) await device("reverse","--remove","tcp:"+p);
  site.stop(true);
  await daemon.stop();
}
