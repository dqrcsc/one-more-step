# 青简 · OneMoreStep：可配置多 Agent 路由、OMS 自我进化与随身助理记忆引擎 V2 设计方案

- **日期**：2026-11-30
- **状态**：已评审通过（方案 A：声明式共享策略 + 端侧确定性路由解析 + 结构化双速记忆引擎 V2）
- **涉及模块**：`shared-protocol`、`mac-host`、`android-app`（`:core:ai-engine` + `:app`）
- **全局约束**：
  - 全程兼容既有 v2 配对密钥与 `wan-relay v2` 密文信箱，升级无需重新配对；
  - 现有 `~/.one_more_step/chat/secretary_state.json` 无损自动迁移，零历史记忆丢失；
  - 随身助理记忆系统与 Mac 活跃会话主题回流严格隔离，**绝不主动写入或污染个人知识库 `VAULT_ROOT`**；
  - 单元测试在 `OMS_TEST_ISOLATION=1` 下运行，不触碰真实宿主状态文件。

---

## 1. 背景与现存根因

1. **硬编码默认派单导致 OMS 异常误派 Codex**：
   - `AssistantToolRegistryAndDispatcher.kt` 与 `CockpitRuntimeCoordinator.kt` 中 `mac_agent_dispatch` 默认将 `backend` 硬编码为 `"codex"`，且系统提示词未区分「端侧直解 vs Mac 执行」与「多 Agent 角色分工」。
   - 用户主力 Agent 已切换为 **Antigravity (`agy`)**，且涉及 `one_more_step` 自身诊断、修复与自我进化时应固定派发至 **Antigravity · `one_more_step`**。
2. **多 Agent 协作缺少可配置路由层**：
   - Mac 端同时存在 **Antigravity**（主力全能 & OMS 自进化）、**Codex**（独立代码/审阅/并行研发及配额兜底）、**WorkBuddy**（办公协作/文档调研/钉钉等非重代码事务）及可选 **OpenCode**，需要一套透明、确定性且双端可配置的路由策略。
3. **随身助理记忆系统存在 4 处结构性短板**：
   - 仅在单线程满 3 轮时才触发蒸馏，高频 1~2 轮短对话及即时纠偏容易遗漏；
   - 户外离线时跳过 `secretary.memory.evolve`，长期画像增量直接丢失；
   - `profileEntries` 为一维平铺列表、Prompt 死截前 8 条，且无语义覆盖（Supersede）能力，新旧偏好并存冲突；
   - 缺少显式 `memory_manage` 工具、派单改派行为回流及 Mac 侧活跃工作焦点的只读同步。

---

## 2. 总体架构拓扑

```mermaid
flowchart TB
    subgraph Phone["📱 Android · 青简随身助理"]
        Prompt["端侧 Chief-of-Staff Prompt\n(端/Mac边界 + 活跃项目摘要 + 分层动态记忆)"]
        Loop["AssistantAgentLoop (原生多步工具)"]
        Resolver["确定性路由解析器\nAgentRoutingResolver"]
        Diag["OMS 诊断快照收集器\nOmsDiagnosticSnapshot"]
        MemQueue[("本地 SQLite\npending_memory_evolutions")]
        PolicyCache["本地路由策略热缓存\nrouting_policy_cache.json"]
        SettingsUI["设置页 · 智能体路由面板\n+ 记忆中心 6 维视图"]

        Prompt --> Loop
        Loop -->|"端侧直解"| EdgeTools["日历/闹钟/待办/手机App\n只读知识库检索/memory_manage"]
        Loop -->|"隐式/显式重任务"| Resolver
        Diag -->|"一键确认转交"| Resolver
        PolicyCache --> Resolver
        SettingsUI <--> PolicyCache
        Loop --> MemQueue
    end

    subgraph Mac["💻 Mac · omsd 中枢"]
        PolicyStore[("~/.one_more_step/\nrouting_policy.json (SSOT)")]
        AgentHub["AgentSessionHub\nAntigravity / Codex / WorkBuddy / OpenCode"]
        SecCore["SecretaryCore V2\n6 维结构化画像 + Delta 覆写 + 防复活墓碑"]
        SessionSummary["Mac 活跃会话只读主题提炼 (72h)"]

        PolicyStore --> AgentHub
        AgentHub -.->|"只读标题/项目"| SessionSummary
        SessionSummary --> SecCore
    end

    Resolver ==>|"LAN / WAN / 密文信箱"| AgentHub
    PolicyCache <==>|"agent.routing.get / save"| PolicyStore
    MemQueue ==>|"secretary.memory.evolve_v2 (幂等回放)"| SecCore
    SecCore ==>|"secretary.brief / memory.center.get"| Prompt
```

