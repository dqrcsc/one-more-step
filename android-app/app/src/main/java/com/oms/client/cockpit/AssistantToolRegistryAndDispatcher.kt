package com.oms.client.cockpit

import com.oms.core.ai.AssistantToolSpec

object AssistantToolCatalog {

    private fun stringProp(desc: String): Map<String, Any?> =
        linkedMapOf("type" to "string", "description" to desc)

    private fun intProp(desc: String): Map<String, Any?> =
        linkedMapOf("type" to "integer", "description" to desc)

    private fun boolProp(desc: String): Map<String, Any?> =
        linkedMapOf("type" to "boolean", "description" to desc)

    private fun objSchema(
        props: Map<String, Any?>,
        required: List<String> = emptyList()
    ): Map<String, Any?> = linkedMapOf<String, Any?>(
        "type" to "object",
        "properties" to props
    ).also {
        if (required.isNotEmpty()) it["required"] = required
    }

    val ALL_TOOLS: List<AssistantToolSpec> = listOf(
        // Domain 1: Context, Schedule, Todo & Vault
        AssistantToolSpec(
            name = "calendar_query",
            description = "读取用户手机真实日历（默认未来 48 小时），在安排新日程或判断是否有空前调用。",
            parametersSchema = objSchema(mapOf("hours" to intProp("查询未来多少小时，默认48")))
        ),
        AssistantToolSpec(
            name = "calendar_add",
            description = "在用户手机日历创建新日程卡片。",
            parametersSchema = objSchema(
                props = mapOf(
                    "title" to stringProp("日程标题"),
                    "startEpochMs" to intProp("开始时间毫秒时间戳"),
                    "durationMinutes" to intProp("持续分钟数，默认60"),
                    "location" to stringProp("地点（可选）"),
                    "description" to stringProp("备注（可选）")
                ),
                required = listOf("title", "startEpochMs")
            )
        ),
        AssistantToolSpec(
            name = "alarm_set",
            description = "在用户小米系统闹钟中直接设置原生闹钟。",
            parametersSchema = objSchema(
                props = mapOf(
                    "hour" to intProp("小时(0..23)"),
                    "minute" to intProp("分钟(0..59)"),
                    "label" to stringProp("闹钟备注")
                ),
                required = listOf("hour", "minute")
            )
        ),
        AssistantToolSpec(
            name = "todo_manage",
            description = "管理随行助理的待办/未闭环事项：list(列出)、add(新增待办)、toggle(完成或取消完成指定id)。",
            parametersSchema = objSchema(
                props = mapOf(
                    "action" to stringProp("list | add | toggle"),
                    "title" to stringProp("新增事项标题（add时必填）"),
                    "dueHint" to stringProp("截止或时间提示（可选）"),
                    "id" to stringProp("待切换状态的事项ID（toggle时填）")
                ),
                required = listOf("action")
            )
        ),
        AssistantToolSpec(
            name = "calendar_journal_add",
            description = "在用户的「日历记事」中为某一天添加一条手账/事件记录（同一天可添加多条，支持离线本地保存并自动双向同步到 Mac 日历）。当用户说「帮我记在今天日历上…」「在12月20号记一下…」「日历上标记一下…」时调用。",
            parametersSchema = objSchema(
                props = mapOf(
                    "content" to stringProp("记录正文内容（必填）"),
                    "date" to stringProp("日期，格式 YYYY-MM-DD，或自然语言如 今天/明天/昨天/12月20日（省略默认今天）"),
                    "timeHint" to stringProp("可选时间点，如 14:30"),
                    "category" to stringProp("分类色签：work(工作) | life(生活) | important(重要) | study(学习) | health(健康) | other(其他)，默认 life")
                ),
                required = listOf("content")
            )
        ),
        AssistantToolSpec(
            name = "calendar_journal_list",
            description = "查询用户「日历记事」中某个月、某一天或包含关键词的记录列表。当用户问「我这个月日历上记了什么」「昨天/某天记了哪些事」时调用。",
            parametersSchema = objSchema(
                props = mapOf(
                    "month" to stringProp("按月查询 YYYY-MM（可选，如 2026-12）"),
                    "date" to stringProp("按单日查询 YYYY-MM-DD 或 今天/昨天（可选）"),
                    "category" to stringProp("按分类筛选：all | work | life | important | study | health | other"),
                    "query" to stringProp("关键词过滤（可选）")
                )
            )
        ),
        AssistantToolSpec(
            name = "vault_and_chisu_search",
            description = "按关键词联合检索用户的个人知识库(Vault)、微信尺素归档文章与历史工作记忆。",
            parametersSchema = objSchema(
                props = mapOf("query" to stringProp("精炼检索关键词")),
                required = listOf("query")
            )
        ),
        AssistantToolSpec(
            name = "memory_manage",
            description = "即时管理用户的长期随身画像记忆（6 维结构化：identity/style/workflow/projects/habits/people）。当用户明确说“记住…/以后都…/改一下偏好/忘掉…”或查询你记住了什么时立即调用，支持离线本地生效并自动同步 Mac。",
            parametersSchema = objSchema(
                props = mapOf(
                    "action" to stringProp("remember（新增记忆）| correct（覆盖更新旧偏好）| forget（遗忘并屏蔽复活）| list（列出当前核心记忆）"),
                    "content" to stringProp("要记住或更新后的精炼内容（remember/correct 时必填）"),
                    "dimension" to stringProp("维度：identity | style | workflow | projects | habits | people"),
                    "targetQuery" to stringProp("要覆盖或遗忘的旧记忆关键词或 id（correct/forget 时填）"),
                    "pin" to boolProp("是否置顶为常驻核心记忆（重要习惯或长期硬规则可传 true）")
                ),
                required = listOf("action")
            )
        ),

        // Domain 2: Phone Native Execution
        AssistantToolSpec(
            name = "phone_launch_app",
            description = "直接打开手机已安装的任意App（如微信、飞书、钉钉、高德地图、小红书、淘宝、抖音、微信读书等）。",
            parametersSchema = objSchema(
                props = mapOf("app" to stringProp("应用中文名或包名")),
                required = listOf("app")
            )
        ),
        AssistantToolSpec(
            name = "phone_call_contact",
            description = "拨打电话（两步确认安全机制：首次必须传 confirmed=false 请求确认；当用户明确同意后再传 confirmed=true 直接呼出）。",
            parametersSchema = objSchema(
                props = mapOf(
                    "target" to stringProp("联系人姓名或手机号"),
                    "speaker" to boolProp("是否开启免提"),
                    "confirmed" to boolProp("用户是否在本轮已明确口头/文字确认拨出")
                ),
                required = listOf("target", "confirmed")
            )
        ),
        AssistantToolSpec(
            name = "phone_navigate_map",
            description = "调用手机地图直接开启目的地路线导航。",
            parametersSchema = objSchema(
                props = mapOf("destination" to stringProp("目的地名称或地址")),
                required = listOf("destination")
            )
        ),
        AssistantToolSpec(
            name = "phone_open_webapp",
            description = "在内置免VPN伴读浏览器打开指定网址（支持 YouTube/Google/GitHub/X/论文 等直达与一键入库）。",
            parametersSchema = objSchema(
                props = mapOf(
                    "url" to stringProp("完整 https 网址"),
                    "title" to stringProp("页面标题")
                ),
                required = listOf("url")
            )
        ),

        // Domain 3: Home Mac Remote Agents (Antigravity / Codex / WorkBuddy / OpenCode) & Mac OS
        AssistantToolSpec(
            name = "mac_list_workspaces",
            description = "列出家里 Mac 上的代码仓库目录及当前活跃的 Antigravity / Codex / WorkBuddy / OpenCode 会话。",
            parametersSchema = objSchema(emptyMap())
        ),
        AssistantToolSpec(
            name = "mac_agent_dispatch",
            description = "当任务需要读写 Mac 本地代码/仓库、执行 OMS 自身诊断修复、调用 Mac 专属工具链/Skill（如钉钉 dws、Vault 写入加工、3D/硬件工具）或后台长耗时工程时调用（即使用户未显式提“电脑”或 Agent 名，只要意图需要 Mac 能力就应主动调用）。除非用户本轮明确点名指定某 Agent，否则不要填 explicitBackend，系统会按可配置路由规则自动选择（默认主力 Antigravity，one_more_step 固定 Antigravity，办公协作自动走 WorkBuddy，代码审阅/并行自动走 Codex）。",
            parametersSchema = objSchema(
                props = mapOf(
                    "taskCategory" to stringProp("任务类别：oms_self_heal（青简/OMS自身诊断修复进化）| coding_core（主力开发/复杂工程/Vault写入）| coding_parallel_review（代码审阅/并行独立编码）| office_collab（办公协作/钉钉/文档调研事务）| general（其他 Mac 重任务）"),
                    "explicitBackend" to stringProp("仅当用户本轮明确点名要求用某个 Agent 时填写（agy | codex | workbuddy | opencode）；否则必须留空交由路由策略自动决定"),
                    "projectQuery" to stringProp("项目名称、别名或路径关键词（如 one_more_step / oms / 青简 / cad）"),
                    "sessionId" to stringProp("可选：若要原位接续已有会话则填其 sessionId，新建任务留空"),
                    "prompt" to stringProp("清晰完整的执行指令（包含目标、上下文、约束与是否需要跑测试）"),
                    "titleHint" to stringProp("简短任务标题（18字以内）"),
                    "watchWhenDone" to boolProp("任务完成或卡审批时是否主动推送通知/耳机播报汇报，默认 true")
                ),
                required = listOf("taskCategory", "prompt")
            )
        ),
        AssistantToolSpec(
            name = "routing_policy_manage",
            description = "查看或修改 Mac 多 Agent 可配置路由策略（当用户说“以后某项目默认派给 Codex”“主力改成 Antigravity”“办公任务走 WorkBuddy”或想查看当前分工规则时调用）。",
            parametersSchema = objSchema(
                props = mapOf(
                    "action" to stringProp("get | set_default | set_category | bind_project | unbind_project | set_quota_mode"),
                    "backend" to stringProp("目标 Agent：agy | codex | workbuddy | opencode"),
                    "fallbackBackend" to stringProp("可选备用 Agent（set_category 时使用）"),
                    "category" to stringProp("任务类别（set_category 时必填）：oms_self_heal | coding_core | coding_parallel_review | office_collab | general"),
                    "projectKey" to stringProp("项目名或目录名（bind_project / unbind_project 时必填，如 one_more_step / cad）"),
                    "aliases" to stringProp("可选逗号分隔别名（bind_project 时使用）"),
                    "strictPin" to boolProp("是否硬锁不自动改派备用引擎"),
                    "quotaMode" to stringProp("配额低兜底策略（set_quota_mode 时必填）：ask_before_fallback | auto | off")
                ),
                required = listOf("action")
            )
        ),
        AssistantToolSpec(
            name = "mac_agent_inspect_diff",
            description = "查询家里 Mac 上指定智能体任务的最新执行进度以及工作区 Git Diff 代码变更统计。",
            parametersSchema = objSchema(
                props = mapOf(
                    "backend" to stringProp("agy | codex | workbuddy | opencode"),
                    "sessionId" to stringProp("会话 ID（留空则自动取最近活跃任务）"),
                    "workspacePath" to stringProp("可选工作区绝对路径")
                )
            )
        ),
        AssistantToolSpec(
            name = "mac_device_control",
            description = "反向操控家里 Mac 系统：lock(锁屏)、wake(点亮)、unlock(解锁)、open_app(打开应用)、stay_awake(防休眠)。",
            parametersSchema = objSchema(
                props = mapOf(
                    "action" to stringProp("lock | wake | unlock | open_app | stay_awake"),
                    "target" to stringProp("应用名或网址（open_app时填）")
                ),
                required = listOf("action")
            )
        ),

        // Domain 4: Explicit Async Watchdog
        AssistantToolSpec(
            name = "assistant_watch_task",
            description = "为指定远程 Mac 智能体会话开启后台盯办：跑完、报错或需审批时主动在对话汇报并通知/耳机播报。",
            parametersSchema = objSchema(
                props = mapOf(
                    "backend" to stringProp("codex | agy | workbuddy | opencode"),
                    "sessionId" to stringProp("要盯办的会话 ID"),
                    "taskTitle" to stringProp("任务简述"),
                    "speakOnHeadset" to boolProp("仅当用户明确要求完工语音播报时传 true，默认 false 静默不打扰")
                ),
                required = listOf("sessionId")
            )
        ),

        // Domain 5: AI Multi-Shot Video Storyboard Studio & Song Producer Studio
        AssistantToolSpec(
            name = "studio_plan_video",
            description = "当用户想生成视频、拍短片、做 Vlog 或拍 MV 时调用：由 AI 导演自动拆解 3~6 镜完整分镜脚本、锁定角色一致性定妆与字幕转场，并在对话中挂载【AI 导演分镜企划卡】（支持逐镜微调/单镜重拍或一键全自动成片）。",
            parametersSchema = objSchema(
                props = mapOf(
                    "prompt" to stringProp("视频创意主题、剧情、风格或时长要求"),
                    "aspectRatio" to stringProp("画幅比例：9:16（默认竖屏）| 16:9（横屏）"),
                    "autoStart" to boolProp("仅当用户明确要求“直接全自动拍完不用确认”时传 true，默认 false 先展示分镜企划卡")
                ),
                required = listOf("prompt")
            )
        ),
        AssistantToolSpec(
            name = "studio_plan_song",
            description = "当用户想写歌、作曲、编曲或生成背景音乐时调用：由 AI 制作人编排分段歌词([Verse]/[Chorus])、BPM、流派配器与黑胶封面企划，并在对话中挂载【AI 制作人词曲企划卡】（支持双演绎版 Take A/B 选优与一键拍 MV）。",
            parametersSchema = objSchema(
                props = mapOf(
                    "prompt" to stringProp("歌曲主题、故事、情绪、曲风或人声偏好"),
                    "autoStart" to boolProp("仅当用户明确要求“直接开录不用确认歌词”时传 true，默认 false 先展示词曲企划卡")
                ),
                required = listOf("prompt")
            )
        ),

        // Domain 6: Chief-of-Staff 主 Agent (Mail + DingTalk Schedule/Todos + Meeting Prep + HuggingFace Radar)
        AssistantToolSpec(
            name = "chief_check_mail",
            description = "查看用户的邮箱收件箱：筛选需要关注的重点/待处理邮件、未读邮件、或待确认回复草稿。",
            parametersSchema = objSchema(
                props = mapOf(
                    "sync" to boolProp("是否先实时拉取最新 IMAP 邮件（默认 false 秒级读取缓存，用户要求刷新时传 true）"),
                    "filter" to stringProp("important | all | unread | pending_drafts"),
                    "query" to stringProp("可选发件人/主题/关键词筛选"),
                    "limit" to intProp("返回条数上限，默认 8")
                )
            )
        ),
        AssistantToolSpec(
            name = "chief_mail_action",
            description = "执行邮件动作：draft_reply（AI 起草回复，安全）、archive_noise（批量归档推广通知到 OMS-Archive，安全）、mark_read（标为已读，安全）、send_draft（真正发信，必须用户明确二次确认后才可传 confirmed=true）。",
            parametersSchema = objSchema(
                props = mapOf(
                    "action" to stringProp("draft_reply | send_draft | archive_noise | mark_read"),
                    "mailId" to stringProp("目标邮件 ID"),
                    "draftId" to stringProp("发送草稿时的 draftId"),
                    "instruction" to stringProp("起草回复时的意图与要点"),
                    "confirmed" to boolProp("仅在用户明确确认发送邮件时传 true，默认 false")
                ),
                required = listOf("action")
            )
        ),
        AssistantToolSpec(
            name = "chief_check_schedule",
            description = "查询用户的钉钉日历会议安排与钉钉待办/逾期任务。",
            parametersSchema = objSchema(
                props = mapOf(
                    "range" to stringProp("today | tomorrow | week | next（默认 today）"),
                    "includeTodos" to boolProp("是否附带钉钉待办与逾期任务，默认 true")
                )
            )
        ),
        AssistantToolSpec(
            name = "chief_prepare_meeting",
            description = "为指定会议或下一场即将开始的会议自动做会前准备：联动钉钉日程、相关往来邮件、个人知识库 Vault 与待办承诺，生成结构化会前准备清单并同步推送到手机；若用户要求「帮我把材料/调研彻底准备好」，传 deepPrep=true 同步派发 Mac 后台 Agent 深度产文。",
            parametersSchema = objSchema(
                props = mapOf(
                    "meetingQuery" to stringProp("会议主题或关键词；留空自动选择下一场最近会议"),
                    "deepPrep" to boolProp("是否同时派单给 Mac 后台智能体做深度调研/材料撰稿，默认 false"),
                    "pushToPhone" to boolProp("是否将生成的会前简报推送到手机，默认 true")
                )
            )
        ),
        AssistantToolSpec(
            name = "chief_hf_radar",
            description = "获取 HuggingFace 每日热门、流行、值得关注的开源 AI 模型雷达（支持按 llm/vlm/audio/video/agent/code 赛道筛选与实时刷新）。",
            parametersSchema = objSchema(
                props = mapOf(
                    "refresh" to boolProp("是否立即在线拉取 HuggingFace 最新榜单，默认 false（当天无缓存时自动拉取）"),
                    "track" to stringProp("all | llm | vlm | audio | video | agent | code"),
                    "limit" to intProp("返回模型条数，默认 6")
                )
            )
        ),
        AssistantToolSpec(
            name = "chief_drive_radar",
            description = "读取用户 Google Drive 调研目录（如小君协作/论文雷达/专题论文索引）生成今日新增速览或下一篇未读存量精读推荐。",
            parametersSchema = objSchema(
                props = mapOf(
                    "next" to boolProp("当用户说“换一篇/下一篇”时传 true，跳过 24h 新增直接挑选下一篇未推送的存量专题"),
                    "dryRun" to boolProp("仅预览不写入已推送记录，默认 false")
                )
            )
        ),
        AssistantToolSpec(
            name = "chief_drive_search",
            description = "按关键词检索用户 Google Drive 调研目录中的论文索引、每日简报和研究笔记。",
            parametersSchema = objSchema(
                props = mapOf(
                    "query" to stringProp("主题、论文名或关键词（留空则返回目录概览）"),
                    "limit" to intProp("返回条数上限，默认 6")
                )
            )
        ),
        AssistantToolSpec(
            name = "chief_daily_brief",
            description = "一键生成随身总管综合简报：合并今日钉钉会议、重点邮件、待办与今日 HuggingFace 热门新模型。",
            parametersSchema = objSchema(
                props = mapOf(
                    "refreshRadar" to boolProp("是否同时刷新 HuggingFace 榜单")
                )
            )
        ),
        AssistantToolSpec(
            name = "chief_schedule_manage",
            description = "管理用户通过自然语言设定的个人定时提醒、周期 Cron 任务（如每周五下午4点汇总、每天早9点提醒）以及条件监控盯办（网页更新监控 url_watch、指定发件人或关键词邮件盯办 mail_watch）。支持列出、创建、更新、暂停、恢复、删除和立即执行。",
            parametersSchema = objSchema(
                props = mapOf(
                    "action" to stringProp("list | create | update | pause | resume | delete | run_now"),
                    "id" to stringProp("操作已有任务时的任务 ID（update/pause/resume/delete/run_now 必填）"),
                    "title" to stringProp("简短清晰的任务标题，如「周五复盘本周工作」「盯紧某网页发布更新」"),
                    "kind" to stringProp("once（一次性定时）| cron（周期计划）| watcher（周期条件监控）"),
                    "cronExpr" to stringProp("标准 5 段 Cron 表达式（分 时 日 月 周），如每周五16:00为 '0 16 * * 5'，工作日9:00为 '0 9 * * 1-5'"),
                    "runAtIso" to stringProp("一次性任务的 ISO-8601 本地或带时区触发时间，如 '2026-12-23T15:00:00+08:00'"),
                    "delayMinutes" to intProp("一次性任务相对当前时间的延迟分钟数（如两小时后填 120）"),
                    "intervalMinutes" to intProp("条件监控（watcher）的轮询间隔分钟数（15~1440，默认 60）"),
                    "actionKind" to stringProp("reminder（直接提醒）| chief_prompt（定时生成综合摘要）| agent_dispatch（定时派 Mac Agent 执行）| url_watch（网页变化监控）| mail_watch（邮件条件盯办）"),
                    "message" to stringProp("提醒正文内容"),
                    "prompt" to stringProp("定时执行或生成摘要时的具体指令"),
                    "url" to stringProp("url_watch 监控的公网 http/https 网址"),
                    "keyword" to stringProp("url_watch 或 mail_watch 关注的关键词"),
                    "sender" to stringProp("mail_watch 关注的发件人姓名或邮箱"),
                    "projectQuery" to stringProp("agent_dispatch 可选的目标 Mac 项目名或路径"),
                    "backend" to stringProp("agent_dispatch 可选执行引擎：agy | codex"),
                    "quietPolicy" to stringProp("respect（默认遵守夜间免打扰）| urgent_bypass（重要提醒突破静默）")
                ),
                required = listOf("action")
            )
        ),
        AssistantToolSpec(
            name = "chief_heartbeat_run",
            description = "立即执行一次跨通道主动参谋巡检（Heartbeat Patrol），综合扫描超18小时未回复的重要邮件、钉钉逾期待办、未闭环承诺和 Mac 后台异常/卡住任务，并给出高价值行动建议。",
            parametersSchema = objSchema(
                props = mapOf(
                    "emitCard" to boolProp("是否同时作为主动卡片推送到通知栏，对话中直接回复时传 false（默认 false）")
                )
            )
        ),
        AssistantToolSpec(
            name = "chief_commitment_action",
            description = "管理和闭环用户的个人承诺/未闭环事项（SecretaryCore commitments）：列出开放承诺、标记完成(done)、顺延提醒(snooze)、放弃删除(dismiss)或转派 Mac 后台智能体推进(dispatch)。",
            parametersSchema = objSchema(
                props = mapOf(
                    "action" to stringProp("list | done | snooze | dismiss | dispatch"),
                    "commitmentId" to stringProp("目标承诺 ID（done/snooze/dismiss/dispatch 必填）"),
                    "snoozeHours" to intProp("顺延小时数（1~168，默认 24）"),
                    "includeDone" to boolProp("list 时是否包含已完成承诺，默认 false"),
                    "prompt" to stringProp("dispatch 时附加给 Mac Agent 的具体推进指令"),
                    "backend" to stringProp("dispatch 可选执行引擎：agy | codex")
                ),
                required = listOf("action")
            )
        ),
        AssistantToolSpec(
            name = "chief_journal_done",
            description = "对 Mac 端同步的日历手账条目执行闭环操作：标记完成/未完成，或顺延到明天/指定日期。",
            parametersSchema = objSchema(
                props = mapOf(
                    "entryId" to stringProp("日历手账条目 ID"),
                    "done" to boolProp("true 标为完成，false 恢复未完成（默认 true）"),
                    "snoozeToTomorrow" to boolProp("传 true 将该手账顺延至明天"),
                    "snoozeToDate" to stringProp("顺延到指定日期 YYYY-MM-DD")
                ),
                required = listOf("entryId")
            )
        ),

        // Domain 7 (v5.3): On-Demand Mac Skill/MCP Discovery & Durable Multi-Step Workflows
        AssistantToolSpec(
            name = "mac_skill_search",
            description = "按需检索家里 Mac 上已安装的 Codex Skills、外部 MCP 服务和长尾参谋能力（如百度地图/高德/微信读书/3D打印/YouTube字幕/翻译/HuggingFace/Drive 等），返回 Top-K 可调用工具 ID 与参数提示。",
            parametersSchema = objSchema(
                props = mapOf(
                    "query" to stringProp("能力需求或关键词，如「微信读书」「翻译」「高德地图」「HuggingFace」「论文」"),
                    "limit" to intProp("返回条数上限，默认 5")
                ),
                required = listOf("query")
            )
        ),
        AssistantToolSpec(
            name = "mac_skill_invoke",
            description = "调用通过 mac_skill_search 发现的 Mac Skill、MCP 工具或长尾参谋能力。涉及对外写入的工具必须先获用户确认再传 confirmed=true。",
            parametersSchema = objSchema(
                props = mapOf(
                    "toolId" to stringProp("由 mac_skill_search 返回的工具 ID，如 'skill:weread-skills' / 'chief:chief_hf_radar' / 'mcp:xxx'"),
                    "argsJson" to stringProp("可选 JSON 对象字符串形式的调用参数"),
                    "prompt" to stringProp("调用 Skill 时的自然语言任务需求"),
                    "confirmed" to boolProp("仅当该工具为 write_confirm 且用户已明确确认时传 true")
                ),
                required = listOf("toolId")
            )
        ),
        AssistantToolSpec(
            name = "chief_workflow_manage",
            description = "管理 Mac 持久化多步异步工作流（支持跨重启断点续跑、发手机审批卡等待拍板、以及将成功流程另存为个人常用模板 Saved Routine）。适合跨多步或需中途人工拍板的复杂私人事务。",
            parametersSchema = objSchema(
                props = mapOf(
                    "action" to stringProp("list | create | approve | cancel | resume | save_routine | list_routines | run_routine"),
                    "workflowId" to stringProp("已有工作流 ID（approve/cancel/resume/save_routine 必填）"),
                    "title" to stringProp("工作流标题（create 时填）"),
                    "goal" to stringProp("工作流总目标描述（create 时填）"),
                    "stepsJson" to stringProp("可选 JSON 数组定义步骤：[{\"name\":\"...\",\"kind\":\"chief_tool|skill_invoke|llm_synthesize|user_approval|mac_agent\",\"toolName\":\"...\",\"prompt\":\"...\",\"approvalQuestion\":\"...\"}]"),
                    "decisionNote" to stringProp("批准或取消时的补充意见"),
                    "routineName" to stringProp("另存常用模板时的名称"),
                    "routineId" to stringProp("run_routine 时的模板 ID")
                ),
                required = listOf("action")
            )
        ),
        AssistantToolSpec(
            name = "chief_audit_summary",
            description = "查看随行助理近期在 Mac 后台执行的自主动作审计与 LLM 费用账本（包含主动推送/折叠统计、定时触发、工作流步进、技能调用、Token 消耗与估算美元费用）。",
            parametersSchema = objSchema(
                props = mapOf(
                    "windowHours" to intProp("回溯小时数，默认 24（最大 720）")
                )
            )
        )
    )

