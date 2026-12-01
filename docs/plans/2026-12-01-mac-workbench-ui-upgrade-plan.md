# Mac 端 OMS 工作台界面升级实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 Mac 端 OMS 升级为「原生菜单栏壳 + 独立原生 macOS 工作台窗口 + 现代化零依赖模块化 Web 工作台」合一形态，全面补齐多智能体与路由、微信尺素、活记忆与知识库、全量系统设置与三通道连接诊断能力。

**Architecture:** 后端在 `mac-host/src/workbench/` 下拆分独立 REST API（`api-agents.ts` / `api-knowledge.ts` / `api-settings.ts`）与静态资产路由（`workbench-server.ts`），由原有 `inbox-web-dashboard.ts` 委托兼容所有既有路径与回归测试；前端采用零构建依赖的模块化原生 CSS Design System（自动跟随系统浅/深色）与 ES Module 视图脚本；原生 `oms-mac-hud`（Swift）升级为可调尺寸的透明标题栏 `NSWindow` + `WKWebView`，通过菜单栏与 Toast 无刷新直达对应模块。

**Tech Stack:** Bun + TypeScript (`@oms/mac-host`), Vanilla ES Modules + Modern CSS Variables, Swift + AppKit + WebKit (`oms-mac-hud`), `bun test`.