---

## 3. 子系统一：端侧 LLM API vs Mac 侧执行边界与隐式意图识别

### 3.1 执行域划分矩阵

| 执行域 | 负责范围 | 决策依据 |
| :--- | :--- | :--- |
| **端侧直解（Phone LLM API + 本机工具）** | 日常问答、深度思考、实时联网搜索、翻译润色、纯文案/代码思路草稿；拍照识物、语音转写、AI 视频分镜 & 写歌企划；手机原生操作（日历/闹钟/待办/启动 App/导航/双步确认拨号/内置网页舱）；`vault_and_chisu_search` 只读检索知识库/尺素/历史对话；`mac_list_workspaces` / `mac_agent_inspect_diff` / `mac_device_control` 轻量查控；`memory_manage` 记忆增改删。 | 无需读写 Mac 本地文件系统、无需执行构建/测试或 Mac 专属 CLI/Skill，可在手机端秒级响应（支持弱网/离线）。 |
| **Mac Agent 派单（`mac_agent_dispatch`）** | ① **代码仓库与软件工程**（查真实源码、修 Bug、新功能、重构、跑单测/编译打包、Git 操作）；② **OMS 自我诊断与自我进化**（青简 App / `mac-host` 自身问题与迭代）；③ **Mac 本地文件与专属工具链/Skill**（钉钉 `dws`、Vault 结构化写入/治理、3D 打印/硬件/本地脚本/浏览器自动化等）；④ **长耗时多步重研究与批量处理**。 | 依赖 Mac 本地文件系统、终端构建环境、Mac 授权 Skill/MCP 或长时后台异步执行与盯办。 |

### 3.2 隐式意图识别与灰色地带护栏
- **无需显式点名「电脑」或「Antigravity」**：系统在端侧 Developer Prompt 中注入精简版（`< 120 tokens`）的 Mac 已知项目摘要与分类职责说明。只要用户自然语言诉求命中 Mac 能力域（如「青简刚才尺素同步卡住了，顺手修一下」「帮我查下钉钉今天谁找过我」「帮我把刚发的文件整理写入知识库」），端侧 LLM 自动判定需要派单并填写 `taskCategory`（留空 `explicitBackend`），由确定性解析器选定目标 Agent。
- **4 条防误派护栏**：
  1. 只读查资料留端侧（`vault_and_chisu_search`），写入/整理 Vault 才派 Mac；
  2. 讨论思路/讲原理留端侧，查真实源码或改代码才派 Mac；
  3. 写文案草稿留端侧，读/发钉钉或处理本地办公文档才派 Mac（WorkBuddy）；
  4. App 自身突发报错/崩溃不静默派单，展示「🩺 一键转交 Antigravity 诊断修复」按钮，点击或口头确认后再派单。

---

## 4. 子系统二：可配置多 Agent 路由矩阵（`AgentRoutingPolicy`）

### 4.1 协议与策略文件 Schema（`~/.one_more_step/routing_policy.json`）

```ts
export type AgentTaskCategory =
  | "oms_self_heal"
  | "coding_core"
  | "coding_parallel_review"
  | "office_collab"
  | "general";

export type QuotaFallbackMode = "ask_before_fallback" | "auto" | "off";

export interface AgentCategoryRule {
  primary: AgentBackendType;
  fallback?: AgentBackendType;
  strictPin: boolean;
}

export interface AgentProjectBinding {
  projectKey: string;         // 仓库名或绝对路径，如 "one_more_step"
  aliases: string[];          // 自然语言别名，如 ["oms", "青简", "咫尺"]
  backend: AgentBackendType;
  strictPin: boolean;
  note?: string;
}

export interface AgentRoutingPolicy {
  version: 1;
  defaultBackend: AgentBackendType;
  enabledBackends: AgentBackendType[];
  quotaFallbackMode: QuotaFallbackMode;
  lowQuotaThresholdPercent: number; // 默认 10
  categoryRules: Record<AgentTaskCategory, AgentCategoryRule>;
  projectBindings: AgentProjectBinding[];
  updatedAtMs: number;
}
```

