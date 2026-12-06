import type { OmsDaemon } from "../daemon/oms-daemon.js";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function readJsonBody(req: Request): Promise<Record<string, any>> {
  try {
    const parsed = await req.json();
    return parsed && typeof parsed === "object" ? (parsed as Record<string, any>) : {};
  } catch {
    return {};
  }
}

export async function handleWorkbenchMailRequest(
  daemon: OmsDaemon,
  req: Request,
  url: URL
): Promise<Response> {
  try {
    const p = url.pathname;

    if (p === "/api/workbench/mail/overview" && req.method === "GET") {
      const category = (url.searchParams.get("category") || "all") as any;
      const query = url.searchParams.get("q") || undefined;
      const includeArchived = url.searchParams.get("includeArchived") === "1";
      const limit = Number(url.searchParams.get("limit") || 60);
      const status = daemon.mail.getStatus();
      const messages = daemon.mail.listMessages({
        category,
        includeArchived,
        query,
        limit: Number.isFinite(limit) ? Math.max(1, Math.min(200, limit)) : 60,
      });
      const drafts = daemon.mail.listDrafts();
      const latestBrief = daemon.mail.store.getLatestBriefing();
      return json({
        ok: true,
        status,
        messages: messages.map((m) => ({
          id: m.id,
          accountEmail: m.accountEmail,
          fromName: m.fromName,
          fromEmail: m.fromEmail,
          subject: m.subject,
          dateMs: m.dateMs,
          category: m.category,
          score: m.score,
          oneLineSummary: m.oneLineSummary,
          keyPoints: m.keyPoints,
          actionItems: m.actionItems,
          needsReply: m.needsReply,
          isReadRemote: m.isReadRemote,
          archivedRemote: m.archivedRemote,
          attachmentCount: m.attachments.length,
        })),
        drafts,
        latestBrief,
      });
    }

    if (p === "/api/workbench/mail/message" && req.method === "GET") {
      const id = (url.searchParams.get("id") || "").trim();
      if (!id) return json({ ok: false, error: "Missing id" }, 400);
      const mail = daemon.mail.getMessage(id);
      if (!mail) return json({ ok: false, error: "Mail not found" }, 404);
      return json({ ok: true, mail });
    }

    if (p === "/api/workbench/mail/sync" && req.method === "POST") {
      const body = await readJsonBody(req);
      const res = await daemon.mail.syncAllAccounts({
        accountId: typeof body.accountId === "string" ? body.accountId : undefined,
      });
      return json(res);
    }

    if (p === "/api/workbench/mail/brief" && req.method === "POST") {
      const body = await readJsonBody(req);
      const brief = await daemon.mail.generateBriefing({
        hours: typeof body.hours === "number" ? body.hours : 24,
        syncFirst: Boolean(body.syncFirst),
        pushToPhone: Boolean(body.pushToPhone),
        speakTts: Boolean(body.speakTts),
      });
      return json({ ok: true, brief });
    }

    if (p === "/api/workbench/mail/archive-noise" && req.method === "POST") {
      const body = await readJsonBody(req);
      const mailIds = Array.isArray(body.mailIds) ? body.mailIds.map(String) : undefined;
      const res = await daemon.mail.archiveNoise({
        accountId: typeof body.accountId === "string" ? body.accountId : undefined,
        mailIds,
        dryRun: Boolean(body.dryRun),
        limit: typeof body.limit === "number" ? body.limit : 100,
      });
      return json(res);
    }

    if (p === "/api/workbench/mail/mark-read" && req.method === "POST") {
      const body = await readJsonBody(req);
      const mailIds = Array.isArray(body.mailIds)
        ? body.mailIds.map(String)
        : body.mailId
          ? [String(body.mailId)]
          : [];
      const res = await daemon.mail.markRead(mailIds);
      return json(res);
    }

    if (p === "/api/workbench/mail/draft" && req.method === "POST") {
      const body = await readJsonBody(req);
      const draft = await daemon.mail.createReplyDraft({
        mailId: String(body.mailId || ""),
        instruction: typeof body.instruction === "string" ? body.instruction : undefined,
        customBody: typeof body.customBody === "string" ? body.customBody : undefined,
      });
      return json({ ok: true, draft });
    }

    if (p === "/api/workbench/mail/draft/update" && req.method === "POST") {
      const body = await readJsonBody(req);
      const draft = daemon.mail.updateDraft(
        String(body.draftId || ""),
        String(body.bodyText || ""),
        typeof body.subject === "string" ? body.subject : undefined
      );
      return json({ ok: true, draft });
    }

    if (p === "/api/workbench/mail/draft/discard" && req.method === "POST") {
      const body = await readJsonBody(req);
      return json(daemon.mail.discardDraft(String(body.draftId || "")));
    }

    if (p === "/api/workbench/mail/draft/send" && req.method === "POST") {
      const body = await readJsonBody(req);
      const res = await daemon.mail.sendDraft({
        draftId: String(body.draftId || ""),
        confirmed: Boolean(body.confirmed),
      });
      return json(res);
    }

    if (p === "/api/workbench/mail/config" && req.method === "POST") {
      const body = await readJsonBody(req);
      const config = daemon.mail.updateConfig(body.patch || body);
      return json({ ok: true, config });
    }

    return json({ ok: false, error: "Not found" }, 404);
  } catch (err: any) {
    return json({ ok: false, error: err?.message || String(err) }, 400);
  }
}