    /**
     * v5.3 Lean always-on core tool set (12 tools) cutting default prompt tool schema size by >= 40%.
     * Long-tail local tools auto-mount on intent keywords, while Mac Skills/MCP/long-tail Chief tools
     * are discovered on demand via `mac_skill_search` + `mac_skill_invoke`.
     */
    val CORE_TOOL_NAMES: Set<String> = linkedSetOf(
        "vault_and_chisu_search",
        "memory_manage",
        "todo_manage",
        "phone_launch_app",
        "phone_call_contact",
        "mac_agent_dispatch",
        "chief_check_mail",
        "chief_check_schedule",
        "chief_schedule_manage",
        "mac_skill_search",
        "mac_skill_invoke",
        "chief_workflow_manage"
    )

    val CORE_TOOLS: List<AssistantToolSpec> = ALL_TOOLS.filter { it.name in CORE_TOOL_NAMES }

    private val TOOLS_BY_NAME: Map<String, AssistantToolSpec> = ALL_TOOLS.associateBy { it.name }

    fun selectToolsForTurn(userMessage: String): List<AssistantToolSpec> {
        val text = userMessage.trim().lowercase()
        if (text.isBlank()) return CORE_TOOLS

        val selected = LinkedHashMap<String, AssistantToolSpec>()
        for (t in CORE_TOOLS) selected[t.name] = t

        fun add(vararg names: String) {
            for (n in names) TOOLS_BY_NAME[n]?.let { selected[n] = it }
        }

        if (Regex("(闹钟|叫醒|定时响)").containsMatchIn(text)) add("alarm_set")
        if (Regex("(日历|日程|安排|手账|记一下|记在|记事|行程)").containsMatchIn(text)) {
            add("calendar_query", "calendar_add", "calendar_journal_add", "calendar_journal_list", "chief_journal_done")
        }
        if (Regex("(导航|路线|怎么去|高德|地图)").containsMatchIn(text)) add("phone_navigate_map")
        if (Regex("(https?://|youtube|github|网址|网页|伴读)").containsMatchIn(text)) add("phone_open_webapp")
        if (Regex("(视频|短片|vlog|mv|拍片|分镜)").containsMatchIn(text)) add("studio_plan_video")
        if (Regex("(写歌|作曲|编曲|配乐|背景音乐|歌词)").containsMatchIn(text)) add("studio_plan_song")
        if (Regex("(邮件|草稿|回复|归档|发信|已读|mail)").containsMatchIn(text)) add("chief_mail_action")
        if (Regex("(会议|会前|备会|提纲|开会)").containsMatchIn(text)) add("chief_prepare_meeting")
        if (Regex("(huggingface|hf|开源模型|热门模型|新模型)").containsMatchIn(text)) add("chief_hf_radar")
        if (Regex("(drive|google|论文|调研|换一篇|精读)").containsMatchIn(text)) add("chief_drive_radar", "chief_drive_search")
        if (Regex("(简报|晨报|晚报|今日安排|汇总)").containsMatchIn(text)) add("chief_daily_brief")
        if (Regex("(巡检|漏掉|遗漏|全局检查)").containsMatchIn(text)) add("chief_heartbeat_run")
        if (Regex("(承诺|未闭环|顺延|清账|逾期)").containsMatchIn(text)) add("chief_commitment_action", "chief_journal_done")
        if (Regex("(审计|账本|花费|费用|花了多少|token|干了什么|做了什么|后台记录|成本)").containsMatchIn(text)) add("chief_audit_summary")
        if (Regex("(路由|分工|主力|默认派给|绑定项目|配额)").containsMatchIn(text)) add("routing_policy_manage")
        if (Regex("(项目|工作区|diff|进度|锁屏|点亮|解锁|防休眠|盯办|mac)").containsMatchIn(text)) {
            add("mac_list_workspaces", "mac_agent_inspect_diff", "mac_device_control", "assistant_watch_task")
        }

        return selected.values.toList()
    }