**出厂默认策略**：
- `defaultBackend`: `"agy"`
- `enabledBackends`: `["agy", "codex", "workbuddy", "opencode"]`
- `quotaFallbackMode`: `"ask_before_fallback"`, `lowQuotaThresholdPercent`: `10`
- `categoryRules`:
  - `oms_self_heal`: `{ primary: "agy", fallback: "codex", strictPin: true }`
  - `coding_core`: `{ primary: "agy", fallback: "codex", strictPin: false }`
  - `coding_parallel_review`: `{ primary: "codex", fallback: "agy", strictPin: false }`
  - `office_collab`: `{ primary: "workbuddy", fallback: "agy", strictPin: false }`
  - `general`: `{ primary: "agy", fallback: "codex", strictPin: false }`
- `projectBindings`:
  - `{ projectKey: "one_more_step", aliases: ["oms", "青简", "咫尺", "onemorestep", "one_more_step"], backend: "agy", strictPin: true, note: "OMS 自身诊断修复与自我进化固定交由 Antigravity" }`

### 4.2 五级确定性路由解析器（`AgentRoutingResolver`）

改造 `mac_agent_dispatch` 工具参数：
- `explicitBackend`（可选）：仅当用户当轮**明确点名**指定某个 Agent 时填写；否则留空（**不再默认 `"codex"`**）。
- `taskCategory`（推荐必填）：`oms_self_heal | coding_core | coding_parallel_review | office_collab | general`。
- `projectQuery`（可选）：项目名、别名或路径关键词。

`AgentRoutingResolver.resolve(input, policy, projects, sessions, quotas)` 严格按以下优先级输出 `{ backend, workspacePath, strictPin, reason, fallbackWarning? }`：
1. **原位接续优先**：若传入 `sessionId` 且匹配到已有会话，强制沿用该会话原 `backend` 与 `workspacePath`；
2. **当轮显式点名**：若 `explicitBackend` 非空且在允许集合内，采用该后端（`reason = "用户本轮指定"`）；
3. **项目目录硬绑定**：若 `projectQuery` 或解析出的 `workspacePath` 命中 `policy.projectBindings`，采用绑定后端（如 `one_more_step` → `agy`，`strictPin = true`）；
4. **任务类别规则**：采用 `policy.categoryRules[taskCategory].primary`（若未传类别则视为 `general`）；
5. **全局默认后端**：回落 `policy.defaultBackend`（`agy`）。

**配额感知检查**：
- 若解析出的目标后端在最近 `AgentQuotasSnapshot` 中最低剩余窗口 `< lowQuotaThresholdPercent` 或 `available == false`：
  - 当 `strictPin == false && quotaFallbackMode == "auto"` 且存在可用 `fallback`：自动切至 `fallback` 并在卡片标注「主引擎配额紧张，已自动切至 Codex」；
  - 当 `strictPin == true` 或 `quotaFallbackMode == "ask_before_fallback"`：仍优先使用目标后端（或在 `available == false` 时阻断），并在卡片附带低配额预警与「一键改派备用 Agent」按钮。

### 4.3 三端可配置入口与 RPC 契约
- **Mac RPC & CLI**：
  - 新增 `agent.routing.get` / `agent.routing.save`（经 LAN/WAN/IPC 通用）；
  - 新增 `oms routing show | set-default <backend> | bind-project <key> <backend> [--strict] | set-category <cat> <backend>` CLI 子命令。
- **Android 设置页**：
  - 在 `CockpitSettingsModal` 中新增「**智能体路由**」配置区（或第五 Tab / 模型矩阵二级卡片），支持可视化调整：全局主力、5 类任务主/备映射、项目绑定增删改、配额兜底策略。
- **对话口头改配置**：
  - 新增 `routing_policy_manage` 原生工具（支持 `get`、`set_default`、`set_category`、`bind_project`、`unbind_project`、`set_quota_mode`），修改后立即生效于本地缓存并异步同步至 Mac（离线入队）。
