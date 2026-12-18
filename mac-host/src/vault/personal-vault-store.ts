import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  generateUuidV7,
  type SecretVaultCategory,
  type SecretVaultItem,
  type VaultSecretsSyncResult,
} from "@oms/shared-protocol";

const VALID_CATEGORIES = new Set<SecretVaultCategory>([
  "work",
  "finance",
  "server",
  "social",
  "subscription",
  "other",
]);

const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface EncryptedVaultEnvelopeV1 {
  v: 1;
  alg: "aes-256-gcm";
  ivHex: string;
  tagHex: string;
  ciphertextB64: string;
}

export interface UpsertSecretVaultInput {
  id?: string;
  title: string;
  category?: string;
  username?: string;
  password: string;
  url?: string;
  notes?: string;
  tags?: string[] | string;
  pinned?: boolean;
}

function writeAtomicSecureFile(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  const fd = fs.openSync(tmpPath, "wx", 0o600);
  try {
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
  try {
    fs.chmodSync(targetPath, 0o600);
  } catch {}
}

export function normalizeSecretCategory(raw?: string): SecretVaultCategory {
  const s = String(raw || "").trim().toLowerCase() as SecretVaultCategory;
  return VALID_CATEGORIES.has(s) ? s : "other";
}

function normalizeTags(raw?: string[] | string): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,，\n]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of arr) {
    const clean = String(t || "").trim().slice(0, 32);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 12) break;
  }
  return out;
}

function sanitizeSecretItem(raw: Partial<SecretVaultItem>, nowMs = Date.now()): SecretVaultItem | null {
  const id = String(raw.id || "").trim();
  if (!id || id.length > 80) return null;
  const title = String(raw.title || "").trim().slice(0, 120);
  const deletedAtMs =
    typeof raw.deletedAtMs === "number" && Number.isFinite(raw.deletedAtMs) && raw.deletedAtMs > 0
      ? Math.floor(raw.deletedAtMs)
      : undefined;
  if (!title && !deletedAtMs) return null;
  const createdAtMs =
    typeof raw.createdAtMs === "number" && Number.isFinite(raw.createdAtMs) && raw.createdAtMs > 0
      ? Math.floor(raw.createdAtMs)
      : nowMs;
  const updatedAtMs =
    typeof raw.updatedAtMs === "number" && Number.isFinite(raw.updatedAtMs) && raw.updatedAtMs > 0
      ? Math.floor(raw.updatedAtMs)
      : createdAtMs;
  const url = String(raw.url || "").trim().slice(0, 500) || undefined;
  const notes = String(raw.notes || "").trim().slice(0, 4000) || undefined;
  return {
    id,
    title: title || "(已删除)",
    category: normalizeSecretCategory(raw.category),
    username: String(raw.username || "").trim().slice(0, 240),
    password: String(raw.password || "").slice(0, 512),
    ...(url ? { url } : {}),
    ...(notes ? { notes } : {}),
    tags: normalizeTags(raw.tags),
    pinned: Boolean(raw.pinned),
    createdAtMs,
    updatedAtMs,
    ...(deletedAtMs ? { deletedAtMs } : {}),
  };
}

/**
 * Encrypted-at-rest Personal Password Vault (`~/.one_more_step/personal_vault/secrets.enc.json`).
 * Strictly local-first, AES-256-GCM whole-file encrypted, never exposed to LLM context or AI tools.
 */
export class PersonalVaultStore {
  public readonly vaultDir: string;
  public readonly secretsPath: string;
  private readonly keyPath: string;
  private cachedItems: Map<string, SecretVaultItem> | null = null;

  constructor(omsHomeDir: string) {
    this.vaultDir = path.join(omsHomeDir, "personal_vault");
    this.secretsPath = path.join(this.vaultDir, "secrets.enc.json");
    this.keyPath = path.join(this.vaultDir, "vault.key");
    fs.mkdirSync(this.vaultDir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(this.vaultDir, 0o700);
    } catch {}
  }