**Spec:** [docs/plans/2026-12-01-mac-workbench-ui-upgrade-design.md](file:///Users/dqrcsc/x_project/one_more_step/docs/plans/2026-12-01-mac-workbench-ui-upgrade-design.md)

## Global Constraints

- 零新增前端构建依赖（不引入 React/Vite/Tailwind/npm UI 包），保持 `mac-host` 纯 Bun 运行与 `tsc --noEmit` 零报错。
- 严格回环隔离：所有 `/workbench/*` 与 `/api/workbench/*` 仅允许 `127.0.0.1` / `::1` / `localhost` 访问。
- 严格 CSP：`default-src 'self'`、`X-Content-Type-Options: nosniff`，禁止对用户条目使用内联 `onclick`，统一使用 `data-action` / `data-item-action` 事件委托。
- 敏感配置脱敏：`unlockPin`、`unlockPattern`、`dingtalk.appSecret`、`wanRelay.authToken` 在 `GET` 响应中仅返回配置状态/掩码，仅在显式提交非空新值时覆写。
- 保持既有 `/dashboard`、`/inbox`、`/mirror`、`/api/inbox/*`、`/api/wechat/*` 路由和全部现有单测 100% 兼容通过。

---

### Task 1: Daemon 全量配置读写接口与 HUD `dashboardUrl` 透传

**Files:**
- Modify: `mac-host/src/hud/mac-hud-server.ts`
- Modify: `mac-host/src/daemon/oms-daemon.ts`
- Test: `mac-host/tests/hud-native-ipc.test.ts`

**Interfaces:**
- Produces:
  - `HudStatusPayload.dashboardUrl?: string`
  - `OmsDaemon.getWorkbenchSettingsSnapshot(): WorkbenchSettingsSnapshot`
  - `OmsDaemon.updateWorkbenchSettings(patch: Record<string, unknown>): Promise<WorkbenchSettingsSnapshot>`
  - `OmsDaemon.getDiagnosticsSnapshot(): WorkbenchDiagnosticsSnapshot`

- [ ] **Step 1: 在 `hud-native-ipc.test.ts` 补充 `dashboardUrl` 透传测试**
  - 在 `mac-host/tests/hud-native-ipc.test.ts` 中新增断言，验证 `MacHudServer.syncState` 将 `status.dashboardUrl` 完整序列化发送至 HUD socket 客户端。
- [ ] **Step 2: 运行测试确认失败或覆盖现状**
  - Run: `bun test mac-host/tests/hud-native-ipc.test.ts`
- [ ] **Step 3: 扩展 `HudStatusPayload` 与 `OmsDaemon` 辅助方法**
  - 在 `mac-host/src/hud/mac-hud-server.ts` 的 `HudStatusPayload` 增加 `dashboardUrl?: string;`。
  - 在 `mac-host/src/daemon/oms-daemon.ts`：
    - `getHudStatusPayload()` 返回 `dashboardUrl: \`http://127.0.0.1:\${this.config.lanPort}/dashboard\``。
    - 新增 `getWorkbenchSettingsSnapshot()`：返回脱敏后的完整配置（`lanPort`、`wanRelayWssUrl`、`wanRelayConfigured`、`wanRelayAuthTokenConfigured`、`stayAwakePolicy`、`stayAwakeStatus`、`enableBluetoothBridge`、`enableWeChatBridge`、`autoSyncWeChatToPhone`、`autoCopyTextToClipboard`、`autoPreviewImageOnMac`、`autoSyncOtpToMac`、`autoSwitchAirpods`、`pauseOtherOnAirpodsSwitch`、`preferredAirpodsMac`、`preferredTtsVoice`、`ttsVoiceCatalog: NEURAL_TTS_VOICE_CATALOG`、`preferredSimSlot`、`contacts`、`unlockPinConfigured`、`unlockPatternConfigured`、`unlockBounds`、`dingtalk` 脱敏视图、`macControlPermission`）。
    - 新增 `updateWorkbenchSettings(patch)`：校验并增量更新配置字段、调用 `this.saveConfig()`，联动刷新 `setStayAwakePolicy`、通知蓝牙桥接更新 AirPods 配置、返回最新脱敏快照。
    - 新增 `getDiagnosticsSnapshot()`：汇总 `session.getActiveTier()`、`session.getConnectionDiagnostics()`、`session.getWanRelayStatus()`、`getStayAwakeStatus()`、`wechat` 运行状态、`bluetoothBridge` 状态与 `macControl` 辅助功能权限状态。
- [ ] **Step 4: 运行测试与类型检查**
  - Run: `bun test mac-host/tests/hud-native-ipc.test.ts && bun run typecheck`
  - Expected: PASS
- [ ] **Step 5: Commit**
  - `git add mac-host/src/hud/mac-hud-server.ts mac-host/src/daemon/oms-daemon.ts mac-host/tests/hud-native-ipc.test.ts`
  - `git commit -m "feat(mac-host): expose workbench settings snapshot and HUD dashboardUrl"`

---

### Task 2: Workbench API — 多智能体与路由策略 (`api-agents.ts`)

**Files:**
- Create: `mac-host/src/workbench/api-agents.ts`
- Test: `mac-host/tests/workbench-api.test.ts`

**Interfaces:**
- Consumes: `daemon.agentHub`, `daemon.routingPolicy`, `inspectWorkspaceGitDiff` (`mac-host/src/agent/agent-git-diff.ts`)
- Produces: `handleWorkbenchAgentsRequest(daemon: OmsDaemon, req: Request, url: URL): Promise<Response | null>`

- [ ] **Step 1: 编写 `workbench-api.test.ts` 的 Agents & Routing 失败测试**
  - 覆盖 `GET /api/workbench/agents/overview`（返回 sessions、workspaces、quotas、routingPolicy）。
  - 覆盖 `GET /api/workbench/agents/session?backend=agy&id=...`（返回 detail + gitDiff）。
  - 覆盖 `PUT /api/workbench/routing`（更新 defaultBackend / categoryRules / projectBindings 并持久化）。
  - 覆盖 `POST /api/workbench/agents/action`（校验非法 action 返回 400，`reconcile_visibility` 返回修复计数）。
- [ ] **Step 2: 运行测试确认失败**
  - Run: `bun test mac-host/tests/workbench-api.test.ts`
- [ ] **Step 3: 实现 `mac-host/src/workbench/api-agents.ts`**
  - 实现上述 4 个端点，统一 JSON 响应与 `Cache-Control: no-store`，严格校验请求参数并返回清晰的 400/404 错误。
- [ ] **Step 4: 运行测试验证通过**
  - Run: `bun test mac-host/tests/workbench-api.test.ts`
  - Expected: PASS
- [ ] **Step 5: Commit**
  - `git add mac-host/src/workbench/api-agents.ts mac-host/tests/workbench-api.test.ts`
  - `git commit -m "feat(workbench): add agents and routing policy REST API"`

---

### Task 3: Workbench API — 活记忆、简报、待办、Vault 与 EPUB (`api-knowledge.ts`)

**Files:**
- Create: `mac-host/src/workbench/api-knowledge.ts`
- Modify: `mac-host/tests/workbench-api.test.ts`

**Interfaces:**
- Consumes: `daemon.secretary`, `daemon.memoryMirror`, `listImportedBooks`, `importEpubToVault`
- Produces: `handleWorkbenchKnowledgeRequest(daemon: OmsDaemon, req: Request, url: URL): Promise<Response | null>`

- [ ] **Step 1: 在 `workbench-api.test.ts` 增加 Knowledge API 失败测试**
  - 覆盖 `GET /api/workbench/knowledge/overview`（brief、commitments、memoryCenter、workingMemory）。
  - 覆盖 `POST /api/workbench/knowledge/commitment`（upsert / toggle / delete）。
  - 覆盖 `POST /api/workbench/knowledge/memory`（新增/删除长期画像与工作记忆）。
  - 覆盖 `GET /api/workbench/knowledge/vault/search`、`GET /api/workbench/knowledge/vault/doc`（含 `../` 路径穿越拦截 403/400）、`POST /api/workbench/knowledge/vault/reindex`。
  - 覆盖 `GET /api/workbench/knowledge/books` 与 `POST /api/workbench/knowledge/books/import`。
- [ ] **Step 2: 运行测试确认失败**
  - Run: `bun test mac-host/tests/workbench-api.test.ts`
- [ ] **Step 3: 实现 `mac-host/src/workbench/api-knowledge.ts`**
  - 对接 `daemon.secretary`、`daemon.memoryMirror` 与 `epub-importer`，严格校验 `relPath` 防止目录穿越。
- [ ] **Step 4: 运行测试验证通过**
  - Run: `bun test mac-host/tests/workbench-api.test.ts`
  - Expected: PASS
- [ ] **Step 5: Commit**
  - `git add mac-host/src/workbench/api-knowledge.ts mac-host/tests/workbench-api.test.ts`
  - `git commit -m "feat(workbench): add knowledge, living memory, vault and epub REST API"`

---

### Task 4: Workbench API — 全量设置与连接诊断 (`api-settings.ts`)

**Files:**
- Create: `mac-host/src/workbench/api-settings.ts`
- Modify: `mac-host/tests/workbench-api.test.ts`

**Interfaces:**
- Consumes: `daemon.getWorkbenchSettingsSnapshot()`, `daemon.updateWorkbenchSettings()`, `daemon.getDiagnosticsSnapshot()`, `daemon.runWanDoctor()`
- Produces: `handleWorkbenchSettingsRequest(daemon: OmsDaemon, req: Request, url: URL): Promise<Response | null>`

- [ ] **Step 1: 在 `workbench-api.test.ts` 增加 Settings & Diagnostics 测试**
  - 覆盖 `GET /api/workbench/settings`（验证 `unlockPin`/`unlockPattern`/`dingtalk.appSecret`/`wanRelay.authToken` 绝不明文回传）。
  - 覆盖 `POST /api/workbench/settings`（更新 `preferredTtsVoice`、`stayAwakePolicy`、`autoSwitchAirpods`、`contacts` 并持久化）。
  - 覆盖 `GET /api/workbench/diagnostics` 与 `POST /api/workbench/diagnostics/wan-doctor`。
- [ ] **Step 2: 运行测试确认失败**
  - Run: `bun test mac-host/tests/workbench-api.test.ts`
- [ ] **Step 3: 实现 `mac-host/src/workbench/api-settings.ts`**
- [ ] **Step 4: 运行测试验证通过**
  - Run: `bun test mac-host/tests/workbench-api.test.ts`
  - Expected: PASS
- [ ] **Step 5: Commit**
  - `git add mac-host/src/workbench/api-settings.ts mac-host/tests/workbench-api.test.ts`
  - `git commit -m "feat(workbench): add settings and diagnostics REST API"`

---

### Task 5: Workbench HTTP 入口、静态资源安全托管与向后兼容接入

**Files:**
- Create: `mac-host/src/workbench/workbench-server.ts`
- Modify: `mac-host/src/inbox/inbox-web-dashboard.ts`
- Create: `mac-host/tests/workbench-ui-security.test.ts`

**Interfaces:**
- Consumes: `handleWorkbenchAgentsRequest`, `handleWorkbenchKnowledgeRequest`, `handleWorkbenchSettingsRequest`
- Produces: `handleWorkbenchHttpRequest(daemon: OmsDaemon, req: Request, url: URL, clientIp?: string): Promise<Response | null>`

- [ ] **Step 1: 编写 `workbench-ui-security.test.ts` 测试**
  - 验证非回环 IP（如 `192.168.1.50`）访问 `/workbench/assets/app.js` 与 `/api/workbench/settings` 返回 403。
  - 验证 `/workbench/assets/../../daemon/oms-daemon.ts` 路径穿越返回 403/404。
  - 验证 `/dashboard` 与 `/inbox` 返回 200、`Content-Security-Policy` 含 `default-src 'self'`、`X-Content-Type-Options: nosniff`。
  - 验证 CSS/JS 静态资产返回正确的 `Content-Type`（`text/css`、`application/javascript`）。
- [ ] **Step 2: 实现 `workbench-server.ts` 并在 `inbox-web-dashboard.ts` 接入委托**
  - `workbench-server.ts` 负责：
    - 统一 loopback + `sec-fetch-site` 安全检查。
    - 路由 `/api/workbench/agents/*`、`/api/workbench/routing`、`/api/workbench/knowledge/*`、`/api/workbench/settings`、`/api/workbench/diagnostics*`。
    - 托管 `/workbench/assets/*`（严格基于 `path.resolve(UI_ROOT)` containment 检查 + MIME 映射）。
    - 为 `/dashboard` 与 `/inbox` 返回新版 `ui/index.html`（含严格 CSP 与安全头）。
  - `inbox-web-dashboard.ts` 在 `handleDashboardHttpRequest` 入口先委托 `handleWorkbenchHttpRequest`，保留 `/mirror`、`/api/inbox/*`、`/api/wechat/*`、`/wechat*` 全部逻辑不变。
- [ ] **Step 3: 运行全部回归与安全测试**
  - Run: `bun test mac-host/tests/workbench-ui-security.test.ts mac-host/tests/workbench-api.test.ts mac-host/tests/inbox-dashboard-regression.test.ts mac-host/tests/wechat-integration-guard.test.ts mac-host/tests/mirror-page-lifecycle.test.ts`
  - Expected: PASS
- [ ] **Step 4: Commit**
  - `git add mac-host/src/workbench/workbench-server.ts mac-host/src/inbox/inbox-web-dashboard.ts mac-host/tests/workbench-ui-security.test.ts`
  - `git commit -m "feat(workbench): wire modular HTTP server and secure static asset routing"`

---

### Task 6: 现代化 macOS 工作台前端 UI（Design System + 6 大工作区）

**Files:**
- Create: `mac-host/src/workbench/ui/index.html`
- Create: `mac-host/src/workbench/ui/styles/tokens.css`
- Create: `mac-host/src/workbench/ui/styles/layout.css`
- Create: `mac-host/src/workbench/ui/styles/components.css`
- Create: `mac-host/src/workbench/ui/scripts/api.js`
- Create: `mac-host/src/workbench/ui/scripts/components/markdown.js`
- Create: `mac-host/src/workbench/ui/scripts/components/diff-viewer.js`
- Create: `mac-host/src/workbench/ui/scripts/views/overview.js`
- Create: `mac-host/src/workbench/ui/scripts/views/inbox.js`
- Create: `mac-host/src/workbench/ui/scripts/views/agents.js`
- Create: `mac-host/src/workbench/ui/scripts/views/wechat.js`
- Create: `mac-host/src/workbench/ui/scripts/views/knowledge.js`
- Create: `mac-host/src/workbench/ui/scripts/views/settings.js`
- Create: `mac-host/src/workbench/ui/scripts/app.js`

**Interfaces:**
- Produces: `window.omsNavigate(route: string, params?: Record<string, string>)` 供原生 `oms-mac-hud` 无刷新深链跳转调用。

- [ ] **Step 1: 构建 Design System 与页面壳 (`index.html` + `tokens.css` / `layout.css` / `components.css`)**
  - 实现 macOS 原生精致工作台风格（浅/深色自动跟随 `prefers-color-scheme`，支持手动切换；220px 毛玻璃侧边栏、适配 `?embed=hud` 顶部交通灯留白、线性 SVG 图标、卡片/抽屉/开关/表单/Diff/命令面板样式）。
- [ ] **Step 2: 实现基础前端基础设施 (`api.js` / `markdown.js` / `diff-viewer.js` / `app.js`)**
  - 轻量状态 Store、Hash/Query 路由、`window.omsNavigate` 暴露、`⌘K` 命令面板、统一 Toast 与确认弹窗、事件委托（无内联 `onclick`）。
- [ ] **Step 3: 实现「总览与手机」(`overview.js`) 与「收件箱」(`inbox.js`)**
  - 完整覆盖手机实时状态卡、AirPods 一键切换、TCC 权限状态、嵌入式同屏 + `/mirror` 小窗、分组快捷操控、反向推送 Composer、Inbox 全量标签筛选/搜索/灯箱预览/语音转写/操作委托。
- [ ] **Step 4: 实现「智能体与路由」(`agents.js`) 与「微信尺素」(`wechat.js`)**
  - 四端配额卡、会话筛选与详情抽屉、Unified Git Diff 高亮、发起/续聊/取消任务、可视化 `routing_policy.json` 编辑器（默认后端、阈值/回退、任务类别表、项目硬绑定增删改）。
  - 微信尺素三合一视图（文章/速记/定时任务）、链接抓取、双栏富文本/源码阅读器、推到手机朗读。
- [ ] **Step 5: 实现「记忆与知识」(`knowledge.js`) 与「设置与诊断」(`settings.js`)**
  - 今日简报、主动提醒、待办勾选/新增/删除、活记忆长期画像 & 工作记忆编辑、Vault 全文检索/预览/重建索引、EPUB 书架与导入。
  - Apple 系统设置风格分组表单：连接与诊断（含一键 `WAN Doctor`）、防休眠策略、同步自动化、AirPods 与神经 TTS 音色、手机辅助与通讯录/安全解锁、微信尺素与钉钉集成。
- [ ] **Step 6: 运行全部 Bun 测试与静态安全校验**
  - Run: `bun test mac-host/tests/workbench-ui-security.test.ts mac-host/tests/inbox-dashboard-regression.test.ts mac-host/tests/workbench-api.test.ts`
  - Expected: PASS
- [ ] **Step 7: Commit**
  - `git add mac-host/src/workbench/ui`
  - `git commit -m "feat(workbench): build modular macOS workbench UI across all 6 workspaces"`

---

### Task 7: 原生 `oms-mac-hud` 独立工作台窗口与菜单栏深链融合

**Files:**
- Modify: `mac-host/mac-hud/main.swift`
- Modify: `mac-host/tests/hud-window-construction.test.ts`

**Interfaces:**
- Consumes: `HudStatusSnapshot.dashboardUrl`, `window.omsNavigate(route, params)`

- [ ] **Step 1: 在 `main.swift` 中扩展 `HudStatusSnapshot` 与 `WorkbenchWindowController`**
  - `HudStatusSnapshot` 增加 `var dashboardUrl: String? = nil`，增加严格回环 URL 校验函数 `validatedLoopbackDashboardURL(...)`。
  - 新增标准可缩放原生窗口（默认 `1180×780`、最小 `920×620`、`setFrameAutosaveName("OmsWorkbenchWindow")`、`titlebarAppearsTransparent = true`、`fullSizeContentView`），内置 `WKWebView` 加载 `dashboardUrl?embed=hud`。
  - 实现 `WKNavigationDelegate`：仅允许同源回环加载，外链通过 `NSWorkspace.shared.open` 交由系统默认浏览器打开。
  - 关闭窗口仅 `orderOut` 保持后台秒开；实现 `navigateWorkbench(route:)`，窗口已加载时通过 `evaluateJavaScript("window.omsNavigate && window.omsNavigate(...)")` 无刷新切换，未加载时带 hash 打开。
  - 更新菜单栏下拉菜单项：
    - `打开 OMS 工作台`（`#overview`）
    - `收件箱 (N)`（`#inbox`）
    - `智能体与路由`（`#agents`）
    - `微信尺素伴读`（`#wechat`）
    - `记忆与知识台`（`#knowledge`）
    - `手机镜像…`（保留独立镜像入口）
    - `设置与连接诊断`（`#settings`）
    - `清除菜单栏未读角标` / `在 Finder 中打开 Inbox`
  - 右上角 Toast 点击「查看详情 / 查看伴读」直达工作台对应条目。
- [ ] **Step 2: 补充 `hud-window-construction.test.ts` 断言并编译原生二进制**
  - Run: `bun run build:hud && bun test mac-host/tests/hud-window-construction.test.ts mac-host/tests/hud-mirror-webkit.test.ts`
  - Expected: 编译零警告/零错误，测试全部 PASS
- [ ] **Step 3: 运行全量回归与类型检查**
  - Run: `bun run typecheck && bun test mac-host shared-protocol`
  - Expected: 全部 PASS
- [ ] **Step 4: Commit**
  - `git add mac-host/mac-hud/main.swift mac-host/tests/hud-window-construction.test.ts`
  - `git commit -m "feat(mac-hud): upgrade oms-mac-hud to native workbench window with deep-link menu"`
