# 青简 · OneMoreStep v4.0（「真·随身助理 + 影视音乐创作工坊 + 云端全时双脑」）架构与工程设计方案

- **日期**：2026-11-29
- **源码基线**：`OneMoreStep v3.7.1`（`android-app` + `mac-host` + `wan-relay` + `shared-protocol` + `wechat-context`）
- **目标版本**：`v4.0.0`（分 `Phase 4.1` ➔ `Phase 4.2` ➔ `Phase 4.3` 三期增量可验收演进，**全程兼容既有 v2 配对密钥，升级无需重新配对**）

---

## 1. 升级背景、现状根因与核心目标

在 `v3.7.1` 基线上，青简已具备免 VPN 双擎路由、三级记忆中心、尺素阅读、免 VPN 应用舱与四模态 Mac 触控遥控舱，但在日常高频使用中仍存在三大核心体验断层：

1. **日常对话仍像「普通聊天机器人」，缺乏「贴身 AI 助理」的执行力与主动感**：
   - 现有 `AudioTranscribeAndTools.kt` 与 `CockpitRuntimeCoordinator.kt` 采用流式文本末尾正则抠取 `oms-action` JSON 块的单步伪工具机制（最多仅支持 1 次二段重流），无法多步串联规划，且与「协同舱（Codex 等）」「视频/写歌创作」「尺素」割裂（在日常对话中无法直接一句话给家里 Mac 的 Codex 派活并盯进度）。
   - 开聊缺少「当下实时情境快照」自动注入，回复以纯文字 Markdown 气泡为主，缺乏内联可点按的**结构化助理微卡片**与**「交代后后台替你盯着、有结果主动通知/耳机播报」的异步托付闭环**。
2. **视频生成与 AI 写歌「只是有了功能，体验像抽单次盲盒」**：
   - 现有 `CreativeMediaEngine` 将视频硬编码为单次 `16:9` + `5s` 裸调 API，未发挥 `gemini-omni-1.2-flash` 原生的 **`3s~15s` 可变时长、角色参考图锚定（R2V 防换脸）、首尾帧平滑过渡与视频续写** 能力；更缺少前置的 **AI 导演拆解分镜脚本**、**单镜无损重拍** 与后置 **自动拼接、转场、压字幕、配乐闪避混音** 合成完整成片的流水线。
   - AI 写歌同样只是单句裸投 `lyria-3.5` 返回单个音频文件，缺乏作词/编曲制作人前置企划、双版本选优（Take A / B）、专辑封面与同步滚动歌词卡及一键转 MV 联动。
3. **户外跨网远程操控家里 Mac 上的 Codex 等智能体易断链**：
   - 第一代 `wan-relay/server.mjs` 仅为无状态内存转发管道，要求手机与 Mac 在同一秒同时保持活跃连接；用户在户外游玩将手机锁屏揣兜、进出电梯或切换基站断连时，缺少**云端零信任密文信箱缓冲、事件序号断点续收、后台唤醒与家里 Mac 自动防休眠驻守**；且当前云端节点握手缺乏一键部署与 `Upgrade` 诊断自愈工具。

### v4.0 核心架构选型（已锁定方案 A）

采用 **「端侧智能体总管（Edge Chief-of-Staff）+ Mac 重工坊执行器（Mac Heavy Worker）+ 云端零信任密文流信箱（Encrypted Cloud Stream Mailbox）」** 对称架构：
- **云服务器**：保持轻量常驻（内存 `< 25 MiB`）、**零明文、零 API 密钥留存**，升级为带持久化环形密文队列、单调序号断点续收与在线状态看板的 `wan-relay v2`；
- **家里常驻 Mac（`omsd`）**：智能离家自动驻守（息屏锁屏省电不断网），主力承担四大桌面智能体（Codex / Antigravity / WorkBuddy / OpenCode）执行、Git Diff 提取，以及 `ffmpeg` 多镜头视频转场/字幕/混音专业后期合成；
- **随身小米手机（`com.oms.client`）**：保持户外离线/弱网独立极速响应，升级原生多步 ReAct 助理编排器、双模创作企划台、后台盯办守护器，并内置 AndroidX `Media3` 本地视频拼接引擎作为 Mac 离线时的无缝兜底。