- **透明盯办卡与改派回流**：
  - `AssistantRichCardModel`（`kind = "remote_agent"`）展示 `routingReason`（如 `项目绑定 one_more_step → Antigravity`），并在卡片操作栏提供「改派其他 Agent」按钮；用户手动改派后自动记录偏好信号并提示是否写入项目绑定。

---

## 5. 子系统三：OMS 自我诊断与自我进化闭环

1. **轻量诊断快照（`OmsDiagnosticSnapshot`）**：
   - 自动记录 App `versionName/versionCode`、当前屏幕/Tab、最近 5 条关键事件面包屑（工具名/RPC 名/耗时/错误码，严禁包含 API Key、Token 或聊天私密正文）、传输通道状态、以及最近一次异常类型与堆栈前 20 行。
   - 注册轻量未捕获异常钩子，在崩溃重启后从 `last_crash_diagnostic.json` 读取一次性摘要供用户决定是否转交。
2. **触发与确认流**：
   - 对话产生 `status == "ERROR"` 气泡、工具调用失败、或检测到上次崩溃摘要时，UI 展示 **「🩺 一键转交 Antigravity 诊断修复」** 动作条（不静默派单）。
   - 用户点击按钮或口头确认（如「帮我修一下这个报错」）后，组装标准化诊断 Prompt，强制调用 `mac_agent_dispatch(taskCategory="oms_self_heal", projectQuery="one_more_step", ...)`，精准派往 **Antigravity · `one_more_step`**。
   - Prompt 内置工程约束：先定位根因、最小改动修复、补充单测并跑通测试、不得破坏现有配对密钥或用户本地数据。
3. **验收闭环**：
   - 派发即挂实时盯办卡；Antigravity 完工后 `omsd` 经实时通道 + `wan-relay v2` 密文信箱推送通知/耳机播报，用户手机端直接查看 `agent.session.diff` 验收改动。

---

## 6. 子系统四：随身助理记忆引擎 V2（Structured Dual-Speed Living Memory）

### 6.1 六维结构化画像 Schema（兼容旧版 `secretary_state.json`）

```ts
export type MemoryDimension =
  | "identity"
  | "style"
  | "workflow"
  | "projects"
  | "habits"
  | "people";

export interface ProfileMemoryEntry {
  id: string;
  text: string;
  dimension: MemoryDimension;       // 旧条目自动迁移归类（默认 "workflow" 或关键词归类）
  confidence: number;               // 0.35 ~ 1.0；manual/explicit 默认 0.95，auto 首次 0.60，每强化 +0.12
  pinned: boolean;                  // 核心常驻置顶
  source: "manual" | "auto" | "explicit_tool" | "behavior";
  originDetail?: string;
  observations: number;
  supersededFromId?: string;        // 记录替代的旧条目 ID，便于透明溯源
  createdAtMs: number;
  lastSeenAtMs: number;
}
```

### 6.2 Delta 冲突覆写机制（`secretary.memory.evolve_v2`）

蒸馏与演进统一采用结构化 Delta 契约，彻底解决新旧偏好打架：
```ts
export interface MemoryDeltaOp {
  op: "add" | "update" | "reinforce" | "forget";
  id?: string;                      // update / reinforce / forget 时的目标 ID
  text?: string;                    // add / update 时的精炼内容（<= 100 字）
  dimension?: MemoryDimension;
  confidence?: number;
  pinned?: boolean;
  source?: "manual" | "auto" | "explicit_tool" | "behavior";
  originDetail?: string;
}
```
- `update`：按 `id`（或高相似旧条目）原位更新 `text` / `dimension`，保留 `createdAtMs`，递增 `observations`，写入 `supersededFromId`；不会产生两条互相矛盾的偏好；
- `forget`：删除目标条目并把旧指纹写入 `forgottenFingerprints` 防复活墓碑；
- 上限扩容与保护：结构化画像总上限提升至 `64` 条，按维度均衡保护，**永不自动淘汰 `pinned` 或 `source === "manual" | "explicit_tool"` 条目**；`working_memory` 条目携带 `updatedAtMs`，超过 `14 天`未强化自动淡出。

