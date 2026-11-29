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
            description = "管理随身助理的待办/未闭环事项：list(列出)、add(新增待办)、toggle(完成或取消完成指定id)。",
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
            name = "vault_and_chisu_search",
            description = "按关键词联合检索用户的个人知识库(Vault)、微信尺素归档文章与历史工作记忆。",
            parametersSchema = objSchema(
                props = mapOf("query" to stringProp("精炼检索关键词")),
                required = listOf("query")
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
            description = "在内置免VPN应用舱打开指定网址（支持 YouTube/Google/GitHub/X 等直达）。",
            parametersSchema = objSchema(
                props = mapOf(
                    "url" to stringProp("完整 https 网址"),
                    "title" to stringProp("页面标题")
                ),
                required = listOf("url")
            )
        ),

        // Domain 3: Home Mac Remote Agents (Codex / Antigravity / WorkBuddy / OpenCode) & Mac OS
        AssistantToolSpec(
            name = "mac_list_workspaces",
            description = "列出家里 Mac 上的代码仓库目录及当前活跃的 Codex / Antigravity / WorkBuddy / OpenCode 会话。",
            parametersSchema = objSchema(emptyMap())
        ),
        AssistantToolSpec(
            name = "mac_agent_dispatch",
            description = "远程指挥家里 Mac 上的智能体（默认 codex，也支持 agy/workbuddy/opencode）新建或接续代码研发任务，并自动在当前对话挂载实时盯办卡与完工通知（即使户外弱网也会经云端密文信箱可靠投递）。",
            parametersSchema = objSchema(
                props = mapOf(
                    "backend" to stringProp("智能体后端：codex（默认）| agy | workbuddy | opencode"),
                    "projectQuery" to stringProp("项目名称或路径关键词（如 one_more_step / oms / cad）"),
                    "sessionId" to stringProp("可选：若要接续已有会话则填其 sessionId，新建任务留空"),
                    "prompt" to stringProp("清晰完整的执行指令（包含目标、约束与是否需要跑测试）"),
                    "titleHint" to stringProp("简短任务标题（18字以内）"),
                    "watchWhenDone" to boolProp("任务完成或卡审批时是否主动推送通知/耳机播报汇报，默认 true")
                ),
                required = listOf("prompt")
            )
        ),
        AssistantToolSpec(
            name = "mac_agent_inspect_diff",
            description = "查询家里 Mac 上指定智能体任务的最新执行进度以及工作区 Git Diff 代码变更统计。",
            parametersSchema = objSchema(
                props = mapOf(
                    "backend" to stringProp("codex | agy | workbuddy | opencode"),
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
                    "speakOnHeadset" to boolProp("佩戴耳机时是否语音轻声汇报，默认 true")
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
        )
    )

    /**
     * Fuzzy matches a natural-language project reference (e.g. "oms", "one more step", "青简")
     * against discovered Mac workspaces and recent agent sessions.
     */
    fun matchWorkspacePath(
        query: String,
        projects: List<RemoteAgentProjectUi>,
        sessions: List<RemoteAgentSessionUi>
    ): String {
        val raw = query.trim()
        if (raw.startsWith("/")) return raw
        val candidates = LinkedHashMap<String, String>() // path -> searchable label
        for (p in projects) {
            if (p.projectPath.isNotBlank()) {
                candidates[p.projectPath] = "${p.displayName} ${p.projectPath.substringAfterLast('/')} ${p.projectPath}".lowercase()
            }
        }
        for (s in sessions) {
            if (s.workspacePath.isNotBlank() && s.workspacePath !in candidates) {
                candidates[s.workspacePath] = "${s.projectDisplayName} ${s.workspacePath.substringAfterLast('/')} ${s.workspacePath}".lowercase()
            }
        }
        if (candidates.isEmpty()) return ""
        if (raw.isEmpty()) return candidates.keys.first()

        val norm = raw.lowercase().replace("-", "_").replace(" ", "_")
        val alias = when {
            norm in setOf("oms", "青简", "咫尺", "onemorestep") -> "one_more_step"
            else -> norm
        }

        // 1. Exact folder basename match
        candidates.entries.firstOrNull { (path, _) ->
            path.substringAfterLast('/').lowercase().replace("-", "_") == alias
        }?.let { return it.key }

        // 2. Substring match on display name or path
        candidates.entries.firstOrNull { (_, label) ->
            label.replace("-", "_").contains(alias)
        }?.let { return it.key }

        return candidates.keys.first()
    }
}
