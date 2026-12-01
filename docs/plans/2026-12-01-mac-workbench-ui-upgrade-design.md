# Mac 端 OMS 工作台界面升级设计方案

> 日期：2026-12-01  
> 状态：已确认定稿  
> 目标范围：`mac-host`（本地 Web 工作台 + REST API + `oms-mac-hud` 原生菜单栏与独立桌面窗口）

---

## 1. 背景与目标

当前 Mac 端存在两套界面：
1. **原生菜单栏 HUD（`mac-host/mac-hud/main.swift`）**：仅提供菜单栏图标、悬浮 Toast 和 3-Tab 窄弹窗（投递箱 / 手机镜像 / 微信尺素），缺少配置与高阶能力入口。
2. **本地 Web 控制台（`mac-host/src/inbox/inbox-web-dashboard.ts`）**：单文件 2892 行 inline HTML/CSS/JS，仅暴露「手机协同流 / 微信尺素 / 尺素配置」3 个 Tab，视觉风格偏早期工具页，且大量 v3.6–v4.3 已上线能力在 Mac 端界面完全不可见或不可配置。

### 升级目标
- **形态合一**：保留轻量菜单栏常驻 HUD 与悬浮 Toast，点击菜单栏项直接唤起**原生独立工作台窗口（`NSWindow` + `WKWebView`）**，同时保持 `http://127.0.0.1:<port>/dashboard` 浏览器访问完全一致。
- **视觉升级**：采用 **macOS 原生精致工作台风**（参考 Linear / Raycast / Apple 系统设置），毛玻璃侧边栏、清晰卡片层级、自动跟随系统浅色/深色（`prefers-color-scheme`）并支持手动切换。
- **全功能覆盖**：将已上线的多智能体调度与路由配置、活记忆 V2、简报与待办、知识库检索、EPUB 书架、三通道连接诊断、防休眠策略、AirPods 精细设置、神经 TTS 音色、通讯录/SIM/远程解锁、Mac 遥控权限状态、微信尺素与钉钉集成全面可视化。
- **零外部构建依赖**：保持 `mac-host` 纯 Bun + TypeScript + Swift 轻量架构，不引入 React/Vite 构建链，改动即生效且完全向后兼容既有契约与回归测试。

---

## 2. 信息架构与视觉系统

### 2.1 桌面工作台布局
- **左侧毛玻璃导航栏（宽 220px，可折叠）**：
  - 顶部区域（适配 `fullSizeContentView` 红黄绿窗口按钮留白）：`青简 · 咫尺 OMS` 品牌标识 + 实时连接通道状态胶囊（`LAN 直连` / `BLE 近场` / `WAN 跨网` / `离线` + 延迟 ms）。
  - **6 个主导航入口**：
    1. `总览与手机`（Overview & Device）
    2. `收件箱`（Inbox，含未读角标）
    3. `智能体与路由`（Agents & Routing）
    4. `微信尺素`（WeChat Chisu）
    5. `记忆与知识`（Memory & Knowledge）
    6. `设置与诊断`（Settings & Diagnostics）
  - 底部状态区：手机电量/型号摘要、防休眠模式状态、全局命令面板触发（`⌘K` 快速跳转模块/搜索笔记/执行高频操作）。
- **右侧主工作区**：
  - 顶部轻量工具栏（当前模块标题、筛选控件、主要操作按钮）。
  - 主内容区采用卡片网格 / 主从分栏；长内容（文章阅读、Agent 会话轨迹、Git Diff、Vault 文档预览）使用**双栏或右侧滑出抽屉**，不跳页打断上下文。

### 2.2 视觉设计系统（Tokens）
- **自动浅/深色双主题**：
  - **浅色**：画布 `#F5F5F7`，侧边栏半透明浅灰，卡片 `#FFFFFF`，1px 细边框 `rgba(0,0,0,0.08)`，主强调色 `#0071E3`。
  - **深色**：画布 `#111215`，侧边栏 `#16181D`，卡片 `#1B1E24`，1px 细边框 `rgba(255,255,255,0.08)`，状态语义色（绿/琥珀/红）仅用于真实健康态。
- **字体与图标**：系统原生字体栈（`-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC"`）、等宽数字 `tabular-nums`、统一线性 SVG 图标。

---

## 3. 六大工作区功能明细