  private loadOrCreateKey(): Buffer {
    if (fs.existsSync(this.keyPath)) {
      const hex = fs.readFileSync(this.keyPath, "utf8").trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, "hex");
      }
    }
    const key = crypto.randomBytes(32);
    writeAtomicSecureFile(this.keyPath, key.toString("hex") + "\n");
    return key;
  }

  private encryptItems(items: SecretVaultItem[]): string {
    const key = this.loadOrCreateKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const plain = Buffer.from(JSON.stringify({ v: 1, items }), "utf8");
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const env: EncryptedVaultEnvelopeV1 = {
      v: 1,
      alg: "aes-256-gcm",
      ivHex: iv.toString("hex"),
      tagHex: tag.toString("hex"),
      ciphertextB64: enc.toString("base64"),
    };
    return JSON.stringify(env, null, 2) + "\n";
  }

  private decryptItems(raw: string): SecretVaultItem[] {
    try {
      const env = JSON.parse(raw) as EncryptedVaultEnvelopeV1;
      if (env?.v !== 1 || env.alg !== "aes-256-gcm") return [];
      const key = this.loadOrCreateKey();
      const iv = Buffer.from(env.ivHex, "hex");
      const tag = Buffer.from(env.tagHex, "hex");
      const ct = Buffer.from(env.ciphertextB64, "base64");
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
      const parsed = JSON.parse(plain) as { items?: Partial<SecretVaultItem>[] };
      if (!Array.isArray(parsed?.items)) return [];
      const out: SecretVaultItem[] = [];
      for (const row of parsed.items) {
        const clean = sanitizeSecretItem(row);
        if (clean) out.push(clean);
      }
      return out;
    } catch {
      return [];
    }
  }

  private loadMap(): Map<string, SecretVaultItem> {
    if (this.cachedItems) return this.cachedItems;
    const map = new Map<string, SecretVaultItem>();
    if (fs.existsSync(this.secretsPath)) {
      const raw = fs.readFileSync(this.secretsPath, "utf8");
      for (const item of this.decryptItems(raw)) {
        map.set(item.id, item);
      }
    }
    this.cachedItems = map;
    return map;
  }

  private persistMap(map: Map<string, SecretVaultItem>): void {
    const now = Date.now();
    const arr: SecretVaultItem[] = [];
    for (const [id, item] of map.entries()) {
      if (item.deletedAtMs && now - item.deletedAtMs > TOMBSTONE_TTL_MS) {
        map.delete(id);
        continue;
      }
      arr.push(item);
    }
    writeAtomicSecureFile(this.secretsPath, this.encryptItems(arr));
    this.cachedItems = map;
  }

  public listItems(opts: {
    query?: string;
    category?: string;
    includeDeleted?: boolean;
  } = {}): SecretVaultItem[] {
    const map = this.loadMap();
    const q = String(opts.query || "").trim().toLowerCase();
    const cat = String(opts.category || "all").trim().toLowerCase();
    const includeDeleted = Boolean(opts.includeDeleted);

    const rows = Array.from(map.values()).filter((item) => {
      if (!includeDeleted && item.deletedAtMs) return false;
      if (cat && cat !== "all" && item.category !== cat) return false;
      if (q) {
        const hay = [
          item.title,
          item.username,
          item.url,
          item.notes,
          item.category,
          ...(item.tags || []),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    rows.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (b.updatedAtMs !== a.updatedAtMs) return b.updatedAtMs - a.updatedAtMs;
      return a.title.localeCompare(b.title, "zh-CN");
    });
    return rows.map((x) => ({ ...x, tags: [...x.tags] }));
  }

  public getItem(id: string): SecretVaultItem | undefined {
    const item = this.loadMap().get(id);
    if (!item || item.deletedAtMs) return undefined;
    return { ...item, tags: [...item.tags] };
  }

  public upsertItem(input: UpsertSecretVaultInput): SecretVaultItem {
    const title = String(input.title || "").trim();
    if (!title) throw new Error("名称不能为空");
    const password = String(input.password ?? "");
    if (!password) throw new Error("密码不能为空");

    const map = this.loadMap();
    const now = Date.now();
    const id = String(input.id || "").trim() || generateUuidV7();
    const existing = map.get(id);
    const url = String(input.url || "").trim().slice(0, 500) || undefined;
    const notes = String(input.notes || "").trim().slice(0, 4000) || undefined;

    const saved: SecretVaultItem = {
      id,
      title: title.slice(0, 120),
      category: normalizeSecretCategory(input.category ?? existing?.category),
      username: String(input.username ?? existing?.username ?? "").trim().slice(0, 240),
      password: password.slice(0, 512),
      ...(url ? { url } : {}),
      ...(notes ? { notes } : {}),
      tags: input.tags !== undefined ? normalizeTags(input.tags) : existing?.tags ?? [],
      pinned: input.pinned !== undefined ? Boolean(input.pinned) : Boolean(existing?.pinned),
      createdAtMs: existing?.createdAtMs ?? now,
      updatedAtMs: Math.max(now, (existing?.updatedAtMs ?? 0) + 1),
    };

    map.set(id, saved);
    this.persistMap(map);
    return { ...saved, tags: [...saved.tags] };
  }

  public deleteItem(id: string): boolean {
    const map = this.loadMap();
    const existing = map.get(id);
    if (!existing || existing.deletedAtMs) return false;
    const now = Math.max(Date.now(), existing.updatedAtMs + 1);
    map.set(id, {
      ...existing,
      password: "",
      notes: undefined,
      updatedAtMs: now,
      deletedAtMs: now,
    });
    this.persistMap(map);
    return true;
  }

  public syncMerge(incomingItems: SecretVaultItem[]): VaultSecretsSyncResult {
    const map = this.loadMap();
    const now = Date.now();
    let changed = false;
    let mergedCount = 0;

    for (const raw of Array.isArray(incomingItems) ? incomingItems : []) {
      const clean = sanitizeSecretItem(raw, now);
      if (!clean) continue;
      if (clean.deletedAtMs && now - clean.deletedAtMs > TOMBSTONE_TTL_MS) continue;
      const existing = map.get(clean.id);
      if (!existing) {
        map.set(clean.id, clean);
        changed = true;
        mergedCount += 1;
      } else if (
        clean.updatedAtMs > existing.updatedAtMs ||
        (clean.updatedAtMs === existing.updatedAtMs && Boolean(clean.deletedAtMs) && !existing.deletedAtMs)
      ) {
        map.set(clean.id, clean);
        changed = true;
        mergedCount += 1;
      }
    }

    if (changed) {
      this.persistMap(map);
    }

    const all = Array.from(map.values())
      .filter((item) => !item.deletedAtMs || now - item.deletedAtMs <= TOMBSTONE_TTL_MS)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);

    return {
      ok: true,
      items: all.map((x) => ({ ...x, tags: [...x.tags] })),
      mergedCount,
      serverTimeMs: now,
    };
  }

  public static generateStrongPassword(opts: { length?: number; symbols?: boolean } = {}): string {
    const len = Math.max(8, Math.min(64, Math.floor(opts.length ?? 16)));
    const useSymbols = opts.symbols !== false;
    const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    const lower = "abcdefghijkmnopqrstuvwxyz";
    const digits = "23456789";
    const symbols = "!@#$%^&*-_=+?";
    const pools = useSymbols ? [upper, lower, digits, symbols] : [upper, lower, digits];
    const allChars = pools.join("");

    const chars: string[] = [];
    for (const pool of pools) {
      chars.push(pool[crypto.randomInt(pool.length)]!);
    }
    while (chars.length < len) {
      chars.push(allChars[crypto.randomInt(allChars.length)]!);
    }
    // Fisher-Yates shuffle with CSPRNG
    for (let i = chars.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      const tmp = chars[i]!;
      chars[i] = chars[j]!;
      chars[j] = tmp;
    }
    return chars.join("");
  }
}