---

## 2. 总体系统架构拓扑

```mermaid
flowchart TB
    subgraph Phone["📱 小米 Android · 青简 v4.0 随身助理与创作台 (`com.oms.client`)"]
        Assistant["🧠 真·随身助理中枢 (`AssistantAgentLoop`)\n原生 6 步 Tool Loop + `<280t` 实时情境胶囊 + `AssistantWatchdog`"]
        Cards["🃏 对话内 5 类原生富交互微卡片\n远程Agent盯办&Diff卡 | 日程待办卡 | 导演分镜企划卡 | 词曲黑胶卡 | 知识库卡"]
        StudioUI["🎬 双模创作工坊 (`CreativeJobRunner`)\nAI导演分镜台(单镜重拍) · AI音乐制作室(Take A/B + LRC + 转MV)"]
        LocalMux["🎞️ 本地离线合成兜底 (`LocalVideoStitcher`)\nAndroidX Media3 Transformer 多镜无缝拼接与音轨混流"]
        TransPhone["🔐 传输与离线信箱客户端\nLAN_WS / BT_RFCOMM / WAN v2 (Mailbox AEAD 追平 + 后台轻轮询)"]

        Assistant <--> Cards & StudioUI & TransPhone
        StudioUI --> LocalMux
    end

    subgraph Cloud["☁️ 自建云服务器 · 零信任密文流信箱 (`wan-relay v2`, <25MB RAM)"]
        RelayWS["WSS 实时密文帧交换 (`/oms-wan/v2`)"]
        Mailbox[("持久化环形密文信箱 (`RoomMailboxStore`)\nAES-256-GCM 信封 · 单调 seq 断点续收 · 72h TTL · 在线心跳看板")]
        PollAPI["低功耗唤醒摘要口 (`GET /oms-wan/v2/poll`)"]
        RelayWS <--> Mailbox <--> PollAPI
    end

    subgraph MacHost["💻 家里常驻 Mac · 青简重脑与后期工坊 (`omsd` v4.0)"]
        AwayGuard["🛡️ 智能离家驻守 (`SmartAwayGuard`)\n蓝牙 AWAY + 电源感知自动 `caffeinate -i -s` · WAN 3s 自愈重连"]
        AgentHub4["🕹️ 四端智能体中枢 (`AgentSessionHub`)\nCodex / Antigravity / WorkBuddy / OpenCode 原位无分裂同步 + `agent.session.diff`"]
        FFmpegWorker["🎞️ 专业后期合成器 (`CreativeVideoAssembler`)\n`ffmpeg` 分辨率帧率归一 · `xfade` 转场 · 描边字幕 · BGM 闪避混音 · `-14 LUFS`"]
        Vault4[("个人知识库 Vault & 本地归档")]

        AwayGuard --> AgentHub4 & FFmpegWorker
        AgentHub4 & FFmpegWorker <--> Vault4
    end

    TransPhone <==>|户外 5G 断网零丢包追平| RelayWS & PollAPI
    RelayWS <==>|家庭宽带常驻加密长连| AwayGuard
    TransPhone <==>|在家 1ms 局域网直连| AwayGuard
```

---

## 3. 子系统一（Phase 4.1）：云端零信任密文流信箱（`wan-relay v2`）与户外全时远程操控 Mac 智能体

### 3.1 免重配零信任信箱密码学规范（`MailboxCrypto` in `@oms/shared-protocol`）

复用现有配对根密钥 `pskHex`（32 字节，已存储于 Mac `trusted_devices.json` 与手机 `paired_macs_registry_v1`）与确定性 `roomId`（`SHA256("oms-wan-room:" + macId + ":" + phoneId)` 前 32 字节 hex），通过 `HKDF-SHA256` 派生单向静态信箱密钥：

- `macToPhoneMailboxKey = HKDF-SHA256(ikm = psk, salt = utf8(roomId), info = fields("oms-v4-mailbox", "mac-to-phone"), len = 32)`
- `phoneToMacMailboxKey = HKDF-SHA256(ikm = psk, salt = utf8(roomId), info = fields("oms-v4-mailbox", "phone-to-mac"), len = 32)`

