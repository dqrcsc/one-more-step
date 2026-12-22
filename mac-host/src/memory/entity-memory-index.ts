import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { EntityEdgePreview, EntityMemoryItem, SecretaryCommitmentItem } from "@oms/shared-protocol";
import { extractSearchTokens, segmentTextForFts } from "./mobile-memory-mirror.js";

export type EntityType = "person" | "project" | "topic" | "organization";
export type EntityEdgeRelation =
  | "sent_mail"
  | "attended_meeting"
  | "owns_project"
  | "mentioned_in_vault"
  | "has_commitment";

export type TextEmbedder = (text: string) => Promise<Float32Array | null>;

export interface EntityIngestionSources {
  mails?: Array<{
    id: string;
    fromName?: string;
    fromEmail: string;
    subject: string;
    oneLineSummary?: string;
    dateMs: number;
    category?: string;
  }>;
  meetings?: Array<{
    id: string;
    title: string;
    organizer?: string;
    attendees?: string[];
    startTime?: string;
  }>;
  projects?: Array<{
    projectPath?: string;
    displayName: string;
    lastActiveAtMs?: number;
    recentTitle?: string;
  }>;
  commitments?: SecretaryCommitmentItem[];
  vaultNotes?: Array<{
    title: string;
    relPath: string;
    snippet?: string;
    mtimeMs?: number;
  }>;
  profileMemories?: Array<{
    text: string;
    dimension?: string;
  }>;
  nowMs?: number;
}

export interface HybridEntityHit {
  entity: EntityMemoryItem;
  score: number;
  matchSource: "alias" | "fts" | "vector" | "hybrid";
  evidence: EntityEdgePreview[];
}

interface SqlEntityRow {
  entity_id: string;
  type: string;
  canonical_name: string;
  aliases_json: string;
  summary: string;
  last_seen_ms: number;
  created_at_ms: number;
  weight: number;
}

interface SqlEdgeRow {
  from_id: string;
  to_id: string;
  relation: string;
  evidence_ref: string;
  evidence_snippet: string;
  weight: number;
  updated_at_ms: number;
  target_name?: string;
}

function stableEntityId(type: EntityType, canonicalName: string): string {
  const norm = canonicalName
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
  const h = crypto.createHash("sha1").update(`${type}:${norm || canonicalName}`).digest("hex").slice(0, 12);
  return `ent_${type.slice(0, 3)}_${h}`;
}