### 3.1 总览与手机（Overview & Device）
- **状态顶栏卡片**：连接通道与延迟、手机电量/充电态、前台 App、Wi-Fi/网络、AirPods 当前归属与一键切换（`切到 Mac` / `切到手机`）、Mac 遥控辅助功能权限（TCC）状态灯。
- **实时同屏 & 远程操控**：
  - 嵌入式手机同屏抽屉 + 一键打开 `/mirror` 独立小窗。
  - 分组快捷操作：系统导航（桌面/返回/多任务/锁屏）、音量与找手机、常用 App 启动器、截屏回传、剪贴板双向同步、推送 APK OTA 升级、通讯录快捷拨号 / 语音播报 / 打开网址。
- **反向投递 Composer**：一键推送文字/Markdown/链接到「手机时间流」「手机微信」或「手机剪贴板」。

### 3.2 收件箱（Inbox）
- 标签筛选（全部 / 验证码 / 默认 Inbox / 存知识库 / 我有想法 / 修 UI 报错 / 浏览器直传）+ `仅看未处理` + 实时搜索 + `清理已处理`。
- 验证码大号等宽一键复制胶囊；图片/PDF/音视频支持内联灯箱预览、Finder 定位、AI 语音转写、单条标记已处理与删除。

### 3.3 智能体与路由（Agents & Routing）
- **四端配额与健康总览**：`Antigravity (agy)`、`Codex`、`WorkBuddy`、`OpenCode` 可用态、配额水位条及「一键修复桌面可见性（`reconcileDesktopVisibility`）」。
- **活跃会话流与详情抽屉**：按后端/工作区筛选会话；点击查看会话轨迹与 **Unified Git Diff**（增删高亮）；支持原位续聊、发起新任务、取消运行中会话。
- **可视化路由策略编辑器（`routing_policy.json`）**：
  - 默认后端、启用后端开关、低配额阈值滑条（1–50%）与回退模式（`ask_before_fallback` / `auto` / `off`）。
  - 任务类别路由表（`oms_self_heal` / `coding_core` / `coding_parallel_review` / `office_collab` / `general`）：主后端、备选后端、严格锁定开关。
  - 项目硬绑定列表：可视化增删改 `projectKey`、`aliases`、`backend`、`strictPin`、`note`。

### 3.4 微信尺素（WeChat Chisu）
- 三合一子视图：文章收件箱 / 微信速记与对话 / 定时提醒与早报 + 顶部粘贴链接抓取。
- 双栏阅读器：初筛摘要 / 原文 / 分析报告切换、富文本 / Markdown 源码切换、一键复制与「推到手机朗读」。
- 尺素模型与路由配置入口联动设置中心。

### 3.5 记忆与知识（Memory & Knowledge）
- **今日简报与待办**：展示 `buildTodayBrief()` 摘要与主动提醒；待办/承诺列表支持勾选完成、新增与删除。
- **活记忆中心（Living Memory V2）**：分栏展示长期画像记忆与工作记忆（Working Memory），支持新增、编辑与删除。
- **知识库检索与 EPUB 书架**：全文检索本地 Vault、内联预览 Markdown 文档、一键重建索引；展示已导入 EPUB 书单并支持导入本地 EPUB。

### 3.6 设置与诊断（Settings & Diagnostics）
Apple 系统设置风格「左侧分组 + 右侧表单」：
- **连接与诊断**：LAN / BLE / WAN 三通道实时状态、一键运行 `WAN Doctor`、WAN Relay 地址配置、无线安装/配对入口（`/install`）。
- **防休眠与离席守卫**：`stayAwakePolicy` 模式切换（关闭 / 常开 / 智能离席守卫）与实时 `caffeinate` 状态。
- **同步与自动化**：剪贴板自动复制、图片自动弹窗预览、验证码自动同步、微信伴读自动入手机流、蓝牙桥接与微信桥接开关。
- **AirPods 与音频**：AirPods 自动切换开关、切换时暂停对端开关、`preferredAirpodsMac`、9 种内置神经 TTS 音色选择。
- **手机辅助与安全**：默认 SIM 卡槽、通讯录增删改、远程解锁（PIN/九宫格状态与安全更新）、Mac 遥控（`oms-mac-ctl`）辅助功能权限检测。
- **扩展集成**：微信尺素配置（内嵌/联动 `/wechat/config`）与钉钉插件（DingTalk）配置。

---

## 4. 代码架构、API 契约与安全边界