**密文信封结构（`MailboxEnvelopeV2`）**：
```json
{
  "v": 2,
  "clientMsgId": "019374a0-...",
  "senderRole": "host",
  "category": "agent_event | agent_cmd | approval_req | approval_resp | creative_job",
  "priority": "normal | urgent",
  "createdAtMs": 1795938000000,
  "nonceHex": "<24 hex chars / 12 random bytes>",
  "ciphertextB64": "<AES-256-GCM(plaintextJson) + 16B tag>"
}
```
- **AAD（附加认证数据）**：严格绑定 `fields("oms-mailbox-v2", roomId, senderRole, clientMsgId, category, priority, String(createdAtMs))`，防止云端或中间人篡改信封元数据、跨房间重放或伪造高优提醒。
- **去重与防重放**：接收端在本地 SQLite/环形集合记录最近 `512` 个已消费 `clientMsgId` 并校验 `createdAtMs` 窗口（`≤ 72h`）。

### 3.2 `wan-relay v2` 协议与持久化环形队列（`wan-relay/server.mjs`）

在完全向后兼容 `/oms-wan/v1` 实时二进制帧透传的同时，升级支持 v2 控制指令与 `SQLite`（Node 22 `node:sqlite` / Bun `bun:sqlite` 双运行时自适应，零第三方 npm 依赖）持久化 `RoomMailboxStore`：

1. **容量与生命周期护栏**：单房间上限 `256` 条密文信封或 `32 MiB` 密文体积，超限淘汰最旧 `normal` 信封（优先保留未确认 `urgent` 信封），全局过期 `TTL = 72 小时`。
2. **WebSocket JSON 控制帧协议扩展**：
   - 入房握手：客户端查询参数携带 `?room=<id>&role=<host|phone>&afterSeq=<lastAckedSeq>`；
   - 入房即时补发：服务端下发 `peer_paired` / `waiting_for_peer`（附带 `hostLastSeenAtMs`、`phoneLastSeenAtMs`、`latestSeq`）后，立即按 `seq > afterSeq` 顺序下发 `{"omsRelay":2,"event":"mailbox_deliver","seq":42,"envelope":{...}}`；
   - 投递信封：发送端发 `{"omsRelay":2,"type":"mailbox_post","envelope":{...}}` ➔ 服务端幂等落库（按 `clientMsgId` 去重）分配单调递增 `seq`，回执 `mailbox_ack_post`，若对端当前在线则 0ms 实时推送 `mailbox_deliver`；
   - 消费确认：接收端解密落盘成功后回发 `{"omsRelay":2,"type":"mailbox_ack_consume","upToSeq":42}` ➔ 服务端清理已确认低优历史。
3. **轻量 HTTP 后台轮询口（`GET /oms-wan/v2/poll?room=<id>&role=phone&afterSeq=<n>`）**：
   - 返回极小 JSON：`{"ok":true,"hostOnline":true,"hostLastSeenAtMs":...,"pendingCount":2,"urgentCount":1,"envelopes":[...]}`。当手机在户外锁屏省电导致长连接断开时，Android 后台调度器可通过单次 HTTPS GET 秒级拉回完工/审批密文并触发系统通知或耳机语音播报。
4. **一键云端诊断与部署 CLI（`oms wan doctor` & `oms wan deploy`）**：
   - `oms wan doctor`：分步实测 DNS/TCP ➔ TLS 证书链 ➔ `/oms-wan/health` HTTP 200 ➔ RFC 6455 WebSocket `101 Switching Protocols` Upgrade 握手 ➔ 密文信箱读写闭环，明确指出反向代理（Nginx/Caddy）缺失 `Upgrade` / `Connection` 头的修复配置片段；
   - `oms wan deploy --ssh <user@host> [--dir /opt/oms-wan-relay]`：一键打包同步最新零依赖 `wan-relay` 并重启容器，自动回验 `oms wan doctor`。

### 3.3 家里 Mac「零操心智能离家驻守（`SmartAwayGuard`）」

