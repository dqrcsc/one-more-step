# 四端会话（Codex / Antigravity / WorkBuddy / OpenCode）跨端新建与原位接续同步设计

- **日期**：2026-11-29
- **模块**：`mac-host/src/agent/agent-session-hub.ts`、`android-app/.../ChisuAndMissionWorkspaces.kt`
- **目标**：解决手机端「任务舱」对 Mac 端四大 Agent（Codex、Antigravity、WorkBuddy、OpenCode）新建或接续会话时，出现的**「手机能跑能看记录，但 Mac 桌面端看不到」**与**「Mac 端分裂出同名 /（手机接续）重复会话」**问题。

---

## 1. 实测根因总结

1. **Codex (`ChatGPT.app`)**
   - **Mac 端不可见**：新版 `ChatGPT.app`（v158 Aperitif）已将桌面侧边栏项目与线程映射从 `~/.codex/.codex-global-state.json` 迁移至 `~/.codex/.codex-global-state.sqlite`（`settings` 表）；旧逻辑仍只写废弃的 `.json`，且在桌面端运行时直接 `return` 跳过项目归属注册。
   - **分裂同名会话**：手机接续时若桌面端未在 4.5s 内消费 `queue_1.sqlite`，回退 `thread/resume` 遇到桌面常驻进程写锁（`already has an active writer`）会主动调用 `thread/fork` 派生新线程。

2. **Antigravity (`Antigravity.app`)**
   - **Mac 端不可见**：`agy` CLI 默认写入 `~/.gemini/antigravity-cli/`，运行期间被桌面监听器抢先索引为隐藏的 `CORTEX_TRAJECTORY_SOURCE_CLI`（`default-cli-project`）；且 `reconcileDesktopVisibility()` 跳过了桌面库尚不存在的孤儿会话。
   - **分裂同名会话**：桌面 `language_server` 会一直持有当前打开面板会话 `<id>.db` 的 WAL 句柄（即使处于 `IDLE`）。旧逻辑只要检测到 `lsof` 打开就生成 `crypto.randomUUID()` 另存新会话。

3. **WorkBuddy (`WorkBuddy.app`)**
   - **Mac 端 100% 不可见**：`WorkBuddy.app` 侧边栏由 `~/.workbuddy/workbuddy.db` 的 `sessions` 与 `workspaces` 表驱动，而 `codebuddy -p` 仅输出 `.jsonl` 文件，从不写 `workbuddy.db`。
   - **接续错位/失败**：`workbuddy.db` 中混有 `transport = 'cloud'`（无本地 `.jsonl` 的 19 位云端会话 ID）与 `transport = 'local'` 会话；旧逻辑把云端会话标为可接续并将空 `cwd` 替换为默认仓库，导致 `codebuddy -r` 找不到原轨迹。

4. **OpenCode (`OpenCode.app`)**
   - **Mac 端不可见**：`OpenCode.app` 侧边栏仅渲染 `~/Library/Application Support/ai.opencode.desktop/opencode.global.dat` 中 `server.projects.local` 已登记目录；未登记目录的新建会话虽写入 `opencode.db` 但被侧边栏过滤。
   - **接续错位**：`scanOpenCodeSessions` 将全局会话的 `directory = "/"`（`project_id = "global"`）强行改为默认 Git 仓库路径，导致接续时 `--dir` 与原 `project_id` 冲突。

---

## 2. 架构与改造方案

### 2.1 全局防分裂与冲突守卫准则
- **禁止静默 Fork**：彻底移除 Codex `thread/fork` 分支与 Antigravity `crypto.randomUUID()` 派生分支，不再产生任何静默分裂的同名或 `（手机接续）` 会话。
- **运行态冲突处理**：
  - **Codex**：桌面端持有活跃写锁时保持 `thread/queue/add` 原位排队并触发唤醒，顺序尾随 `rollout-*.jsonl`；若队列接口不可用则明确报错提示占用。
  - **Antigravity / WorkBuddy / OpenCode**：接续前检测桌面数据库运行态（如 `CASCADE_RUN_STATUS_RUNNING`），若确在推理中则立即向手机端返回明确占用提示。

### 2.2 分端改造细节
1. **Codex**：
   - 新增 `.codex-global-state.sqlite` WAL 事务增量同步（补齐 `local-projects`、`electron-saved-workspace-roots:*`、`thread-project-assignments`、`thread-project-membership-host-ids`），移除桌面在线跳过写入的限制，同时保留旧 `.json` 离线兼容。
   - 增强桌面进程检测（覆盖 `ChatGPT`、`Codex`、`Codex (Aperitif)`）；延长桌面唤醒观察窗口并支持二次唤醒脉冲；若目标线程正在运行或持有写锁，转为原位排队等待而非 `thread/fork`。
2. **Antigravity**：
   - 新增 `isAgyConversationRunningOnDesktop` 预检拦截运行中冲突。
   - 新增 `mergeAgySqliteDatabaseInPlace(cliDbPath, desktopDbPath)`：当 `<id>.db` 被桌面端打开且处于 `IDLE` 时，使用 SQLite `ATTACH DATABASE` 在原文件同一 Inode 上执行 WAL 事务 `INSERT OR REPLACE` 合并 7 张标准轨迹表，随后删除 `antigravity-cli` 重复库并刷新 `annotations/<id>.pbtxt`，实现 100% 原 `sessionId` 零分裂同步。
   - 在流式发现新 `conversation_id` 时立即预写桌面 `.pbtxt` 标题，并在 `reconcileDesktopVisibility()` 中补齐未入桌面库的移动会话提升。
3. **WorkBuddy**：
   - 新建会话预生成 UUID 并传入 `--session-id <uuid>`；在启动与结束阶段通过 WAL 事务向 `workbuddy.db` 的 `workspaces` 与 `sessions` 表执行 `UPSERT`（对齐 `user_id`、`cwd`、`title`、`status`、`transport='local'`、`source_mode='craft'`、`updated_at`、`last_activity_at`）。
   - 扫描时区分 `transport`：对 `transport !== 'local'`（或空 `cwd` 纯数字 ID）的云端会话设置 `canContinue: false` 并提示只读；对本地会话严格锁定数据库原始 `cwd`。
4. **OpenCode + Android 任务舱**：
   - 保留 `directory === "/"` 原始值，并在 `continueSession` 优先采用原会话在 `opencode.db` 中的真实 `directory`。
   - 当 `OpenCode.app` 未运行时，自动将新建会话的工作区追加至 `opencode.global.dat` 的 `server.projects.local`。
   - Android 端 `AgentSessionDetailScreen` 尊重 `session.canContinue`：为 `false` 时展示只读提示条并禁用追问发送。

---

## 3. 测试策略

全程在 `OMS_TEST_ISOLATION=1` 临时目录隔离下验证（严禁触碰真实宿主会话库）：
1. Codex `.codex-global-state.sqlite` 增量写入与写锁冲突排队（零 `thread/fork`）单测；
2. Antigravity 打开句柄下的同 Inode WAL 原位合并（Inode 与 `sessionId` 不变）及 `CASCADE_RUN_STATUS_RUNNING` 拦截单测；
3. WorkBuddy `--session-id` 预分配、`workbuddy.db` `sessions/workspaces` 同步写入、原始 `cwd` 保持及 `transport='cloud'` 只读拦截单测；
4. OpenCode `directory="/"` 保真与 `opencode.global.dat` 自动注册单测；
5. `mac-host` 全量测试与 `android-app` Kotlin 编译验证。
