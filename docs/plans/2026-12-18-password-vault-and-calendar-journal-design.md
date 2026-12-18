# 双端账号密码本（Password Vault）与日历记事（Calendar Journal）设计文档

日期：2026-12-18  
适用端：Mac 端工作台与守护进程（`mac-host` + `oms-mac-hud`）、Android 手机端（`android-app`）、共享协议（`shared-protocol`）

## 1. 背景与目标

为「青简·咫尺（OneMoreStep）」新增两项日常高频个人生产力能力，并保证 **Mac 端与手机端体验完整、完全离线可用、连上即双向加密同步**：
1. **账号密码本（Password Vault）**：保存、检索、查看、一键复制各类账号密码，支持强密码生成与分类置顶；静态加密存储，无独立主密码，默认掩码隐藏，手机端支持可选系统指纹/锁屏保护，严禁泄露给 AI 对话上下文。
2. **日历记事（Calendar Journal）**：轻量手账型日历记录，支持在同一天添加多条记录（正文、可选时间如 `14:30`、分类色签、可选完成勾选），提供 **月历网格 / 时间线列表 / 跨月检索与分类** 三种呈现方式，并支持 **随行助理一句话代记与查询**。

## 2. 总体架构与双向同步协议（方案 A：双端本地存储 + LWW 墓碑合并）

- **离线优先**：Mac 与手机各自本地持久化；无网络或未连 Mac 时，手机端依然可完整查看、新增、修改、删除。
- **增量/全量幂等合并**：复用 OMS 现有已认证 E2E 加密信道（LAN / BLE / WAN）：
  - `vault.secrets.sync`：手机上行本地全部条目（含软删除墓碑），Mac 按每条 UUIDv7 `id` 执行 **Last-Write-Wins**（比较 `updatedAtMs`，软删除 `deletedAtMs` 参与竞争），返回权威合并集并落盘；手机写回合并结果。
  - `calendar.journal.sync`：同理按 `id` + `updatedAtMs` / `deletedAtMs` 双向合并。
  - 软删除墓碑保留 30 天后可在压缩时清理，防止已删条目在旧设备重连时复活。
- **实时通知**：
  - Mac 端发生变更时，通过 SSE `/api/workbench/events` 广播 `topic: "secrets"` 或 `"calendar"` 刷新工作台，并在手机在线时向手机发送 `vault.secrets.updated` / `calendar.journal.updated` 触发即时同步。
  - 手机端在打开页面、完成本地写操作、以及通道重连成功时触发静默合并。

## 3. 账号密码本设计

### 3.1 数据模型（`SecretVaultItem`）
- `id: string` (UUIDv7)
- `title: string`（站点/服务名）
- `category: "work" | "finance" | "server" | "social" | "subscription" | "other"`
- `username: string`（账号/邮箱/手机号）
- `password: string`（密码）
- `url?: string`
- `notes?: string`
- `tags: string[]`
- `pinned: boolean`
- `createdAtMs: number`
- `updatedAtMs: number`
- `deletedAtMs?: number`

### 3.2 安全边界
- **Mac 端**：`~/.one_more_step/personal_vault/secrets.enc.json`（整包 AES-256-GCM 加密，`0o600` 原子写入，独立 256-bit 密钥文件 `vault.key` `0o600`）。REST API 严格限制于本机回环（`127.0.0.1` / `::1`）且校验 `sec-fetch-site`。
- **Android 端**：基于 `AndroidKeyStore` 硬件 AES-256-GCM 加密存入私有 SharedPreferences / 加密文件，明文永不落盘。支持开启「查看/复制密码需系统生物识别或锁屏验证」（Android 原生 `BiometricPrompt`，`BIOMETRIC_STRONG | DEVICE_CREDENTIAL`）。
- **防窥与剪贴板保护**：列表与详情默认掩码（`••••••••`）；复制密码支持 30 秒自动清空剪贴板（比对剪贴板未被新内容覆盖后才清空）。
- **AI 隔离**：密码本不接入任何 LLM Prompt、记忆镜像或随行助理工具。

## 4. 日历记事设计

### 4.1 数据模型（`CalendarJournalEntry`）
- `id: string` (UUIDv7)
- `date: string`（`YYYY-MM-DD`）
- `timeHint?: string`（可选 `HH:mm`）
- `content: string`
- `category: "work" | "life" | "important" | "study" | "health" | "other"`
- `done?: boolean`（`undefined` 或 `false`/`true`，勾选切换）
- `source: "manual" | "assistant"`
- `createdAtMs: number`
- `updatedAtMs: number`
- `deletedAtMs?: number`

### 4.2 呈现方式与交互
1. **月历网格视图**：7 列标准月历，支持上月/下月/今天；Mac 端格子内显示彩色色条 + 前 2–3 条记录摘要与总条数，手机端显示彩色圆点 + 条数；点击任意日期展开当天完整条目列表与一键追加输入框。
2. **时间线列表视图**：按选定月份分日展示全部记录，适合快速浏览与复盘。
3. **跨月检索与分类视图**：关键词搜索 + 分类色签过滤 + 完成状态筛选，点击结果可直接跳到对应日期。

### 4.3 随行助理代记工具
- 手机端 `AssistantToolRegistryAndDispatcher` 新增：
  - `calendar_journal_add(date?, timeHint?, content, category?)`：缺省日期自动补为今天，写入本地日历记事并静默同步 Mac。
  - `calendar_journal_list(month?, date?, category?, query?)`：查询指定月份/日期/关键词的日历记录供助理汇总回答。

## 5. 双端导航入口

- **Mac 端**：工作台侧栏「信息助理」分组新增 `密码本`、`日历记事`；支持 `⌘K` 快速跳转；菜单栏 `oms-mac-hud` 右键新增快捷入口。
- **Android 端**：保持底部 3 Tab（`工作台 · 尺素 · 协同`）不变；在「工作台」首屏新增高频双快捷入口卡片（密码本 / 日历记事），并在侧边抽屉新增入口，点击进入全屏沉浸页面。