    fun estimateSchemaChars(tools: List<AssistantToolSpec>): Int {
        var total = 0
        for (t in tools) {
            total += t.name.length + t.description.length + t.parametersSchema.toString().length
        }
        return total
    }

    /**
     * Fuzzy matches a natural-language project reference (e.g. "oms", "one more step", "青简")
     * against discovered Mac workspaces, recent agent sessions, and configured project bindings.
     *
     * Never silently misroutes an explicit non-empty project query to an unrelated first project;
     * when the local project catalog hasn't discovered it yet, returns the canonical project key/query
     * so Mac's `AgentSessionHub.resolveWorkspace(...)` resolves it authoritatively on disk.
     */
    fun matchWorkspacePath(
        query: String,
        projects: List<RemoteAgentProjectUi>,
        sessions: List<RemoteAgentSessionUi>,
        projectBindings: List<AgentProjectBinding> = emptyList()
    ): String {
        val raw = query.trim()
        if (raw.startsWith("/")) return raw.trimEnd('/').ifEmpty { "/" }
        val candidates = LinkedHashMap<String, String>() // path -> searchable label
        for (p in projects) {
            if (p.projectPath.isNotBlank()) {
                val clean = p.projectPath.trimEnd('/').ifEmpty { "/" }
                candidates[clean] = "${p.displayName} ${clean.substringAfterLast('/')} $clean".lowercase()
            }
        }
        for (s in sessions) {
            if (s.workspacePath.isNotBlank()) {
                val clean = s.workspacePath.trimEnd('/').ifEmpty { "/" }
                if (clean !in candidates) {
                    candidates[clean] = "${s.projectDisplayName} ${clean.substringAfterLast('/')} $clean".lowercase()
                }
            }
        }
        if (raw.isEmpty()) return candidates.keys.firstOrNull().orEmpty()

        val norm = raw.lowercase().replace("-", "_").replace(" ", "_")
        val bindingCanonical = projectBindings.firstOrNull { b ->
            val normKey = b.projectKey.trim().lowercase().replace("-", "_").replace(" ", "_")
            norm == normKey || b.aliases.any { it.trim().lowercase().replace("-", "_").replace(" ", "_") == norm }
        }?.projectKey?.trim()?.takeIf { it.isNotEmpty() }

        val canonical = when {
            bindingCanonical != null -> bindingCanonical
            norm in setOf("oms", "青简", "咫尺", "onemorestep", "one_more_step") -> "one_more_step"
            else -> raw
        }
        if (canonical.startsWith("/")) return canonical.trimEnd('/').ifEmpty { "/" }
        val alias = canonical.lowercase().replace("-", "_").replace(" ", "_")

        if (candidates.isEmpty()) return canonical

        // 1. Exact folder basename match
        candidates.entries.firstOrNull { (path, _) ->
            path.substringAfterLast('/').lowercase().replace("-", "_") == alias
        }?.let { return it.key }

        // 2. Substring match on display name or path
        candidates.entries.firstOrNull { (_, label) ->
            label.replace("-", "_").contains(alias) || label.replace("-", "_").contains(norm)
        }?.let { return it.key }

        // 3. Tokenized fuzzy match (e.g. "3D外壳" -> ["3d", "外壳"] matching "3D 参数化硬件外壳")
        val queryTokens = Regex("""[a-z0-9_]+|[\u4e00-\u9fa5]{2,}""")
            .findAll(raw.lowercase())
            .map { it.value }
            .filter { it.length >= 2 }
            .toList()
        if (queryTokens.isNotEmpty()) {
            candidates.entries.firstOrNull { (_, label) ->
                val compactLabel = label.replace(" ", "").replace("-", "_")
                queryTokens.all { tok -> compactLabel.contains(tok) }
            }?.let { return it.key }
        }

        // 4. Preserve explicit project key/query for Mac-side workspace resolution instead of misrouting to an unrelated repo
        return canonical
    }
}
