# OMS Chief-of-Staff 主 Agent (随身首席参谋) Design

Date: 2026-12-06
Status: Approved (Steps 1 & 2 Full Pipeline)

## 1. Vision

Transform OMS's "随身秘书" into a unified **Chief-of-Staff 主 Agent** accessible seamlessly via:
1. **Natural phone-call-like full-duplex voice** (`RealtimeVoiceProtocol.kt`: OpenAI `gpt-realtime-2.1` + Gemini Live), where the user can speak naturally ("邮箱有没有需要关注的？钉钉今天有什么会？下午那个会需要准备什么，帮我准备好。今天 HuggingFace 有什么值得关注的新模型？").
2. **Text chat assistant** (`AssistantAgentLoop.kt` + `AudioTranscribeAndTools.kt`), sharing the exact same tool bus, memory, and safety rules.
3. **Proactive daily executive briefing** (combining Mail Secretary + DingTalk Schedule/Todos + HuggingFace Daily Model Radar) pushed to the phone with optional Edge Neural TTS commute audio.

## 2. Step 1 — Mac Capability Hub (`mac-host`)

### 2.1 HuggingFace Daily Model Radar (`mac-host/src/radar/hf-radar.ts`)
- Fetches trending & newly released models from HuggingFace API (`https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=40`), enriches top candidates with model card/tags/license/pipeline/likes/downloads.
- Filters by configurable interest tracks (default: `LLM / Reasoning`, `Multimodal / VLM`, `Voice / Audio / TTS / ASR`, `Agent / Coding`, `Edge / Small Models / GGUF`).
- Uses OMS's configured LLM (falling back cleanly to structured heuristics when offline) to curate Top 5-8 notable models with concise Chinese takeaways ("为什么值得关注 / 适用场景 / 协议与体量").
- Persists daily snapshots in `~/.one_more_step/radar/hf-radar.sqlite` (or JSON history in `~/.one_more_step/radar/`) and supports scheduled daily morning fetch (default `08:15`, before the `08:30` briefing!).

### 2.2 DingTalk Schedule & Todo Bridge (`mac-host/src/chief/dingtalk-bridge.ts`)
- Wraps the locally installed `dws` CLI (`~/.local/bin/dws`) strictly read-only by default:
  - `getSchedule(range: "today" | "tomorrow" | "week")` → calls `dws calendar +today|tomorrow|week --format json` (falling back to `dws calendar event list --format json`), normalizes event title, start/end times, location, organizer, attendees, description, status.
  - `getTodos(filter: "open" | "due_today" | "overdue")` → calls `dws todo +get-my-tasks --all --status false --format json` / `+due-today` / `+overdue`.
  - `searchWorkspace(query: string)` → calls `dws aisearch` / `dws minutes` read-only when preparing meeting context.
- Degrades gracefully with clear diagnostic status if `dws` is not installed or not signed in.

### 2.3 Unified Chief-of-Staff Tool Hub (`mac-host/src/chief/chief-agent-hub.ts`)
Exposes a single normalized `chief.tool.execute` phone RPC (and `oms chief ...` CLI + daemon scheduler):
- `check_mail` — Returns concise structured summary of urgent/action/digest mails + counts (optional `syncFirst`, `category`, `query`).
- `draft_mail_reply` — Drafts a reply (never auto-sends!).
- `send_mail_draft` — Sends an existing draft ONLY when `confirmed: true` (voice/chat agent must verbally confirm first!).
- `archive_mail_noise` — Safely moves noise mails to `OMS-Archive`.
- `check_dingtalk_schedule` — Returns today/tomorrow/week DingTalk meetings & conflicts.
- `check_dingtalk_todos` — Returns open/due-today/overdue DingTalk todos.
- `prepare_meeting` — Cross-references a DingTalk meeting against recent emails, DingTalk context, personal Vault notes, and Secretary commitments; produces a concise meeting prep pack immediately AND optionally dispatches a background Mac agent (`Codex` / `Antigravity` via `agentHub`) when `deepPrep: true` to draft full slides/docs/research notes.
- `get_hf_radar` — Returns today's (or freshly fetched) HuggingFace trending model radar highlights.
- `daily_executive_brief` — Combines Mail + DingTalk Schedule/Todos + HuggingFace Radar + Secretary Open Loops into one cohesive morning briefing + spoken TTS script.
- `dispatch_mac_task` — Delegates heavier multi-step tasks asynchronously to Mac `agentHub` (Codex / Antigravity) so the voice call stays snappy.

## 3. Step 2 — Android Chief-of-Staff Voice & Chat Upgrade (`android-app`)

### 3.1 Live Voice Call (`RealtimeVoiceProtocol.kt` & `GlassAndLiveOverlay.kt`)
- Extend `RealtimeSessionOptions` with an optional `toolExecutor: suspend (name: String, argsJson: String) -> String` callback and Chief-of-Staff function tool declarations for BOTH:
  - **OpenAI Realtime (`gpt-realtime-2.1`)**: registers `web_search` + `chief_check_mail`, `chief_check_schedule`, `chief_prepare_meeting`, `chief_hf_radar`, `chief_mail_action`, `chief_dispatch_task`, `chief_daily_brief`.
  - **Gemini Live (`gemini-live`)**: registers `functionDeclarations` alongside `googleSearch` and handles `toolCall` -> `toolResponse` round-trips!
- System prompt updated so the voice assistant behaves as the user's natural, concise, warm personal Chief-of-Staff — answering like a real phone call (short spoken sentences, no markdown recitation, verbal confirmation before sending emails or mutating external state).

### 3.2 Text Assistant (`AudioTranscribeAndTools.kt` & `CockpitRuntimeCoordinator.kt`)
- Register `chief_tool` directive in `AudioTranscribeAndTools.kt` and execute it through `transportClient.callHostRpc("chief.tool.execute", ...)` in `CockpitRuntimeCoordinator.kt`, feeding live results straight back into `AssistantAgentLoop` so text chat and voice calls share identical capabilities.