在 `mac-host/src/daemon/oms-daemon.ts` 扩展防休眠策略（配置项 `stayAwakePolicy: "auto_away" | "always" | "off"`，默认升级为 `"auto_away"`）：
- 当 `PresenceEngine` 判定手机离开近场蓝牙（`AWAY`）且 Mac 处于外接交流电源（`pmset -g batt` 为 `AC Power`，或电池余量 `≥ 35%`）时，自动拉起受管 `/usr/bin/caffeinate -i -s -w <omsd_pid>`（屏幕正常息屏锁屏零发光功耗，系统与 Wi-Fi/以太网保持唤醒）；
- 若使用电池且电量跌破 `25%`，自动释放 `caffeinate` 并通过云端密文信箱向手机发送一条低电量休眠预警；
- 用户回到桌前（`AT_DESK`）且未显式锁定常开时自动归还系统原生节能策略。

### 3.4 手机端远程操控 Mac 四大智能体深潜与 Git Diff 验收

1. **合并落地四端原位零分裂同步**：Codex（`.codex-global-state.sqlite` + 活跃写锁原位排队禁 `thread/fork`）、Antigravity（同 Inode WAL 原位合并 + `RUNNING` 拦截）、WorkBuddy（`workbuddy.db` UPSERT + 云会话只读保护）、OpenCode（原始 `directory` 保真 + `opencode.global.dat` 自动注册）。
2. **新增移动端精简代码审阅 RPC（`agent.session.diff` & `agent.session.git_commit`）**：
   - `agent.session.diff`：针对会话所属 `workspacePath` 执行受控只读 `git status --porcelain` 与 `git diff`（单文件限高、总输出上限 `96 KB`），返回结构化文件变更数组 `{ path, status, additions, deletions, hunks[] }`；
   - `agent.session.git_commit`：跨网调用时强制校验单次生物识别挑战（`remoteConfirmToken`），安全暂存指定变更文件并提交 Commit；
   - 当 Mac 智能体进入「等待用户审批」或「执行完成 / 报错中止」时，`omsd` 自动同时走实时通道与 `wan-relay v2` 密文信箱双保险投递高优事件。

---

## 4. 子系统二（Phase 4.2）：真·随身 AI 助理中枢（`AssistantAgentLoop` + 富卡片 + 后台盯办）

### 4.1 原生多步 ReAct 工具编排引擎（`AssistantAgentLoop.kt` in `:core:ai-engine`）

废弃旧版单步正则 `oms-action` 拼接，构建统一抽象的跨提供商原生工具循环：
- **OpenAI `/v1/responses`**：原生挂载 `tools: [{"type":"function","name":...,"parameters":...}]`（可与 `{"type":"web_search"}` 共存），解析 `function_call` 输出项并回传 `function_call_output` 继续流式生成；
- **Google Gemini `/v1beta/models/*:streamGenerateContent`**：原生挂载 `tools: [{"functionDeclarations":[...]}]`，解析 `functionCall` part 并回传 `functionResponse`；
- **循环护栏与实时可视化**：单次用户提问最多允许 **6 步** 串行/并行工具调用（单工具超时 `15s`，远程派单类立即返回任务句柄不阻塞 UI）；每执行一步实时向 `StreamingTurnState.toolSteps` 推送紧凑状态胶囊（如 `✓ 已查下午日程` ➔ `✓ 已向家里 Mac 派发 Codex 任务`），用户全程看见助理在“真干活”。

### 4.2 五大工具域（18 项标准助理工具矩阵）