function parseAliasesJson(raw: string): string[] {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map((x) => String(x || "").trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function mergeAliases(a: string[], b: string[], canonical: string): string[] {
  const seen = new Set<string>([canonical.toLowerCase()]);
  const out: string[] = [];
  for (const raw of [...a, ...b]) {
    const clean = String(raw || "").trim().slice(0, 64);
    if (!clean || clean.length < 1) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 16) break;
  }
  return out;
}

/**
 * Generates automatic Chinese colloquial person aliases (e.g. "王明" -> "老王", "王总")
 * so queries like "老王上周那件事" resolve reliably without manual setup.
 */
function inferColloquialPersonAliases(canonicalName: string, email?: string): string[] {
  const aliases: string[] = [];
  const clean = canonicalName.trim();
  if (/^[\u4e00-\u9fff]{2,4}$/.test(clean)) {
    const surname = clean[0]!;
    aliases.push(`老${surname}`, `${surname}总`, `${surname}老师`, `小${surname}`);
  }
  if (email && email.includes("@")) {
    aliases.push(email.trim().toLowerCase());
    const localPart = email.split("@")[0]?.trim().toLowerCase();
    if (localPart && localPart.length >= 2) aliases.push(localPart);
  }
  return aliases;
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const av = a[i]!;
    const bv = b[i]!;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function float32ToBuffer(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
}

function bufferToFloat32(buf: Uint8Array): Float32Array {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}

/**
 * v5.2 Personal Entity Relationship Graph & Hybrid Semantic Memory Index.
 * Backed by local SQLite (`~/.one_more_step/chat/entity_memory.sqlite`) with zero external dependencies:
 * - `entities` + `entity_edges` (person / project / topic / organization + 1-hop cross-channel evidence)
 * - `entities_fts` (SQLite FTS5 with Chinese Intl.Segmenter tokenization)
 * - `entity_embeddings` (optional incremental cosine-similarity BLOB cache; 100% offline-safe fallback)
 */
export class EntityMemoryIndex {
  public readonly dbPath: string;
  private readonly db: Database;

  constructor(omsHomeDir: string) {
    const chatDir = path.join(path.resolve(omsHomeDir), "chat");
    fs.mkdirSync(chatDir, { recursive: true, mode: 0o700 });
    this.dbPath = path.join(chatDir, "entity_memory.sqlite");
    this.db = new Database(this.dbPath, { create: true });
    try {
      fs.chmodSync(this.dbPath, 0o600);
    } catch {}
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS entities (
        entity_id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        canonical_name TEXT NOT NULL,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        summary TEXT NOT NULL DEFAULT '',
        last_seen_ms INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL,
        weight REAL NOT NULL DEFAULT 1.0
      );
      CREATE INDEX IF NOT EXISTS idx_entities_type_seen ON entities(type, last_seen_ms DESC);
      CREATE TABLE IF NOT EXISTS entity_edges (
        from_id TEXT NOT NULL,
        to_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        evidence_ref TEXT NOT NULL,
        evidence_snippet TEXT NOT NULL DEFAULT '',
        weight REAL NOT NULL DEFAULT 1.0,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (from_id, to_id, relation, evidence_ref)
      );
      CREATE INDEX IF NOT EXISTS idx_edges_from ON entity_edges(from_id, weight DESC, updated_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_edges_to ON entity_edges(to_id, updated_at_ms DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS entities_fts USING fts5(
        entity_id UNINDEXED,
        canonical_name,
        aliases_text,
        summary
      );
      CREATE TABLE IF NOT EXISTS entity_embeddings (
        entity_id TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        dims INTEGER NOT NULL,
        vector_blob BLOB NOT NULL,
        text_hash TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
    `);
  }

  public close(): void {
    try {
      this.db.close();
    } catch {}
  }

  private refreshEntityFts(row: {
    entityId: string;
    canonicalName: string;
    aliases: string[];
    summary: string;
  }): void {
    this.db.query(`DELETE FROM entities_fts WHERE entity_id = $id`).run({ $id: row.entityId });
    this.db
      .query(
        `INSERT INTO entities_fts (entity_id, canonical_name, aliases_text, summary)
         VALUES ($id, $name, $aliases, $summary)`
      )
      .run({
        $id: row.entityId,
        $name: `${row.canonicalName} ${segmentTextForFts(row.canonicalName)}`.trim(),
        $aliases: `${row.aliases.join(" ")} ${segmentTextForFts(row.aliases.join(" "))}`.trim(),
        $summary: `${row.summary} ${segmentTextForFts(row.summary)}`.trim(),
      });
  }

  public upsertEntity(input: {
    entityId?: string;
    type: EntityType;
    canonicalName: string;
    aliases?: string[];
    summary?: string;
    lastSeenMs?: number;
    weightDelta?: number;
  }): string {
    const canonicalName = String(input.canonicalName || "").trim().slice(0, 80);
    if (!canonicalName) return "";
    const nowMs = input.lastSeenMs ?? Date.now();
    const entityId = input.entityId?.trim() || stableEntityId(input.type, canonicalName);

    const existing = this.db
      .query(
        `SELECT entity_id, type, canonical_name, aliases_json, summary, last_seen_ms, created_at_ms, weight
         FROM entities WHERE entity_id = $id LIMIT 1`
      )
      .get({ $id: entityId }) as SqlEntityRow | null;

    const mergedAliases = mergeAliases(
      existing ? parseAliasesJson(existing.aliases_json) : [],
      input.aliases || [],
      canonicalName
    );
    const nextSummary =
      input.summary && input.summary.trim()
        ? input.summary.trim().slice(0, 260)
        : existing?.summary || "";
    const nextLastSeen = Math.max(existing?.last_seen_ms || 0, nowMs);
    const nextWeight = Math.min(20, Number(((existing?.weight || 1.0) + (input.weightDelta || 0)).toFixed(2)));

    this.db
      .query(
        `INSERT INTO entities (entity_id, type, canonical_name, aliases_json, summary, last_seen_ms, created_at_ms, weight)
         VALUES ($id, $type, $name, $aliasesJson, $summary, $lastSeen, $created, $weight)
         ON CONFLICT(entity_id) DO UPDATE SET
           aliases_json = excluded.aliases_json,
           summary = CASE WHEN excluded.summary != '' THEN excluded.summary ELSE entities.summary END,
           last_seen_ms = MAX(entities.last_seen_ms, excluded.last_seen_ms),
           weight = excluded.weight`
      )
      .run({
        $id: entityId,
        $type: input.type,
        $name: existing?.canonical_name || canonicalName,
        $aliasesJson: JSON.stringify(mergedAliases),
        $summary: nextSummary,
        $lastSeen: nextLastSeen,
        $created: existing?.created_at_ms || nowMs,
        $weight: nextWeight,
      });

    this.refreshEntityFts({
      entityId,
      canonicalName: existing?.canonical_name || canonicalName,
      aliases: mergedAliases,
      summary: nextSummary,
    });
    return entityId;
  }

  public upsertEdge(input: {
    fromId: string;
    toId: string;
    relation: EntityEdgeRelation;
    evidenceRef: string;
    evidenceSnippet?: string;
    weight?: number;
    updatedAtMs?: number;
  }): void {
    if (!input.fromId || !input.toId || !input.evidenceRef) return;
    const nowMs = input.updatedAtMs ?? Date.now();
    this.db
      .query(
        `INSERT INTO entity_edges (from_id, to_id, relation, evidence_ref, evidence_snippet, weight, updated_at_ms)
         VALUES ($fromId, $toId, $rel, $ref, $snippet, $weight, $updatedAtMs)
         ON CONFLICT(from_id, to_id, relation, evidence_ref) DO UPDATE SET
           evidence_snippet = CASE WHEN excluded.evidence_snippet != '' THEN excluded.evidence_snippet ELSE entity_edges.evidence_snippet END,
           weight = MAX(entity_edges.weight, excluded.weight),
           updated_at_ms = MAX(entity_edges.updated_at_ms, excluded.updated_at_ms)`
      )
      .run({
        $fromId: input.fromId,
        $toId: input.toId,
        $rel: input.relation,
        $ref: input.evidenceRef.slice(0, 140),
        $snippet: String(input.evidenceSnippet || "").trim().slice(0, 180),
        $weight: input.weight ?? 1.0,
        $updatedAtMs: nowMs,
      });
  }

  /**
   * Deterministic zero-LLM ingestion across mails, meetings, Mac projects, commitments, Vault notes & profile memories.
   */
  public syncFromSources(sources: EntityIngestionSources): { entitiesCount: number; edgesCount: number } {
    const nowMs = sources.nowMs ?? Date.now();

    const tx = this.db.transaction(() => {
      // 1. Profile memories (e.g. "老王是产品总监王明" or people/projects hints)
      for (const mem of sources.profileMemories || []) {
        const text = String(mem.text || "").trim();
        if (!text) continue;
        // Pattern: "老X是...X明" or "X总叫X明"
        const aliasMatch = /(老[\u4e00-\u9fff]|[\u4e00-\u9fff]总|小[\u4e00-\u9fff]).{0,10}?(?:是|叫|即|就是)[^\u4e00-\u9fff]*([\u4e00-\u9fff]{2,4})/.exec(text);
        if (aliasMatch) {
          const alias = aliasMatch[1]!;
          const canonical = aliasMatch[2]!;
          this.upsertEntity({
            type: "person",
            canonicalName: canonical,
            aliases: [alias, ...inferColloquialPersonAliases(canonical)],
            summary: text.slice(0, 160),
            lastSeenMs: nowMs,
            weightDelta: 0.4,
          });
        }
      }

      // 2. Projects
      const projectIds: Array<{ id: string; name: string }> = [];
      for (const proj of sources.projects || []) {
        const name = String(proj.displayName || "").trim();
        if (!name || name.length < 2) continue;
        const base = proj.projectPath ? path.basename(proj.projectPath) : "";
        const id = this.upsertEntity({
          type: "project",
          canonicalName: name,
          aliases: base && base !== name ? [base] : [],
          summary: proj.recentTitle ? `近期工作：${proj.recentTitle}` : proj.projectPath || name,
          lastSeenMs: proj.lastActiveAtMs || nowMs,
          weightDelta: 0.2,
        });
        if (id) {
          projectIds.push({ id, name });
          if (proj.recentTitle) {
            this.upsertEdge({
              fromId: id,
              toId: id,
              relation: "owns_project",
              evidenceRef: `proj:${base || name}`,
              evidenceSnippet: `Mac 项目近期任务：${proj.recentTitle}`,
              weight: 1.2,
              updatedAtMs: proj.lastActiveAtMs || nowMs,
            });
          }
        }
      }

      // 3. Mails (skip noise)
      for (const m of (sources.mails || []).slice(0, 80)) {
        if (m.category === "noise") continue;
        const email = String(m.fromEmail || "").trim().toLowerCase();
        if (/(no[-_.]?reply|donotreply|mailer-daemon|notification)/i.test(email)) continue;
        const personName = String(m.fromName || "").trim() || email.split("@")[0] || email;
        if (!personName) continue;
        const personId = this.upsertEntity({
          type: "person",
          canonicalName: personName,
          aliases: inferColloquialPersonAliases(personName, email),
          summary: `最近邮件：${m.subject.slice(0, 60)}`,
          lastSeenMs: m.dateMs || nowMs,
          weightDelta: 0.25,
        });
        const topicId = this.upsertEntity({
          type: "topic",
          canonicalName: m.subject.slice(0, 48),
          summary: (m.oneLineSummary || m.subject).slice(0, 160),
          lastSeenMs: m.dateMs || nowMs,
        });
        if (personId && topicId) {
          this.upsertEdge({
            fromId: personId,
            toId: topicId,
            relation: "sent_mail",
            evidenceRef: `mail:${m.id}`,
            evidenceSnippet: `邮件「${m.subject.slice(0, 44)}」：${(m.oneLineSummary || "").slice(0, 80)}`,
            weight: m.category === "urgent" ? 1.8 : 1.2,
            updatedAtMs: m.dateMs || nowMs,
          });
        }
      }

      // 4. Meetings
      for (const ev of (sources.meetings || []).slice(0, 40)) {
        const title = String(ev.title || "").trim();
        if (!title) continue;
        const ts = ev.startTime ? Date.parse(ev.startTime) || nowMs : nowMs;
        const topicId = this.upsertEntity({
          type: "topic",
          canonicalName: title.slice(0, 48),
          summary: `钉钉会议 (${ev.startTime ? ev.startTime.slice(0, 16) : "近期"})`,
          lastSeenMs: ts,
        });
        const people = new Set<string>();
        if (ev.organizer?.trim()) people.add(ev.organizer.trim());
        for (const a of ev.attendees || []) {
          if (String(a || "").trim()) people.add(String(a).trim());
        }
        for (const pName of people) {
          const pId = this.upsertEntity({
            type: "person",
            canonicalName: pName,
            aliases: inferColloquialPersonAliases(pName),
            summary: `参会：${title.slice(0, 48)}`,
            lastSeenMs: ts,
            weightDelta: 0.2,
          });
          if (pId && topicId) {
            this.upsertEdge({
              fromId: pId,
              toId: topicId,
              relation: "attended_meeting",
              evidenceRef: `meeting:${ev.id || title.slice(0, 32)}`,
              evidenceSnippet: `会议「${title}」${ev.startTime ? ` (${ev.startTime.slice(0, 16)})` : ""}`,
              weight: 1.3,
              updatedAtMs: ts,
            });
          }
        }
      }

      // 5. Vault notes
      const allKnownRows = this.db
        .query(`SELECT entity_id, canonical_name, aliases_json FROM entities`)
        .all() as Array<{ entity_id: string; canonical_name: string; aliases_json: string }>;

      for (const note of (sources.vaultNotes || []).slice(0, 60)) {
        const title = String(note.title || "").trim();
        if (!title) continue;
        const noteId = this.upsertEntity({
          type: "topic",
          canonicalName: title.slice(0, 48),
          summary: (note.snippet || `知识库笔记 ${note.relPath}`).slice(0, 160),
          lastSeenMs: note.mtimeMs || nowMs,
        });
        const hay = `${title} ${note.snippet || ""}`.toLowerCase();
        for (const ent of allKnownRows) {
          if (ent.entity_id === noteId) continue;
          const names = [ent.canonical_name, ...parseAliasesJson(ent.aliases_json)].filter((x) => x.length >= 2);
          if (names.some((n) => hay.includes(n.toLowerCase()))) {
            this.upsertEdge({
              fromId: ent.entity_id,
              toId: noteId,
              relation: "mentioned_in_vault",
              evidenceRef: `vault:${note.relPath}`,
              evidenceSnippet: `Vault《${title}》(${note.relPath})`,
              weight: 1.1,
              updatedAtMs: note.mtimeMs || nowMs,
            });
          }
        }
      }

      // 6. Open commitments linked to any matching known person/project/topic
      const knownAfterNotes = this.db
        .query(`SELECT entity_id, canonical_name, aliases_json FROM entities`)
        .all() as Array<{ entity_id: string; canonical_name: string; aliases_json: string }>;

      for (const cmt of (sources.commitments || []).slice(0, 50)) {
        if (cmt.status === "done") continue;
        const hay = `${cmt.title} ${cmt.dueHint || ""} ${cmt.source || ""}`.toLowerCase();
        for (const ent of knownAfterNotes) {
          const names = [ent.canonical_name, ...parseAliasesJson(ent.aliases_json)].filter((x) => x.length >= 2);
          if (names.some((n) => hay.includes(n.toLowerCase()))) {
            this.upsertEdge({
              fromId: ent.entity_id,
              toId: ent.entity_id,
              relation: "has_commitment",
              evidenceRef: `commitment:${cmt.id}`,
              evidenceSnippet: `待办承诺：${cmt.title}${cmt.dueHint ? ` (${cmt.dueHint})` : ""}`,
              weight: 1.6,
              updatedAtMs: cmt.updatedAtMs || nowMs,
            });
          }
        }
      }
    });

    tx();
    const entCount = (this.db.query(`SELECT COUNT(*) as c FROM entities`).get() as { c: number }).c;
    const edgeCount = (this.db.query(`SELECT COUNT(*) as c FROM entity_edges`).get() as { c: number }).c;
    return { entitiesCount: entCount, edgesCount: edgeCount };
  }

  public async indexEntityEmbeddings(
    embedder: TextEmbedder,
    opts?: { modelName?: string; limit?: number }
  ): Promise<number> {
    const model = opts?.modelName || "custom-embed";
    const limit = Math.max(1, Math.min(60, opts?.limit ?? 24));
    const rows = this.db
      .query(
        `SELECT entity_id, canonical_name, aliases_json, summary FROM entities
         ORDER BY last_seen_ms DESC LIMIT $limit`
      )
      .all({ $limit: limit }) as SqlEntityRow[];

    let indexed = 0;
    for (const r of rows) {
      const aliases = parseAliasesJson(r.aliases_json);
      const doc = `${r.canonical_name} ${aliases.join(" ")} ${r.summary}`.trim();
      const textHash = crypto.createHash("sha1").update(doc).digest("hex").slice(0, 16);
      const cached = this.db
        .query(`SELECT text_hash FROM entity_embeddings WHERE entity_id = $id LIMIT 1`)
        .get({ $id: r.entity_id }) as { text_hash: string } | null;
      if (cached && cached.text_hash === textHash) continue;

      const vec = await embedder(doc).catch(() => null);
      if (!vec || vec.length === 0) continue;

      this.db
        .query(
          `INSERT INTO entity_embeddings (entity_id, model, dims, vector_blob, text_hash, updated_at_ms)
           VALUES ($id, $model, $dims, $blob, $hash, $now)
           ON CONFLICT(entity_id) DO UPDATE SET
             model = excluded.model,
             dims = excluded.dims,
             vector_blob = excluded.vector_blob,
             text_hash = excluded.text_hash,
             updated_at_ms = excluded.updated_at_ms`
        )
        .run({
          $id: r.entity_id,
          $model: model,
          $dims: vec.length,
          $blob: float32ToBuffer(vec),
          $hash: textHash,
          $now: Date.now(),
        });
      indexed += 1;
    }
    return indexed;
  }

  private getEdgesForEntity(entityId: string, limit = 6): EntityEdgePreview[] {
    const rows = this.db
      .query(
        `SELECT e.from_id, e.to_id, e.relation, e.evidence_ref, e.evidence_snippet, e.weight, e.updated_at_ms,
                t.canonical_name as target_name
         FROM entity_edges e
         LEFT JOIN entities t ON t.entity_id = CASE WHEN e.from_id = $id THEN e.to_id ELSE e.from_id END
         WHERE e.from_id = $id OR e.to_id = $id
         ORDER BY e.weight DESC, e.updated_at_ms DESC
         LIMIT $limit`
      )
      .all({ $id: entityId, $limit: limit }) as SqlEdgeRow[];

    return rows.map((r) => ({
      relation: r.relation,
      targetName: r.target_name || "",
      evidenceRef: r.evidence_ref,
      snippet: r.evidence_snippet || r.evidence_ref,
      weight: Number(r.weight) || 1,
      updatedAtMs: Number(r.updated_at_ms) || 0,
    }));
  }

  private hydrateEntity(row: SqlEntityRow, edgeLimit = 5): EntityMemoryItem {
    const edges = this.getEdgesForEntity(row.entity_id, edgeLimit);
    const totalEdges = (
      this.db
        .query(`SELECT COUNT(*) as c FROM entity_edges WHERE from_id = $id OR to_id = $id`)
        .get({ $id: row.entity_id }) as { c: number }
    ).c;
    return {
      entityId: row.entity_id,
      type: (row.type as EntityType) || "topic",
      canonicalName: row.canonical_name,
      aliases: parseAliasesJson(row.aliases_json),
      summary: row.summary,
      lastSeenMs: Number(row.last_seen_ms) || 0,
      edgeCount: totalEdges,
      topEdges: edges,
    };
  }

  public listEntities(opts?: { type?: EntityType; query?: string; limit?: number }): EntityMemoryItem[] {
    const limit = Math.max(1, Math.min(100, opts?.limit ?? 30));
    const where: string[] = [];
    const params: Record<string, any> = { $limit: limit };
    if (opts?.type) {
      where.push("type = $type");
      params.$type = opts.type;
    }
    if (opts?.query?.trim()) {
      where.push("(lower(canonical_name) LIKE $q OR lower(aliases_json) LIKE $q OR lower(summary) LIKE $q)");
      params.$q = `%${opts.query.trim().toLowerCase()}%`;
    }
    const sql = `SELECT entity_id, type, canonical_name, aliases_json, summary, last_seen_ms, created_at_ms, weight
                 FROM entities
                 ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
                 ORDER BY CASE type WHEN 'person' THEN 0 WHEN 'project' THEN 1 ELSE 2 END ASC,
                          weight DESC, last_seen_ms DESC
                 LIMIT $limit`;
    const rows = this.db.query(sql).all(params) as SqlEntityRow[];
    return rows.map((r) => this.hydrateEntity(r, 4));
  }

  /**
   * Hybrid cross-channel retrieval:
   * 1. Alias & exact entity resolution (e.g. "老王上周那件事" -> person "王明" + all 1-hop evidence)
   * 2. Segmented SQLite FTS5 BM25 recall
   * 3. Optional local Float32 cosine-similarity vector recall (auto-degrades cleanly offline)
   */
  public async hybridSearch(
    query: string,
    opts?: { limit?: number; embedder?: TextEmbedder }
  ): Promise<HybridEntityHit[]> {
    const cleanQuery = String(query || "").trim();
    if (!cleanQuery) return [];
    const limit = Math.max(1, Math.min(12, opts?.limit ?? 6));
    const qLower = cleanQuery.toLowerCase();
    const tokens = extractSearchTokens(cleanQuery);

    const scoreMap = new Map<
      string,
      { score: number; sources: Set<"alias" | "fts" | "vector"> }
    >();
    const addScore = (entityId: string, delta: number, src: "alias" | "fts" | "vector") => {
      const cur = scoreMap.get(entityId) || { score: 0, sources: new Set() };
      cur.score += delta;
      cur.sources.add(src);
      scoreMap.set(entityId, cur);
    };

    // 1. Direct alias & canonical name resolution (works even inside long natural-language sentences!)
    const allRows = this.db
      .query(`SELECT entity_id, type, canonical_name, aliases_json, summary, last_seen_ms, created_at_ms, weight FROM entities`)
      .all() as SqlEntityRow[];
    const rowById = new Map<string, SqlEntityRow>();
    for (const r of allRows) {
      rowById.set(r.entity_id, r);
      const canonicalLower = r.canonical_name.toLowerCase();
      const aliases = parseAliasesJson(r.aliases_json);
      if (canonicalLower.length >= 2 && (qLower.includes(canonicalLower) || canonicalLower.includes(qLower))) {
        addScore(r.entity_id, 4.0 + Math.min(1.5, r.weight * 0.2), "alias");
      } else {
        for (const al of aliases) {
          const alLow = al.toLowerCase();
          if (alLow.length >= 2 && (qLower.includes(alLow) || alLow === qLower)) {
            addScore(r.entity_id, 3.6 + Math.min(1.2, r.weight * 0.2), "alias");
            break;
          }
        }
      }
    }

    // 2. SQLite FTS5 BM25 search
    if (tokens.length > 0) {
      const matchExpr = tokens
        .slice(0, 6)
        .map((t) => `"${t.replace(/"/g, "")}"`)
        .join(" OR ");
      try {
        const ftsRows = this.db
          .query(
            `SELECT entity_id, bm25(entities_fts) AS rank
             FROM entities_fts
             WHERE entities_fts MATCH $match
             ORDER BY rank ASC
             LIMIT 16`
          )
          .all({ $match: matchExpr }) as Array<{ entity_id: string; rank: number }>;
        for (const fr of ftsRows) {
          const normScore = 2.0 / (1 + Math.max(0, Math.abs(Number(fr.rank) || 0)));
          addScore(fr.entity_id, normScore, "fts");
        }
      } catch {}
    }

    // 3. Optional local vector cosine similarity
    if (opts?.embedder) {
      const qVec = await opts.embedder(cleanQuery).catch(() => null);
      if (qVec && qVec.length > 0) {
        const embRows = this.db
          .query(`SELECT entity_id, dims, vector_blob FROM entity_embeddings`)
          .all() as Array<{ entity_id: string; dims: number; vector_blob: Uint8Array }>;
        for (const er of embRows) {
          if (er.dims !== qVec.length || !er.vector_blob) continue;
          const vec = bufferToFloat32(er.vector_blob);
          const sim = cosineSimilarity(qVec, vec);
          if (sim >= 0.45) {
            addScore(er.entity_id, sim * 3.2, "vector");
          }
        }
      }
    }

    const ranked = Array.from(scoreMap.entries())
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, limit);

    const out: HybridEntityHit[] = [];
    for (const [id, meta] of ranked) {
      const row = rowById.get(id);
      if (!row) continue;
      const entity = this.hydrateEntity(row, 8);
      const matchSource: HybridEntityHit["matchSource"] =
        meta.sources.size > 1
          ? "hybrid"
          : meta.sources.has("alias")
            ? "alias"
            : meta.sources.has("vector")
              ? "vector"
              : "fts";
      out.push({
        entity,
        score: Number(meta.score.toFixed(3)),
        matchSource,
        evidence: entity.topEdges,
      });
    }
    return out;
  }

  public addEntityAlias(entityId: string, alias: string): EntityMemoryItem | null {
    const cleanAlias = String(alias || "").trim().slice(0, 64);
    if (!cleanAlias) return null;
    const row = this.db
      .query(
        `SELECT entity_id, type, canonical_name, aliases_json, summary, last_seen_ms, created_at_ms, weight
         FROM entities WHERE entity_id = $id LIMIT 1`
      )
      .get({ $id: entityId }) as SqlEntityRow | null;
    if (!row) return null;
    const merged = mergeAliases(parseAliasesJson(row.aliases_json), [cleanAlias], row.canonical_name);
    this.db
      .query(`UPDATE entities SET aliases_json = $aliases WHERE entity_id = $id`)
      .run({ $id: entityId, $aliases: JSON.stringify(merged) });
    this.refreshEntityFts({
      entityId,
      canonicalName: row.canonical_name,
      aliases: merged,
      summary: row.summary,
    });
    return this.hydrateEntity({ ...row, aliases_json: JSON.stringify(merged) }, 6);
  }

  public mergeEntities(sourceId: string, targetId: string): EntityMemoryItem | null {
    if (!sourceId || !targetId || sourceId === targetId) return null;
    const src = this.db
      .query(`SELECT * FROM entities WHERE entity_id = $id LIMIT 1`)
      .get({ $id: sourceId }) as SqlEntityRow | null;
    const dst = this.db
      .query(`SELECT * FROM entities WHERE entity_id = $id LIMIT 1`)
      .get({ $id: targetId }) as SqlEntityRow | null;
    if (!src || !dst) return null;

    const mergedAliases = mergeAliases(
      parseAliasesJson(dst.aliases_json),
      [src.canonical_name, ...parseAliasesJson(src.aliases_json)],
      dst.canonical_name
    );
    const tx = this.db.transaction(() => {
      this.db
        .query(`UPDATE entities SET aliases_json = $aliases, last_seen_ms = MAX(last_seen_ms, $seen), weight = weight + $w WHERE entity_id = $dst`)
        .run({ $aliases: JSON.stringify(mergedAliases), $seen: src.last_seen_ms, $w: src.weight * 0.5, $dst: targetId });
      // Repoint edges safely with INSERT OR IGNORE then delete source edges
      const srcEdges = this.db
        .query(`SELECT * FROM entity_edges WHERE from_id = $src OR to_id = $src`)
        .all({ $src: sourceId }) as SqlEdgeRow[];
      for (const e of srcEdges) {
        const nextFrom = e.from_id === sourceId ? targetId : e.from_id;
        const nextTo = e.to_id === sourceId ? targetId : e.to_id;
        this.db
          .query(
            `INSERT OR IGNORE INTO entity_edges (from_id, to_id, relation, evidence_ref, evidence_snippet, weight, updated_at_ms)
             VALUES ($f, $t, $r, $ref, $s, $w, $u)`
          )
          .run({ $f: nextFrom, $t: nextTo, $r: e.relation, $ref: e.evidence_ref, $s: e.evidence_snippet, $w: e.weight, $u: e.updated_at_ms });
      }
      this.db.query(`DELETE FROM entity_edges WHERE from_id = $src OR to_id = $src`).run({ $src: sourceId });
      this.db.query(`DELETE FROM entity_embeddings WHERE entity_id = $src`).run({ $src: sourceId });
      this.db.query(`DELETE FROM entities_fts WHERE entity_id = $src`).run({ $src: sourceId });
      this.db.query(`DELETE FROM entities WHERE entity_id = $src`).run({ $src: sourceId });
    });
    tx();
    this.refreshEntityFts({
      entityId: targetId,
      canonicalName: dst.canonical_name,
      aliases: mergedAliases,
      summary: dst.summary,
    });
    const updated = this.db
      .query(`SELECT * FROM entities WHERE entity_id = $id LIMIT 1`)
      .get({ $id: targetId }) as SqlEntityRow;
    return this.hydrateEntity(updated, 6);
  }

  public deleteEntity(entityId: string): boolean {
    const exists = this.db
      .query(`SELECT entity_id FROM entities WHERE entity_id = $id LIMIT 1`)
      .get({ $id: entityId });
    if (!exists) return false;
    const tx = this.db.transaction(() => {
      this.db.query(`DELETE FROM entity_edges WHERE from_id = $id OR to_id = $id`).run({ $id: entityId });
      this.db.query(`DELETE FROM entity_embeddings WHERE entity_id = $id`).run({ $id: entityId });
      this.db.query(`DELETE FROM entities_fts WHERE entity_id = $id`).run({ $id: entityId });
      this.db.query(`DELETE FROM entities WHERE entity_id = $id`).run({ $id: entityId });
    });
    tx();
    return true;
  }
}
