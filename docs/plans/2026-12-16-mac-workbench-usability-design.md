# Mac 端工作台与菜单栏 HUD 易用性系统优化设计（P0 / P1 / P2）

日期：2026-12-16  
范围：`mac-host/src/agent/`、`mac-host/src/inbox/`、`mac-host/src/daemon/`、`mac-host/src/hud/`、`mac-host/src/workbench/`、`mac-host/mac-hud/main.swift`、`android-app/.../ScreenshotPillController.kt`

## 背景与目标

基于对 Mac 端原生菜单栏 HUD（`oms-mac-hud`）与 Web 工作台的全面诊断，用户日常高频痛点集中在三类体验断层：
1. **智能体任务状态不准且不实时**：Codex/OpenCode/Antigravity/WorkBuddy 的运行状态误报、缺少全局运行中角标、列表不展示最新进展且不会自动刷新；
2. **收件箱处理链路断裂**：缺少批量「全部标为已处理」、HUD 浮窗不能直接点「已处理」、工作台操作后菜单栏角标与侧栏徽标不同步、图片不能一键复制到剪贴板；
3. **截屏误判为 UI 报错 & 小米聚合验证码重复**：手机截屏默认贴上 `ui_bug` 标签，且小米短信聚合通知（`[2条]`）导致同条验证码重复落库两份。

按 P0 → P1 → P2 顺序分阶段落地，每阶段配套单元测试与原生 HUD 编译验证。

---

## P0：核心高频痛点修复（本阶段立即交付）

### P0.1 四端智能体任务状态准确度与实时可见性
- **Codex (`parseCodexRolloutFile`)**：显式解析 `event_msg` 中的 `task_started` / `task_complete` / `turn_aborted` 事件并缓存 `turnActive` 标记；结束的回合显示 `completed`，中止显示 `failed`，仅当 `turnActive` 且 10 分钟内有写入时显示 `running`（无事件的老日志保留 20s 兜底）。
- **OpenCode (`scanOpenCodeSessions`)**：不再硬编码 `"completed"`，改为联合查询每个会话最新一条 `message` 的 JSON（`role` / `time.completed` / `finish` / `error`），识别 `running` / `failed` / `completed`。
- **Antigravity (`parseAgyTranscript` / `enrichAgySessionWithMeta`)**：解析最后一步是否为未闭合的用户提问或工具调用，并以 `conversation_summaries.db` 的实时状态为准（兼顾写入时间差）。
- **WorkBuddy (`scanWorkBuddySessions`)**：对超 15 分钟无活动的陈旧 `running`/`in_progress` 记录降级为 `idle`，避免崩溃残留挂死状态。
- **全局运行状态与实时界面**：
  - `AgentSessionHub.getRunningAgentsSummary()`（4 秒缓存 + 任务启停时失效）暴露活跃运行中任务列表与数量；
  - `daemon.getWorkbenchSummary()` 返回 `runningAgentsCount` 与 `runningAgents`，侧栏「智能体与路由」显示绿色动态角标；
  - `HudStatusPayload` 透传 `runningAgentsCount` / `runningAgentsSummary`，菜单栏右键顶部状态区与 Tooltip 实时展示运行中智能体；
  - `views/agents.js` 升级：中文化状态标签（运行中脉冲绿 / 已完成 / 待命 / 等待审批 / 失败）、卡片展示项目名与最新摘要 `lastSummary`、额度卡片展示 `creditsSummary`、按钮改名为「同步桌面会话」、在 `agents` 页面开启 5 秒自动轮询（隐藏/离开自动停止，保留输入框草稿并同步更新运行中的详情抽屉）。