| 工具域 | 工具名称 | 风险等级 | 核心能力说明 |
| :--- | :--- | :--- | :--- |
| **1. 情境与记忆** | `calendar_query` / `calendar_mutate` | 低 / 低(防冲突) | 查询指定时间窗真实手机日历；防冲突创建/修改/删除日程并返回对比卡 |
| | `alarm_set` / `todo_manage` | 低 | 静默设定原生周期/单次闹钟；增删改查或勾选 `SecretaryCore` 未闭环事项 |
| | `vault_and_chisu_search` | 低 | 联合检索尺素文章、个人知识库 FTS5 与长期画像记忆 |
| **2. 手机本机** | `phone_launch_app` / `phone_navigate` | 低 | 秒开已安装 App、唤起高德/百度地图导航、在免 VPN 应用舱打开指定网页 |
| | `phone_call_contact` / `phone_sms_draft` | **高（双步确认）** | 检索通讯录/常用速查表，经用户口头或按钮确认后双卡直呼或起草短信 |
| | `phone_system_or_gui` | 中 | 音量/静音/剪贴板/系统设置跳转及带安全护栏的屏幕控件观察点击 |
| **3. Mac 远程重脑** | `mac_list_workspaces` | 低 | 读取本地缓存或实时拉取家里 Mac 的项目仓库列表与四大 Agent 活跃会话 |
| | `mac_agent_dispatch` | 低（远程异步） | 按自然语言自动匹配仓库目录与后端（默认 `codex`），新建或原位接续任务（Mac 暂时断网时自动入云端密文待发箱） |
| | `mac_agent_inspect_diff` | 低 | 查询指定远程任务最新步骤摘要、报错信息与结构化 Git Diff 统计 |
| | `mac_agent_control` | **高（审批/提交）** | 批准/拒绝挂起审批、取消运行中任务或触发远程 Commit（跨网强制指纹核验） |
| | `mac_device_control` | 中 | 锁屏、唤醒、解锁 Mac、启停应用、切换离家驻守防休眠 |
| **4. 创作工坊** | `studio_plan_video` | 低 | 将用户的视频创意拆解为结构化 `VideoProjectSpec` 并在对话内挂载「AI 导演分镜企划卡」 |
| | `studio_plan_song` | 低 | 将用户的音乐想法转化为结构化 `SongProjectSpec` 并在对话内挂载「AI 制作人词曲企划卡」 |
| | `studio_generate_image` | 低 | 调用选定生图模型创作高清配图或海报 |
| **5. 异步盯办** | `assistant_watch_register` | 低 | 注册后台盯办条件（如监听某 `sessionId` 完工/待批、某创作任务成片、或指定时刻提醒），支持设置耳机 TTS 播报偏好 |

### 4.3 毫秒级「实时情境胶囊（`SituationalCapsuleBuilder`）」与 5 类富交互卡片

1. **零延迟本地情境头（`< 280 tokens`）**：每次非无痕对话在本地内存 `< 5ms` 组装注入：
   - 时间/星期、当前链路（`LAN 直连 Mac` / `WAN 云端在线` / `云端信箱待命(Mac离线)` / `纯本机`）、音频外设（如 `AirPods 已佩戴`）；
   - 未来 4 小时内日程简表（脱敏精简标题+时间）+ 未完成待办前 3 条；
   - 活跃后台任务计数与标题（如 `Codex 运行中: 修复登录超时 [one_more_step]`、`视频合成中: 海边度假短片 3/5 镜`）。
2. **对话内 5 类原生 Compose 富卡片（持久化于 `ChatMessageModel.richCardsJson`）**：
   - **`RemoteAgentLiveCard`**：实时订阅 `selectedAgentSessions` 与密文信箱事件流，原地展示状态灯、最新进展、变更文件数 `+add/-del`，提供 `[查看 Diff]`、`[✅ 批准]`、`[💬 追问]`、`[进协同舱]`；
   - **`ScheduleAndTodoCard`**：直观展示日程时间轴与前后日程间距、待办原地打钩；
   - **`VideoStoryboardCard`** 与 **`SongStudioVinylCard`**（见第 5 节）；
   - **`VaultCitationCard`**：尺素/知识库命中条目卡片，一键内联展开精读或加入通勤朗读队列。
3. **后台盯办汇报器（`AssistantWatchdogEngine`）**：
   - 持久化存储活跃盯办项（Room/SQLite `assistant_watches` 表）；当收到目标事件时，自动在所属对话线程追加一条简短助理回执卡，并按场景触发系统通知；若当前连接了耳机且处于免打扰允许范围，调用 Neural TTS 自然播报一句精炼摘要。

---

## 5. 子系统三（Phase 4.3）：AI 影视分镜剪辑工坊 & AI 音乐制作室

### 5.1 🎬 AI 影视分镜自动剪辑工坊（`OmsVideoStudio`）

