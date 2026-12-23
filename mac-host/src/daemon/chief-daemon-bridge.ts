import type { AgentSessionStreamEventParams } from "@oms/shared-protocol";
import type { ChiefAgentHub } from "../chief/chief-agent-hub.js";
import type { ProactiveCard } from "../chief/proactive-engine.js";
import type { MailSecretaryService } from "../mail/mail-service.js";

export interface ChiefProactiveDeliveryDeps {
  chief: ChiefAgentHub;
  getActiveTier: () => string;
  callPhone: (method: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<any>;
  postWanMailboxEnvelope: (
    category: "agent_event",
    priority: "urgent" | "normal",
    payload: Record<string, unknown>,
    clientMsgId?: string
  ) => boolean;
  showMacDesktopNotification: (
    title: string,
    body: string,
    route?: string
  ) => void;
  synthesizeNeuralTts: (text: string) => Promise<{ audioBase64?: string; voiceId?: string } | null>;
}

/**
 * v5.6 Extracted Chief Daemon Bridge (`daemon/chief-daemon-bridge.ts`).
 * Decouples proactive card situational delivery + zero-plaintext wake-pulse triggering
 * and event-driven workflow resumption from the monolithic `oms-daemon.ts`.
 */
export async function deliverChiefProactiveCardViaDaemon(
  deps: ChiefProactiveDeliveryDeps,
  card: ProactiveCard,
  opts: { isQuietHours: boolean }
): Promise<{ deliveredVia: "direct" | "mailbox" | "none" }> {
  const { isQuietHours } = opts;
  const deliveryHint = String((card.metadata as any)?.deliveryHint || "standard");
  const isDesktopSilent = deliveryHint === "desktop_silent";
  const isCommuteAudio = deliveryHint === "commute_audio";

  if (!isQuietHours) {
    const targetRoute =
      card.kind === "mail_alert" || card.kind === "mail_digest"
        ? "mail"
        : card.kind === "drive_daily"
          ? "knowledge"
          : card.kind === "workflow_checkpoint" || card.kind === "custom_schedule" || card.kind === "watcher_alert"
            ? "chief"
            : "overview";
    deps.showMacDesktopNotification(card.notificationTitle, card.notificationBody, targetRoute);
  }

  const tier = deps.getActiveTier();
  if (tier !== "DISCONNECTED") {
    try {
      await deps.callPhone(
        "chief.proactive_push",
        {
          ...card,
          deliveryHint,
          silentByHostQuietHours: isQuietHours || isDesktopSilent,
          silentByHostDesktopActive: isDesktopSilent,
        } as unknown as Record<string, unknown>,
        6000
      );
      if (isCommuteAudio && !isQuietHours) {
        const spokenLine = `${card.notificationTitle}。${card.notificationBody}`
          .replace(/[#*`>\n]+/g, " ")
          .trim()
          .slice(0, 140);
        if (spokenLine) {
          void deps
            .synthesizeNeuralTts(spokenLine)
            .then((neuralTts) =>
              deps.callPhone("notify.send", {
                title: card.notificationTitle,
                body: spokenLine,
                level: "silent",
                ttsSpeak: true,
                audioPolicy: "media_commute",
                useAlarmStream: false,
                forceSpeakerAlarmStream: false,
                audioBase64: neuralTts?.audioBase64,
                voiceId: neuralTts?.voiceId,
                repeatCount: 1,
              })
            )
            .catch(() => {});
        }
      }
      deps.chief.auditLedger.record({
        category: "proactive_card",
        action: `direct:${deliveryHint}`,
        title: card.title,
        summary: card.notificationBody,
        status: "ok",
        caller: card.kind,
        metadata: { cardId: card.cardId, deliveryHint, isQuietHours, isDesktopSilent },
      });
      return { deliveredVia: "direct" };
    } catch {}
  }

  const queued = deps.postWanMailboxEnvelope(
    "agent_event",
    card.priority,
    {
      eventType: "chief.proactive_card",
      deliveryHint,
      silentByHostQuietHours: isQuietHours || isDesktopSilent,
      silentByHostDesktopActive: isDesktopSilent,
      card,
    },
    card.cardId
  );

  // v5.6: Fire optional zero-plaintext wake pulse when phone is asleep/disconnected
  let wakePulseSent = false;
  if (queued && !isQuietHours) {
    const pulseRes = await deps.chief.wakePulse
      .sendWakePulse({
        priority: card.priority === "urgent" ? "urgent" : "normal",
        phoneConnected: false,
      })
      .catch(() => ({ ok: false }));
    wakePulseSent = Boolean(pulseRes?.ok);
  }

  deps.chief.auditLedger.record({
    category: "proactive_card",
    action: queued ? `mailbox:${deliveryHint}${wakePulseSent ? "+wake" : ""}` : "dropped",
    title: card.title,
    summary: card.notificationBody,
    status: queued ? "ok" : "error",
    caller: card.kind,
    metadata: { cardId: card.cardId, deliveryHint, isQuietHours, isDesktopSilent, wakePulseSent },
  });
  return { deliveredVia: queued ? "mailbox" : "none" };
}

/**
 * v5.6 Event-Driven Workflow Bridge: forwards Mac Agent terminal events to `DurableWorkflowRunner`.
 */
export function forwardAgentEventToChiefWorkflows(
  chief: ChiefAgentHub | undefined,
  evt: AgentSessionStreamEventParams
): void {
  if (!chief) return;
  const session = (evt as any).session || {};
  const statusUpper = String(session.status || (evt as any).status || "").toUpperCase();
  if (statusUpper !== "COMPLETED" && statusUpper !== "DONE" && statusUpper !== "FAILED" && statusUpper !== "ERROR") {
    return;
  }
  const sessionId = String(session.sessionId || (evt as any).sessionId || "").trim();
  if (!sessionId) return;
  void chief.workflows
    .onExternalMacAgentCompleted({
      sessionId,
      status: statusUpper === "COMPLETED" || statusUpper === "DONE" ? "完成" : "异常结束",
      title: String(session.title || ""),
      summary: String(session.lastAssistantPreview || session.summary || ""),
    })
    .catch(() => {});
}

/**
 * v5.6 Event-Driven Workflow Bridge: forwards newly synced emails to `DurableWorkflowRunner` (`mail_reply`).
 */
export function forwardRecentMailsToChiefWorkflows(
  chief: ChiefAgentHub | undefined,
  mail: MailSecretaryService | undefined,
  sinceMs: number
): void {
  if (!chief || !mail) return;
  const recent = mail.listMessages({ hours: 2, includeArchived: false, limit: 15 });
  for (const m of recent) {
    if (m.dateMs && m.dateMs < sinceMs - 5 * 60_000) continue;
    void chief.workflows
      .onExternalMailArrived({
        mailId: m.id,
        fromEmail: m.fromEmail,
        fromName: m.fromName,
        subject: m.subject,
        snippet: m.oneLineSummary || m.snippet,
        dateMs: m.dateMs,
      })
      .catch(() => {});
  }
}
