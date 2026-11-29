# OMS v4.0 Phase 4.3: AI Multi-Shot Video Studio & Song Studio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace single-shot hardcoded 5s video & raw-prompt music calls with a full dual-mode **AI Video Director Storyboard & Auto-Edit Studio (`OmsVideoStudio`)** and **AI Song Producer & Vinyl Studio (`OmsSongStudio`)**, featuring 3s–15s variable-duration R2V/keyframe-consistent multi-shot generation, per-shot lossless retake, Mac `ffmpeg` post-production (`xfade` transitions, CoreGraphics cinema subtitle overlays, BGM mixing & `-14 LUFS` loudness normalization) with Android `MediaMuxer` offline stitching fallback, Take A/B song recording with album cover art, and 1-tap Song-to-MV synthesis.

**Architecture:**
1. On `mac-host`, build `CreativeVideoAssembler` (`mac-host/src/creative/video-assembler.ts`) invoking `/usr/local/bin/ffmpeg` / `ffmpeg` (`scale`/`pad`, macOS AppKit/CoreGraphics transparent PNG subtitle rendering + `overlay`, `xfade`/`acrossfade` transitions, optional BGM `amix` ducking, and `loudnorm`) exposed via `creative.video.assemble` RPC.
2. In `:core:ai-engine`, add `CreativeStudioPlanner` (`VideoProjectSpec`, `VideoShotSpec`, `SongProjectSpec` structured LLM blueprints) and extend `CreativeMediaEngine` with `generateVideoShot(...)` (`3s..15s`, `9:16` | `16:9`, inline/uploaded reference image R2V & first-frame continuity) and `generateStudioSongTrack(...)`.
3. In `:app`, build `LocalVideoStitcher` (`MediaExtractor` + `MediaMuxer` offline MP4 concatenation & last-frame PNG extraction), `CreativeStudioRunner` (persisting live studio state inside `AssistantRichCardModel.extra` JSON, orchestrating parallel shot generation, single-shot retakes, Mac RPC vs local stitching, Take A/B + cover art, and Song-to-MV handoff), and `CreativeStudioCards.kt` interactive UI cards wired into `ChatWorkspaceView` and `AssistantToolCatalog`.

**Tech Stack:** Bun + TypeScript + `ffmpeg`/`ffprobe` + Swift CoreGraphics (`mac-host`), Kotlin Coroutines + OkHttp3 (`:core:ai-engine`), Android `MediaExtractor`/`MediaMuxer`/`MediaMetadataRetriever` + Jetpack Compose (`:app`).

**Spec:** `docs/plans/2026-11-29-oms-v4-assistant-studio-cloud-design.md` (Section 5 / Subsystem 3 — Phase 4.3).

## Global Constraints

- Filter compatibility on macOS `ffmpeg`: NEVER use `libass` (`subtitles=`) or `libfreetype` (`drawtext=`) filters (not compiled into standard `/usr/local/bin/ffmpeg`); render subtitle plates to transparent PNGs and composite with core `overlay` filter, alongside `scale`, `pad`, `xfade`, `acrossfade`, `amix`, and `loudnorm`.
- Offline resilience: if Mac is disconnected or lacks `ffmpeg`, Android `LocalVideoStitcher` MUST concatenate ready MP4 shot files locally without throwing.
- Test isolation: `mac-host` `ffmpeg` synthesis tests MUST generate synthetic test MP4 clips in `os.tmpdir()` and clean up all temporary files.

---

### Task 1: Mac `CreativeVideoAssembler` (`ffmpeg` Multi-Shot Transitions, Subtitle Overlay & BGM Mix)

**Files:**
- Create: `mac-host/src/creative/video-assembler.ts`
- Modify: `mac-host/src/daemon/oms-daemon.ts`
- Test: `mac-host/tests/creative-video-assembler.test.ts`

- [x] **Step 1: Write failing test in `mac-host/tests/creative-video-assembler.test.ts` generating 2 synthetic MP4 clips with audio and verifying `assembleMultiShotVideo` outputs a valid normalized MP4 with `xfade` transition, subtitle overlay, and BGM mix**
- [x] **Step 2: Run `bun test mac-host/tests/creative-video-assembler.test.ts` to verify RED**
- [x] **Step 3: Implement `mac-host/src/creative/video-assembler.ts` and register `creative.video.assemble` RPC in `mac-host/src/daemon/oms-daemon.ts`**
- [x] **Step 4: Run `bun test mac-host/tests/creative-video-assembler.test.ts && bun run typecheck` to verify GREEN**

---

### Task 2: `CreativeStudioPlanner` & Variable-Duration R2V/Keyframe `CreativeMediaEngine` in `:core:ai-engine`

**Files:**
- Create: `android-app/core/ai-engine/src/main/kotlin/com/oms/core/ai/CreativeStudioModelsAndPlanner.kt`
- Modify: `android-app/core/ai-engine/src/main/kotlin/com/oms/core/ai/ModelRegistryAndCreativeEngine.kt`
- Test: `android-app/core/ai-engine/src/test/kotlin/com/oms/core/ai/CreativeStudioPlannerTest.kt`

- [x] **Step 1: Write failing unit tests in `CreativeStudioPlannerTest.kt` covering `VideoProjectSpec` / `SongProjectSpec` JSON roundtrip, director storyboard planning, and `generateVideoShot` request payload (`aspect_ratio`, `duration`, reference image & first-frame inputs)**
- [x] **Step 2: Run `:core:ai-engine:test` to verify RED**
- [x] **Step 3: Implement `CreativeStudioModelsAndPlanner.kt` and extend `CreativeMediaEngine` in `ModelRegistryAndCreativeEngine.kt`**
- [x] **Step 4: Run `:core:ai-engine:test` to verify GREEN**

---

### Task 3: Android `LocalVideoStitcher`, `CreativeStudioRunner`, Interactive Storyboard/Vinyl Cards & Assistant Integration

**Files:**
- Create: `android-app/app/src/main/java/com/oms/client/creative/LocalVideoStitcher.kt`
- Create: `android-app/app/src/main/java/com/oms/client/creative/CreativeStudioRunner.kt`
- Create: `android-app/app/src/main/java/com/oms/client/ui/cockpit/CreativeStudioCards.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/AssistantToolRegistryAndDispatcher.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/cockpit/CockpitRuntimeCoordinator.kt`
- Modify: `android-app/app/src/main/java/com/oms/client/ui/cockpit/AssistantRichCards.kt`

- [x] **Step 1: Implement `LocalVideoStitcher.kt` (`MediaExtractor` + `MediaMuxer` track concatenation + `MediaMetadataRetriever` tail-frame PNG extractor)**
- [x] **Step 2: Implement `CreativeStudioRunner.kt` & `CreativeStudioCards.kt` (`VideoStoryboardStudioCard` with per-shot edit/retake & 1-tap full auto-render + `SongProducerStudioCard` with Take A/B vinyl player, scrolling lyrics & 1-tap Song-to-MV)**
- [x] **Step 3: Wire `studio_plan_video` & `studio_plan_song` tools + `sendCreativeTurn` upgrade in `CockpitRuntimeCoordinator.kt`**
- [x] **Step 4: Run full `bun run typecheck && bun run test && bun run test:android` and build `OneMoreStep-v4.0.0.apk`**