#### 1) 数据模型（`VideoProjectSpec`）
```kotlin
data class VideoProjectSpec(
    val projectId: String,
    val title: String,
    val aspectRatio: String,          // "9:16" | "16:9"
    val resolution: String = "720p",  // "720p" | "1080p"
    val visualStylePrompt: String,    // 全局摄影风格、色调与镜头语言锚定
    val characterBible: String,       // 核心角色/主体外貌一致性描述
    val bgmStylePrompt: String = "",  // 可选自动配乐描述（空则仅保留原生环境音与对白）
    val burnSubtitles: Boolean = true,
    val transitionStyle: String = "crossfade", // "cut" | "crossfade" | "fade_black"
    val anchorImagePaths: List<String> = emptyList(), // 用户实拍参考图或 AI 自动生成的定妆锚定图
    val shots: List<VideoShotSpec>,
    val finalVideoPath: String? = null,
    val assemblerUsed: String? = null // "mac_ffmpeg" | "android_media3"
)

data class VideoShotSpec(
    val shotIndex: Int,
    val durationSec: Int,             // 3..15（告别固定 5s）
    val cameraMovement: String,       // 如 "推轨特写" / "低角度跟拍" / "航拍延时"
    val actionPrompt: String,         // 喂给 gemini-omni-1.2-flash 的画面动态与音效描述
    val subtitleLine: String = "",    // 该镜同步台词/旁白字幕
    val continuityMode: String = "reference_anchored", // "reference_anchored" | "prev_last_frame" | "extend_prev"
    val status: String = "PLANNED",   // PLANNED | GENERATING | READY | FAILED
    val clipLocalPath: String? = null,
    val interactionId: String? = null
)
```

#### 2) 三阶段自动化与单镜可控状态机（`CreativeJobRunner`）
1. **阶段 1 · 秒出企划卡**：LLM 或 `studio_plan_video` 工具在 3 秒内输出 `VideoProjectSpec`，渲染为可折叠编辑的 `VideoStoryboardCard`（展示总时长、横竖屏切换胶囊、每镜时长/台词/运镜，主按钮 **`[⚡ 一键全自动成片]`**）。
2. **阶段 2 · 角色定妆锚定 + 高并发分镜生成 + 单镜重拍**：
   - **定妆防跳戏**：若用户未上传参考图且 `characterBible` 非空，自动先调生图模型生成 1 张高一致性「主角与主场景设定图」，经 Gemini `/upload/v1beta/files` 上传获取 `file_uri` 注入所有 `reference_anchored` 分镜的 `input` 数组；
   - **并发与链式混合调度**：所有 `reference_anchored` 独立机位分镜以 `maxConcurrency = 3` **并行调用** `gemini-omni-1.2-flash`（传入真实 `aspect_ratio` 与 `${durationSec}s`）；标记为 `prev_last_frame` 的连续镜头在上一镜完成后提取末帧 PNG 作为首帧驱动；
   - **单镜无损重拍（Retake）**：UI 支持对任意单镜点击 `[🔄 重拍此镜]` 或修改该镜 Prompt/时长后单独重跑，其余 `READY` 分镜本地缓存零损耗复用。
3. **阶段 3 · 双通道自动后期剪辑合成**：
   - **主力通道：Mac `CreativeVideoAssembler`（`mac-host/src/creative/video-assembler.ts`）**
     - 当 Mac 在线（LAN 或 WAN）且本机存在 `ffmpeg` 时，手机将分镜片段（或让 Mac 直接按缓存拉取）与合成清单发往 `creative.video.assemble` RPC；
     - `ffmpeg` 流水线自动执行：① 统一缩放补黑边/裁切至目标分辨率（如 `1080x1920` / `1920x1080`，`24fps`，`yuv420p`）；② 按 `transitionStyle` 构建 `xfade` / `acrossfade` 滤镜图实现平滑转场；③ 根据每镜精确时长自动生成带优雅描边阴影的 `.srt/.ass` 字幕轨道压制入画；④ 若启用配乐，自动并行调 `lyria-3.5`（或选用用户关联歌曲）混入背景音轨，使用动态音量包络在有对白分镜自动压低配乐 `-9dB`（Ducking）并做 `loudnorm=I=-14:TP=-1.5:LRA=11` 响度标准化，片尾 `1.2s` 音画淡出；⑤ 成片落盘 Mac 并流式回推手机。
   - **离线兜底通道：手机端 `LocalVideoStitcher`（AndroidX `Media3 Transformer` / `MediaMuxer`）**
     - 当家里 Mac 未开机或完全无网回传时，手机端本地直接将各分镜 MP4 序列归一化拼接、叠加以 Canvas 渲染的字幕叠加层（`OverlayEffect`）与背景音轨，确保 100% 独立产出完整视频。