### P0.2 收件箱与 HUD「一键已处理」闭环 + 一键复制图片
- **`InboxManager`**：新增 `markAllProcessed(tag?: string): number` 与 `updateItemTag(itemId, intentTag)`。
- **状态同步闭环**：
  - `inbox-web-dashboard.ts` 新增 `mark_all_processed`、`update_tag`、`copy_image_clipboard` 动作，并在每次状态变更后调用 `daemon.syncMacHudState?.()`；
  - `oms-daemon.ts` 新增 `copyImageToMacClipboard(absPath)`（基于 Swift/AppKit 或 `osascript` 将图片与文件写入系统剪贴板，测试隔离下安全跳过），并处理 HUD IPC `mark_all_processed` 与 Daemon IPC `inbox.mark_all_processed` / `inbox.update_tag`；
  - `views/inbox.js` 新增顶部「全部标为已处理」、图片卡片「复制图片」、卡片内联标签切换器、快捷「转给智能体」按钮；点击复制验证码自动标为已处理；所有写操作后立即调用 `ctx.refreshStatus?.()` 刷新侧栏角标；
  - `mac-hud/main.swift`：右上角非抢焦点 Toast 卡片新增 `✓ 已处理` 按钮（直接发送 `mark_processed` 并收起弹窗）；Toast 复制验证码时自动标为已处理；右键菜单将「清除菜单栏未读角标」升级为「✓ 全部标为已处理」（真正写库同步）。

### P0.3 停止将手机截屏默认归类为 `ui_bug` + 小米 `[2条]` 验证码去重
- **Android 端 (`ScreenshotPillController.kt`)**：截屏悬浮胶囊默认标签改为 `"default_inbox"`，仅用户主动选择「修 Bug」或手动切换标签时才使用 `ui_bug`。
- **Mac 端展示 (`inbox.js` + `main.swift`)**：`default_inbox` 下的截屏图片（标题含 `手机截屏` 或文件名含 `Screenshot`）展示中性标签「截屏」，不再标红「UI 报错」；用户可在收件箱卡片上 1-click 改标为「UI 报错 / 知识库 / 灵感 / 收件箱」。
- **验证码聚合去重 (`InboxManager.findRecentDuplicateOtp`)**：`normalizeBrand` 过滤小米/Android 通知聚合前缀（如 `2条`、`3条未读`、`短信`、`信息`），避免同一条短信因通知栏聚合拆成两条重复记录。

---

## P1：实时事件推送、总览重构与键盘交互提效

1. **轻量级 SSE 实时推送 (`/api/workbench/events`)**：由 `OmsDaemon` 广播 `inbox_updated`、`agent_updated`、`wechat_updated`、`mail_updated`、`status_updated`，前端 `app.js` 订阅后按当前页面防抖刷新并立即更新侧栏徽标（取代机械 15s 盲轮询）。
2. **「总览与手机」首屏重构 (`overview.js`)**：顶部优先呈现「运行中智能体实时卡片」+「最近 5 条未处理收件箱（一键复制/标为已处理）」+「连接与快捷状态」，保留现有全部遥控按钮（低频遥控保持折叠）以兼容现有自动化回归测试。
3. **键盘回车与无打扰交互**：为邮箱搜索、微信 URL 录入、待办添加、智能体续聊/派发（⌘+Enter）补全回车提交；收件箱卡片删除与清理减少不必要的阻塞弹窗或提供更清晰反馈。

---

## P2：侧栏结构精简、措辞统一与历史遗留清理

1. **侧栏分组精简 (`index.html` / `layout.css` / `app.js`)**：将高频核心区（总览、收件箱、智能体、手机镜像）与信息助理区（微信尺素、邮箱助理、记忆与知识）及工具区（Google Flow、设置与诊断）用清晰轻分组隔开，提升扫视效率。
2. **措辞统一**：将残留的「邮箱秘书」「数字秘书」统一为「邮箱助理」「随行助理 / AI 助理」，与 Android v4.7.0 保持一致。
3. **菜单栏精简**：调整 `oms-mac-hud` 右键菜单层级，将旧版 AppKit 悬浮面板移至次级项并保持现有 Swift 窗口构造回归测试完整通过。