### 4.1 目录结构
```text
mac-host/src/workbench/
├── workbench-server.ts        # 统一 HTTP 路由入口（委托兼容原 handleDashboardHttpRequest）
├── api-agents.ts              # 多智能体、配额、Git Diff、路由策略接口
├── api-knowledge.ts           # 简报、待办、活记忆、Vault 检索、EPUB 接口
├── api-settings.ts            # 全量 OmsHostConfig、防休眠、诊断、TCC 权限接口
└── ui/
    ├── index.html
    ├── styles/
    │   ├── tokens.css
    │   ├── layout.css
    │   └── components.css
    └── scripts/
        ├── app.js
        ├── api.js
        ├── views/
        │   ├── overview.js
        │   ├── inbox.js
        │   ├── agents.js
        │   ├── wechat.js
        │   ├── knowledge.js
        │   └── settings.js
        └── components/
            ├── markdown.js
            └── diff-viewer.js
```

`mac-host/src/inbox/inbox-web-dashboard.ts` 保持对外导出签名不变，委托给 `workbench-server.ts`，完整保留 `/dashboard`、`/inbox`、`/mirror`、`/api/inbox/*`、`/api/wechat/*` 与所有既有测试契约。

### 4.2 新增 `/api/workbench/*` REST 接口
- **智能体与路由**：
  - `GET /api/workbench/agents/overview`
  - `GET /api/workbench/agents/session?backend=...&id=...`
  - `POST /api/workbench/agents/action`（`start` / `continue` / `cancel` / `reconcile_visibility`）
  - `PUT /api/workbench/routing`
- **记忆与知识**：
  - `GET /api/workbench/knowledge/overview`
  - `POST /api/workbench/knowledge/commitment`
  - `POST /api/workbench/knowledge/memory`
  - `GET /api/workbench/knowledge/vault/search?q=...`
  - `GET /api/workbench/knowledge/vault/doc?path=...`
  - `POST /api/workbench/knowledge/vault/reindex`
  - `GET /api/workbench/knowledge/books`
  - `POST /api/workbench/knowledge/books/import`
- **设置与诊断**：
  - `GET /api/workbench/settings`
  - `POST /api/workbench/settings`
  - `GET /api/workbench/diagnostics`
  - `POST /api/workbench/diagnostics/wan-doctor`

### 4.3 安全边界
- **严格回环隔离**：所有 `/workbench/*` 与 `/api/workbench/*` 仅允许 `127.0.0.1` / `::1` / `localhost`。
- **严格 CSP 与 XSS 防护**：同源 `/workbench/assets/*` 静态加载；禁止内联事件处理器，统一采用 `data-action` / `data-item-action` 事件委托；Markdown 与 Diff 输出严格转义。
- **路径 containment 与敏感字段脱敏**：静态资源、附件、Vault 文档强制规范化路径防穿越；`unlockPin`、`unlockPattern`、钉钉 `appSecret`/token 仅返回配置状态或脱敏掩码，仅在用户提交新值时覆写。

---

## 5. 原生窗口（`oms-mac-hud`）生命周期与容错

- **IPC 扩展**：`MacHudServer` 的 `HudStatusPayload` 补充 `dashboardUrl`，原生壳严格校验回环 URL。
- **原生工作台窗口**：
  - 可缩放 `NSWindow`（默认 `1180×780`，最小 `920×620`，`setFrameAutosaveName("OmsWorkbenchWindow")` 持久化窗口位置尺寸）。
  - `fullSizeContentView` + `titlebarAppearsTransparent = true`，红黄绿按钮自然融入侧边栏顶部。
  - 菜单栏项与右上角 Toast 点击直接唤起窗口并通过 `window.omsNavigate(route)` 无刷新切至目标模块或条目；关闭窗口仅 `orderOut` 保持后台秒开。
  - `WKNavigationDelegate` 限制仅 `127.0.0.1` 同源路由在窗口内打开，外部链接调用 `NSWorkspace.shared.open` 交由默认浏览器。
- **容错降级**：`omsd` 断连或 Mac 休眠唤醒时自动展示原生重连提示并恢复；手机离线、微信尺素未启动或无数据时模块独立降级，不影响其他功能。

---

## 6. 测试与验收计划

1. **零回归**：`bun test mac-host shared-protocol`、`bun run typecheck`、`bun run build:hud` 全量通过。
2. **新增测试**：
   - `mac-host/tests/workbench-api.test.ts`：覆盖 Agents/Routing、Knowledge/Memory/Vault、Settings 脱敏与持久化、Diagnostics、回环限制与路径防穿越。
   - `mac-host/tests/workbench-ui-security.test.ts`：覆盖 `/dashboard` 严格 CSP Header、静态资源 MIME 与安全头。
   - 补充 `oms-mac-hud` 窗口构造与 `dashboardUrl` 校验测试。
3. **本机视觉验收**：编译重启 `oms-mac-hud`，在浅色与深色模式下逐页验收全部 6 个工作区与菜单栏快捷跳转。
