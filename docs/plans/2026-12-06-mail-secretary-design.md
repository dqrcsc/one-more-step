# OMS Mail Secretary (邮箱智能秘书) Design

Date: 2026-12-06
Status: Approved (Phase 1 Implementation)

## 1. Goal & Autonomy Model

Let `omsd` act as an always-on local AI email secretary for **163 / 126 / QQ (and Foxmail)** mailboxes via TLS IMAP/SMTP auth codes, following the **Smart Secretary (智能秘书模式)** principle:

- **Read-first, zero destructive actions**: Never physically delete mail. Mailbox mutations are strictly opt-in (`markRead` / move noise to archive folder `OMS-Archive`) or explicitly confirmed (`SMTP send` requires explicit confirmation of a drafted reply).
- **Local privacy**: Auth codes are encrypted at rest in `~/.one_more_step/mail-accounts.enc.json` (`0600`) using a local random key stored in `~/.one_more_step/mail-secret.key` (`0600`); message metadata, summaries, and drafts live locally in `~/.one_more_step/mail-secretary.sqlite` (`0600`).
- **Noise-free consumption**:
  - Background incremental polling every 10 minutes (configurable) with UIDVALIDITY + `lastUid` cursor. Initial sync is bounded (default: last 48h, max 50 messages) to avoid burning tokens on years of backlog.
  - Hybrid **Rule + AI Triage** classifies each message into `urgent | action | digest | noise`, produces a concise Chinese `oneLineSummary`, extracts `actionItems` into `SecretaryCore` (`commitments / openLoops`), and drafts replies when needed.
  - **Urgent alerts**: Immediate push to phone over encrypted OMS transport (LAN / BT / Tencent Cloud WAN Relay).
  - **Morning & evening briefings** (default `08:30` & `18:30`, configurable): Push concise Markdown digest to phone timeline with optional Edge Neural TTS commute audio playback.

## 2. Architecture (Phase 1)

All core modules live under `mac-host/src/mail/`:

1. `mail-types.ts` — Provider presets (`163`, `126`, `qq`, `custom`), account config, parsed email, triage result, draft, briefing, and status types.
2. `mail-store.ts` — Encrypted credential store (`AES-256-GCM`) + SQLite storage (`mail_messages`, `mail_sync_cursors`, `mail_drafts`, `mail_briefings`, `mail_rules`) with atomic writes and deduplication.
3. `mail-client.ts` — `imapflow` + `mailparser` + `nodemailer` adapter with:
   - Automatic RFC 2971 `IMAP ID` handshake for NetEase 163/126 (`Unsafe Login` mitigation).
   - Full Chinese charset decoding (`GBK`, `GB18030`, `GB2312`, `UTF-8`), HTML-to-text sanitization, and attachment metadata extraction.
   - Safe archive helper (auto-creates `OMS-Archive` if absent, marks `\Seen`, moves without expunging/deleting) and SMTP send + optional IMAP Drafts append.
4. `mail-triage.ts` — Two-tier triage:
   - Tier 1 deterministic rules (VIP senders, security/OTP/billing urgent patterns, `List-Unsubscribe`/bulk/promo noise detection).
   - Tier 2 LLM structured JSON classification using OMS's existing `edge-proxy-bootstrap` provider config (OpenAI / Gemini / DeepSeek / OpenCode compatible) with graceful fallback to heuristic classification when offline or unconfigured.
5. `mail-service.ts` — High-level orchestrator (`MailSecretaryService`) owned by `OmsDaemon`:
   - Manages account CRUD + connectivity test, incremental sync, triage, commitment extraction into `SecretaryCore`, urgent push, scheduled `08:30` / `18:30` briefings (+ TTS), bulk noise archiving, draft generation, and confirmed send.
6. **Interfaces**:
   - `omsd` local control API (`/mail/*`) + `oms mail` CLI subcommands (`add`, `list`, `test`, `remove`, `sync`, `list-mail` / `inbox`, `show`, `brief`, `archive-noise`, `mark-read`, `draft`, `drafts`, `send`, `config`).
   - MCP tools (`oms_mail_brief`, `oms_mail_list`, `oms_mail_read`, `oms_mail_archive_noise`, `oms_mail_draft_reply`, `oms_mail_send_draft`) with explicit read/write annotations.

## 3. Phase 2 (Follow-up)

- Dedicated "邮箱秘书" card/workspace in Android app (`CockpitShell` / `ChisuAndMissionWorkspaces`) and Mac Workbench UI, delivered seamlessly over Tencent Cloud OTA.