---

### 5.2 🎵 AI 音乐制作室（`OmsSongStudio`）

1. **「AI 制作人词曲企划卡（`SongProjectSpec`）」**：
   - 秒级生成包含 `title`、`genreTags`（如 `City Pop, Warm Analog Synth, Funky Bass`）、`bpm`、`vocalProfile`（`清亮女声` / `温暖男声` / `纯音乐`）及结构化分段歌词（`[Intro]`、`[Verse 1]`、`[Chorus]`、`[Verse 2]`、`[Bridge]`、`[Outro]`）的交互卡片；支持原地改词、点选曲风胶囊或一键开录。
2. **双演绎选优（Take A / Take B）+ 封面与同步滚动歌词**：
   - 点击录制后，后台并行发起 **2 路微调编曲变体的 `lyria-3.5` 生成（Take A 侧重旋律抓耳、Take B 侧重氛围律动；用户也可在设置中切单路省流）+ 1 路方形黑胶专辑封面生图 + 基于语音转写时间戳对齐的 LRC 逐句时间轴提取**；
   - 交付 `SongStudioVinylCard`：支持 `Take A | Take B` 秒切试听、黑胶旋转动效、逐行高亮滚动歌词、一键导出本地音频/分享微信，以及 **`[🎬 用这首歌一键拍 MV]`**（自动把歌曲时长、BPM 节拍点、分段歌词与封面视觉锚点转入 `OmsVideoStudio` 生成完整音乐短片）。

---

## 6. 模块与文件落盘矩阵

| 子系统 | 新增 / 修改核心文件路径 | 单一职责说明 |
| :--- | :--- | :--- |
| **共享协议** | `shared-protocol/src/mailbox-crypto.ts` *(新增)* | `MailboxEnvelopeV2` HKDF 密钥派生、AES-256-GCM 加解密、AAD 校验与防重放窗口 |
| | `shared-protocol/src/types.ts` *(扩展)* | `agent.session.diff`、`creative.video.assemble`、信箱同步控制帧类型契约 |
| **云端信箱** | `wan-relay/server.mjs` *(升级 v2)* | 兼容 v1 + 新增 SQLite 环形密文队列 `RoomMailboxStore`、`seq` 追平与 `/oms-wan/v2/poll` |
| **Mac 宿主** | `mac-host/src/daemon/smart-away-guard.ts` *(新增)* | 蓝牙 `AWAY` + 电源/电量安全阈值感知的自动防休眠状态机 |
| | `mac-host/src/agent/agent-git-diff.ts` *(新增)* | 安全只读工作区 Git Diff 解析器（文件统计 + 结构化 Hunk 截断保护）与受控 Commit |
| | `mac-host/src/creative/video-assembler.ts` *(新增)* | 基于 `ffmpeg` 的多镜归一化、`xfade` 转场、字幕压制、BGM 闪避混音与响度均衡引擎 |
| | `mac-host/src/cli/wan-doctor-deploy.ts` *(新增)* | `oms wan doctor` 全链路握手诊断与 `oms wan deploy` 一键云服务器部署 |
| **Android AI 核** | `android-app/core/ai-engine/.../AssistantAgentLoop.kt` *(新增)* | OpenAI Responses + Gemini 原生多步 Function Calling 编排循环（最多 6 步 + 超时护栏） |
| | `android-app/core/ai-engine/.../CreativeStudioModelsAndPlanner.kt` *(新增)* | `VideoProjectSpec` / `SongProjectSpec` 导演与制作人企划生成器、R2V/首尾帧多镜调用扩展 |
| **Android 端应用** | `android-app/app/.../cockpit/SituationalCapsuleBuilder.kt` *(新增)* | `<5ms` 组装时间、链路、耳机、近期日程、待办与后台任务的 `<280t` 情境头 |
| | `android-app/app/.../cockpit/AssistantWatchdogEngine.kt` *(新增)* | 异步任务/定点时刻盯办持久化、完工简报生成、分级通知与耳机 TTS 播报 |
| | `android-app/app/.../creative/CreativeJobRunner.kt` *(新增)* | 多镜视频并发/链式状态机、单镜无损重拍、双演绎写歌、LRC 对齐与 Mac/本地合成路由 |
| | `android-app/app/.../creative/LocalVideoStitcher.kt` *(新增)* | 基于 AndroidX `Media3` 的手机本地多镜头视频无缝拼接与音轨合成兜底器 |
| | `android-app/app/.../ui/cockpit/AssistantRichCards.kt` *(新增)* | 远程 Agent 盯办与 Diff 审阅卡、导演分镜企划台、词曲黑胶滚动歌词卡等 5 类交互微卡片 |

