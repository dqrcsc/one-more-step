import { afterEach, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createOmsWanRelayServer, startBunWanRelayServer } from "../../wan-relay/server.mjs";

const RELAY_TOKEN = "relay-read-token-0123456789abcdef";
const PUBLISH_TOKEN = "ota-publish-token-fedcba9876543210";

function makeFakeApk(tag: string): { bytes: Uint8Array<ArrayBuffer>; sha256: string } {
  const header = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // PK\x03\x04 ZIP header
  const payload = Buffer.from(`OMS-FAKE-APK-${tag}-${"X".repeat(2048)}`, "utf8");
  const raw = Buffer.concat([header, payload]);
  const sha256 = crypto.createHash("sha256").update(raw).digest("hex");
  return { bytes: Uint8Array.from(raw), sha256 };
}

const tempDirs: string[] = [];
const stoppers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (stoppers.length > 0) {
    const stop = stoppers.pop();
    try {
      await stop?.();
    } catch {}
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

async function startNodeServer(storageDir: string, otaPublishToken = PUBLISH_TOKEN) {
  const srv = createOmsWanRelayServer({
    authToken: RELAY_TOKEN,
    otaPublishToken,
    storageDir,
  });
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.server.address() as { port: number };
  stoppers.push(() => srv.stop());
  return { baseUrl: `http://127.0.0.1:${addr.port}`, stop: srv.stop };
}

function startBunServer(storageDir: string, otaPublishToken = PUBLISH_TOKEN) {
  const srv = startBunWanRelayServer({
    host: "127.0.0.1",
    port: 0,
    authToken: RELAY_TOKEN,
    otaPublishToken,
    storageDir,
  });
  stoppers.push(() => srv.stop(true));
  return { baseUrl: `http://127.0.0.1:${srv.port}`, stop: () => srv.stop(true) };
}

for (const mode of ["node", "bun"] as const) {
  describe(`oms-wan-relay cloud OTA (${mode})`, () => {
    test("enforces auth separation, validates SHA-256/ZIP, serves Range downloads, and prunes old APKs", async () => {
      const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), `oms-ota-${mode}-`));
      tempDirs.push(storageDir);
      const { baseUrl } =
        mode === "node" ? await startNodeServer(storageDir) : startBunServer(storageDir);

      // 1. Unauthenticated read must fail
      const unauthRes = await fetch(`${baseUrl}/oms-wan/ota/latest.json`);
      expect(unauthRes.status).toBe(401);

      // 2. Authenticated read before any publish returns available=false
      const emptyRes = await fetch(`${baseUrl}/oms-wan/ota/latest.json`, {
        headers: { Authorization: `Bearer ${RELAY_TOKEN}` },
      });
      expect(emptyRes.status).toBe(200);
      expect(await emptyRes.json()).toEqual({ ok: true, available: false });

      // 3. Phone relay auth token cannot upload APKs
      const apk1 = makeFakeApk("4.4.3");
      const forbiddenUpload = await fetch(`${baseUrl}/oms-wan/ota/upload`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${RELAY_TOKEN}`,
          "X-OMS-Version-Name": "4.4.3",
          "X-OMS-Version-Code": "80",
          "X-OMS-Sha256": apk1.sha256,
        },
        body: apk1.bytes,
      });
      expect(forbiddenUpload.status).toBe(401);

      // 4. Rejects non-ZIP payload and SHA-256 mismatch
      const notZip = Uint8Array.from(Buffer.from("not a zip archive"));
      const notZipSha = crypto.createHash("sha256").update(notZip).digest("hex");
      const badZipRes = await fetch(`${baseUrl}/oms-wan/ota/upload`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${PUBLISH_TOKEN}`,
          "X-OMS-Version-Name": "4.4.3",
          "X-OMS-Version-Code": "80",
          "X-OMS-Sha256": notZipSha,
        },
        body: notZip,
      });
      expect(badZipRes.status).toBe(400);

      const badShaRes = await fetch(`${baseUrl}/oms-wan/ota/upload`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${PUBLISH_TOKEN}`,
          "X-OMS-Version-Name": "4.4.3",
          "X-OMS-Version-Code": "80",
          "X-OMS-Sha256": "0".repeat(64),
        },
        body: apk1.bytes,
      });
      expect(badShaRes.status).toBe(400);

      // 5. Successful upload commits atomically and updates latest.json + health
      const notesB64 = Buffer.from("修复夜间休眠稳定性，支持腾讯云 OTA", "utf8").toString("base64");
      const uploadRes = await fetch(`${baseUrl}/oms-wan/ota/upload`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${PUBLISH_TOKEN}`,
          "X-OMS-Version-Name": "4.4.3",
          "X-OMS-Version-Code": "80",
          "X-OMS-Sha256": apk1.sha256,
          "X-OMS-Channel": "release",
          "X-OMS-Release-Notes-B64": notesB64,
        },
        body: apk1.bytes,
      });
      expect(uploadRes.status).toBe(200);
      const uploadedJson = (await uploadRes.json()) as any;
      expect(uploadedJson.ok).toBe(true);
      expect(uploadedJson.manifest.versionName).toBe("4.4.3");
      expect(uploadedJson.manifest.versionCode).toBe(80);
      expect(uploadedJson.manifest.sha256).toBe(apk1.sha256);
      expect(uploadedJson.manifest.sizeBytes).toBe(apk1.bytes.length);
      expect(uploadedJson.manifest.releaseNotes).toBe("修复夜间休眠稳定性，支持腾讯云 OTA");

      const latestRes = await fetch(`${baseUrl}/oms-wan/ota/latest.json`, {
        headers: { Authorization: `Bearer ${RELAY_TOKEN}` },
      });
      expect(latestRes.status).toBe(200);
      const latest = (await latestRes.json()) as any;
      expect(latest.available).toBe(true);
      expect(latest.sha256).toBe(apk1.sha256);
      expect(latest.downloadPath).toStartWith("/oms-wan/ota/apk/");

      const healthRes = await fetch(`${baseUrl}/oms-wan/health`);
      const health = (await healthRes.json()) as any;
      expect(health.otaAvailable).toBe(true);
      expect(health.otaVersionName).toBe("4.4.3");
      expect(health.otaVersionCode).toBe(80);

      // 6. Full GET, HEAD, and byte Range download
      const dlUrl = `${baseUrl}${latest.downloadPath}`;
      const unauthDl = await fetch(dlUrl);
      expect(unauthDl.status).toBe(401);

      const headRes = await fetch(dlUrl, {
        method: "HEAD",
        headers: { Authorization: `Bearer ${RELAY_TOKEN}` },
      });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-length")).toBe(String(apk1.bytes.length));

      const fullRes = await fetch(dlUrl, {
        headers: { Authorization: `Bearer ${RELAY_TOKEN}` },
      });
      expect(fullRes.status).toBe(200);
      const fullBuf = Buffer.from(await fullRes.arrayBuffer());
      expect(fullBuf.equals(Buffer.from(apk1.bytes))).toBe(true);

      const rangeRes = await fetch(dlUrl, {
        headers: {
          Authorization: `Bearer ${RELAY_TOKEN}`,
          Range: "bytes=0-15",
        },
      });
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get("content-range")).toBe(`bytes 0-15/${apk1.bytes.length}`);
      const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
      expect(rangeBuf.equals(Buffer.from(apk1.bytes.subarray(0, 16)))).toBe(true);

      // 7. Upload 3 more versions and verify disk pruning keeps only 3 APKs
      for (const [ver, code] of [
        ["4.4.4", 81],
        ["4.4.5", 82],
        ["4.4.6", 83],
      ] as const) {
        const apk = makeFakeApk(ver);
        const r = await fetch(`${baseUrl}/oms-wan/ota/upload`, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${PUBLISH_TOKEN}`,
            "X-OMS-Version-Name": ver,
            "X-OMS-Version-Code": String(code),
            "X-OMS-Sha256": apk.sha256,
          },
          body: apk.bytes,
        });
        expect(r.status).toBe(200);
      }

      const otaDir = path.join(storageDir, "ota");
      const remainingApks = fs.readdirSync(otaDir).filter((f) => f.endsWith(".apk"));
      expect(remainingApks.length).toBe(3);

      // 8. Reload persistence on fresh server instance
      const { baseUrl: reloadedUrl } =
        mode === "node" ? await startNodeServer(storageDir) : startBunServer(storageDir);
      const persisted = (await (
        await fetch(`${reloadedUrl}/oms-wan/ota/latest.json`, {
          headers: { Authorization: `Bearer ${RELAY_TOKEN}` },
        })
      ).json()) as any;
      expect(persisted.available).toBe(true);
      expect(persisted.versionName).toBe("4.4.6");
      expect(persisted.versionCode).toBe(83);
    });
  });
}