### 6.3 四路触发 + 离线待同步队列
1. **即时显式工具 `memory_manage`**：
   - 注册到 `AssistantToolCatalog`：`action: "remember" | "correct" | "forget" | "list"`，附带 `content`、`dimension`、`targetQuery`、`pin`。
   - 用户说出「记住我周三晚上不排会」「以后回复先给结论」「忘掉之前那条偏好」时，本轮立刻写入本地缓存 + 同步 Mac（或入离线队列），并在回复气泡下挂载紧凑可撤销的「🧠 已记住 / 已更新」微卡片。
2. **单轮高信号轻量快检（`MemorySignalDetector`）**：
   - 每轮非无痕对话结束后执行零延迟本地正则/关键词判定（如命中「记住/以后/习惯/我一般/主力用/不要再/我叫/我在做/决定用…」等显式信号，或对话轮次间隔切换新线程时），命中即异步触发增量演进，不再苦等满 3 轮。
3. **跨端行为信号回流（只读、零 Vault 写入）**：
   - **改派纠偏回流**：用户在盯办卡上手动把任务改派到另一 Agent 时，写入低噪 `behavior` 偏好观察（连续 2 次同类改派后主动建议固化为路由规则）；
   - **Mac 活跃会话只读主题同步**：Mac 端 `SecretaryCore` 从 `AgentSessionHub.listSessions()` 最近 72 小时会话的 `title + projectDisplayName + backend` 中只读聚合 3~5 条「近期桌面焦点」（绝不读取敏感会话正文、绝不写 `VAULT_ROOT`），随 `secretary.brief` 下发给手机。
4. **户外离线队列（`pending_memory_evolutions`）**：
   - Android `ChatMemoryRepository` SQLite 升级至 `DB_VERSION = 3`，新增 `pending_memory_evolutions (op_id PRIMARY KEY, mac_id, payload_json, created_at_ms)`。
   - 任何端侧触发的 `memory_manage` 或增量蒸馏均**先立即合入手机本地画像快照**（立刻在下一句生效），同时在离线时入队，连上 Mac 后随 `flushPendingSyncToMac()` 幂等回放至 `secretary.memory.evolve_v2`。

### 6.4 动态分层 Prompt 注入与记忆中心 UI
- **`buildSecretaryMemoryPromptBlock(currentUserQuery, recentTurns)`**：
  - 总预算约 `350 tokens`，按两层拼装：
    1. **常驻核心层（Core Anchors，≤ 8 条）**：优先选取 `pinned == true`、`manual / explicit_tool` 及 `identity / style / workflow` 中按 `confidence * log(observations + 1)` 排序的最高分条目；
    2. **话题动态召回层（Topic Recall，≤ 5 条）**：提取当前提问与最近 2 轮的中英文关键词，对剩余长期画像、近期工作焦点（含 Mac 桌面焦点）和未闭环事项进行词项命中 + 时效衰减打分，仅把最相关的条目动态顶入上下文。
- **记忆中心升级（`MemoryCenterScreen.kt`）**：
  - 增加按 6 大维度筛选胶囊（全部 / 置顶 / 身份 / 表达 / 工作流 / 项目 / 习惯 / 人际 / 近期焦点 / 知识库）；
  - 每条卡片显示维度徽标、置信度/观察次数、置顶星标切换与一键编辑/遗忘。

---

## 7. 实施拆分与验证策略

为保证每一步都可独立测试和交付，拆分为两个按顺序落地的子计划：
1. **Plan 1 — 可配置多 Agent 路由与 OMS 自我进化闭环**：`docs/superpowers/plans/2026-11-30-configurable-agent-routing.md`
2. **Plan 2 — 随身助理结构化双速记忆引擎 V2**：`docs/superpowers/plans/2026-11-30-living-memory-v2.md`

**端到端验收基线**：
- Mac 侧全量单测：`bun test mac-host shared-protocol`（覆盖策略持久化、五级路由解析、配额兜底、6 维画像迁移、Delta 冲突覆盖、防复活墓碑、Mac 活跃主题聚合）；
- Android 侧全量单测与编译：`bun run test:android`（覆盖 `AgentRoutingResolver`、`OmsDiagnosticSnapshot`、`MemorySignalDetector`、离线队列回放、动态分层记忆注入、`AssistantAgentLoop` 新工具调用）。