---

## 7. 安全、容错与自动化测试准则

1. **零信任与升级兼容红线**：
   - 云服务器 `wan-relay v2` 绝不保存 `pskHex`、AI API Key 或任何明文代码/聊天记录；所有落盘信封必须通过 `MailboxCrypto` 端到端认证加密；
   - 升级至 `v4.0` 直接复用既有配对信息，**零重配对**；跨网触发远程解锁、高危审批或 Git Commit 强制绑定 60 秒单次生物识别挑战。
2. **全链路优雅降级**：
   - 云服务器不可达时：在家自动走 `LAN_WS` / `BT_RFCOMM`；在外手机助理与本地创作（含 `Media3` 本地剪辑拼接）100% 独立可用；
   - Mac 未安装 `ffmpeg` 时：`oms doctor` 给出提示，视频后期自动回退手机端 `LocalVideoStitcher` 拼接，绝不中断成片交付。
3. **沙箱隔离测试（遵循 `bunfig.toml` 铁律）**：
   - 所有新增单测与集成测试均在临时目录与 `127.0.0.1` 随机端口运行（`OMS_TEST_ISOLATION=1`），覆盖：信箱密文防篡改与断线补发、离家驻守电量保护状态机、Git Diff 截断安全、6 步 Agent Loop 工具串联、分镜单镜重拍状态机与 `ffmpeg`/`Media3` 拼接合成验证。

---

## 8. 三阶段独立可交付演进路线图

由于 `v4.0` 横跨「跨网云底座」「智能体助理内核」「多媒体后期工坊」三大独立子系统，按依赖底座优先原则拆分为 **3 个可独立编译、独立测试、逐步上线的里程碑子计划**：

1. **Phase 4.1（底座先行 · `v4.0-alpha`）：云端零信任密文流信箱（`wan-relay v2`）+ 离家自动驻守 + 户外远程操控 Mac 四智能体闭环**
   - 交付物：`MailboxCrypto`、`wan-relay v2` 持久化密文队列与一键云部署诊断（先修通你云服务器 `110.40.131.173` 全时在线）、Mac `SmartAwayGuard` 自动息屏驻守、四智能体原位无分裂同步、`agent.session.diff` 手机端精简 Git Diff 审阅卡。
2. **Phase 4.2（大脑跃迁 · `v4.0-beta`）：真·随身 AI 助理中枢（`AssistantAgentLoop` + 情境感知胶囊 + 富交互卡片 + 后台盯办器）**
   - 交付物：6 步原生 Function Calling 引擎、18 项跨端工具矩阵（支持日常对话一句话派单家里 Codex）、`<280t` 实时情境头、对话流富交互微卡片、`AssistantWatchdog` 完工/待批主动通知与耳机语音汇报。
3. **Phase 4.3（创作质变 · `v4.0.0` 正式版）：AI 影视分镜自动剪辑工坊（`OmsVideoStudio`）& AI 音乐制作室（`OmsSongStudio`）**
   - 交付物：AI 导演分镜企划卡、角色定妆参考图（R2V）与首尾帧连贯摄制、单镜无损重拍、Mac `ffmpeg` 转场/描边字幕/配乐闪避混音合成器 + 手机 `Media3` 本地拼接兜底、AI 制作人分段词曲企划卡、Take A/B 双演绎黑胶滚动歌词播放器与「一键拍 MV」联动。
