package com.oms.client.cockpit

import com.oms.core.ai.MiniJson

enum class AgentTaskCategory(val key: String, val label: String) {
    OMS_SELF_HEAL("oms_self_heal", "OMS 自身诊断与进化"),
    CODING_CORE("coding_core", "主力研发与复杂工程"),
    CODING_PARALLEL_REVIEW("coding_parallel_review", "代码审阅与并行开发"),
    OFFICE_COLLAB("office_collab", "办公协作与文档事务"),
    GENERAL("general", "通用 Mac 重任务");

    companion object {
        fun fromKey(raw: String?): AgentTaskCategory {
            val s = raw.orEmpty().trim().lowercase()
            return when (s) {
                "oms_self_heal", "oms_self_evolution", "self_heal" -> OMS_SELF_HEAL
                "coding_core", "coding", "engineering" -> CODING_CORE
                "coding_parallel_review", "review", "code_review", "parallel" -> CODING_PARALLEL_REVIEW
                "office_collab", "office", "dingtalk", "collab" -> OFFICE_COLLAB
                else -> GENERAL
            }
        }
    }
}

enum class QuotaFallbackMode(val key: String, val label: String) {
    ASK_BEFORE_FALLBACK("ask_before_fallback", "配额低时提醒"),
    AUTO("auto", "配额低时自动切备用"),
    OFF("off", "关闭配额兜底");

    companion object {
        fun fromKey(raw: String?): QuotaFallbackMode = when (raw.orEmpty().trim().lowercase()) {
            "auto" -> AUTO
            "off" -> OFF
            else -> ASK_BEFORE_FALLBACK
        }
    }
}

data class AgentCategoryRule(
    val primary: String,
    val fallback: String? = null,
    val strictPin: Boolean = false
)

data class AgentProjectBinding(
    val projectKey: String,
    val aliases: List<String> = emptyList(),
    val backend: String,
    val strictPin: Boolean = false,
    val note: String = ""
)

data class AgentRoutingPolicy(
    val version: Int = 1,
    val defaultBackend: String = "agy",
    val enabledBackends: List<String> = listOf("agy", "codex", "workbuddy", "opencode"),
    val quotaFallbackMode: QuotaFallbackMode = QuotaFallbackMode.ASK_BEFORE_FALLBACK,
    val lowQuotaThresholdPercent: Int = 10,
    val categoryRules: Map<AgentTaskCategory, AgentCategoryRule> = defaultCategoryRules(),
    val projectBindings: List<AgentProjectBinding> = defaultProjectBindings(),
    val updatedAtMs: Long = 0L
) {
    companion object {
        val ALL_BACKENDS = listOf("agy", "codex", "workbuddy", "opencode")

        fun normalizeBackend(raw: String?, fallback: String = "agy"): String {
            return when (raw.orEmpty().trim().lowercase()) {
                "agy", "antigravity" -> "agy"
                "codex", "chatgpt" -> "codex"
                "workbuddy", "codebuddy" -> "workbuddy"
                "opencode" -> "opencode"
                else -> fallback
            }
        }

        fun normalizeExplicitBackend(raw: String?): String? {
            val cleaned = raw.orEmpty().trim().lowercase()
            if (cleaned.isEmpty()) return null
            return when (cleaned) {
                "agy", "antigravity" -> "agy"
                "codex", "chatgpt" -> "codex"
                "workbuddy", "codebuddy" -> "workbuddy"
                "opencode" -> "opencode"
                else -> null
            }
        }

        fun backendDisplayLabel(backend: String): String = when (normalizeBackend(backend)) {
            "agy" -> "Antigravity"
            "codex" -> "Codex"
            "workbuddy" -> "WorkBuddy"
            "opencode" -> "OpenCode"
            else -> backend
        }

        fun defaultCategoryRules(): Map<AgentTaskCategory, AgentCategoryRule> = linkedMapOf(
            AgentTaskCategory.OMS_SELF_HEAL to AgentCategoryRule("agy", "codex", strictPin = true),
            AgentTaskCategory.CODING_CORE to AgentCategoryRule("agy", "codex", strictPin = false),
            AgentTaskCategory.CODING_PARALLEL_REVIEW to AgentCategoryRule("codex", "agy", strictPin = false),
            AgentTaskCategory.OFFICE_COLLAB to AgentCategoryRule("workbuddy", "agy", strictPin = false),
            AgentTaskCategory.GENERAL to AgentCategoryRule("agy", "codex", strictPin = false)
        )

        fun defaultProjectBindings(): List<AgentProjectBinding> = listOf(
            AgentProjectBinding(
                projectKey = "one_more_step",
                aliases = listOf("oms", "青简", "咫尺", "onemorestep", "one_more_step"),
                backend = "agy",
                strictPin = true,
                note = "OMS 自身问题诊断修复与自我进化固定派发给 Antigravity"
            )
        )

        fun defaultPolicy(nowMs: Long = System.currentTimeMillis()): AgentRoutingPolicy = AgentRoutingPolicy(
            version = 1,
            defaultBackend = "agy",
            enabledBackends = ALL_BACKENDS,
            quotaFallbackMode = QuotaFallbackMode.ASK_BEFORE_FALLBACK,
            lowQuotaThresholdPercent = 10,
            categoryRules = defaultCategoryRules(),
            projectBindings = defaultProjectBindings(),
            updatedAtMs = nowMs
        )
    }

    fun toJsonString(): String {
        val catMap = LinkedHashMap<String, Any?>()
        AgentTaskCategory.entries.forEach { cat ->
            val rule = categoryRules[cat] ?: defaultCategoryRules()[cat]!!
            val rm = LinkedHashMap<String, Any?>()
            rm["primary"] = normalizeBackend(rule.primary)
            if (!rule.fallback.isNullOrBlank() && rule.fallback != rule.primary) {
                rm["fallback"] = normalizeBackend(rule.fallback)
            }
            rm["strictPin"] = rule.strictPin
            catMap[cat.key] = rm
        }
        val bindList = projectBindings.map { b ->
            val bm = LinkedHashMap<String, Any?>()
            bm["projectKey"] = b.projectKey
            bm["aliases"] = b.aliases
            bm["backend"] = normalizeBackend(b.backend)
            bm["strictPin"] = b.strictPin
            if (b.note.isNotBlank()) bm["note"] = b.note
            bm
        }
        val root = LinkedHashMap<String, Any?>()
        root["version"] = 1
        root["defaultBackend"] = normalizeBackend(defaultBackend)
        root["enabledBackends"] = enabledBackends.map { normalizeBackend(it) }.distinct()
        root["quotaFallbackMode"] = quotaFallbackMode.key
        root["lowQuotaThresholdPercent"] = lowQuotaThresholdPercent.coerceIn(1, 50)
        root["categoryRules"] = catMap
        root["projectBindings"] = bindList
        root["updatedAtMs"] = updatedAtMs
        return MiniJson.stringify(root)
    }

    fun buildCompactPromptSummary(projects: List<RemoteAgentProjectUi>): String {
        val projNames = projects.take(10).map { it.displayName.ifBlank { it.projectPath.substringAfterLast('/') } }
            .filter { it.isNotBlank() }.distinct()
        val bindSummary = projectBindings.take(6).joinToString("；") { b ->
            "${b.projectKey}→${backendDisplayLabel(b.backend)}"
        }
        val catSummary = listOf(
            "OMS自修复→${backendDisplayLabel(categoryRules[AgentTaskCategory.OMS_SELF_HEAL]?.primary ?: "agy")}",
            "主力研发→${backendDisplayLabel(categoryRules[AgentTaskCategory.CODING_CORE]?.primary ?: "agy")}",
            "代码审阅/并行→${backendDisplayLabel(categoryRules[AgentTaskCategory.CODING_PARALLEL_REVIEW]?.primary ?: "codex")}",
            "办公协作/钉钉→${backendDisplayLabel(categoryRules[AgentTaskCategory.OFFICE_COLLAB]?.primary ?: "workbuddy")}"
        ).joinToString("，")
        return buildString {
            appendLine("【Mac 路由与项目概况（默认主力：${backendDisplayLabel(defaultBackend)}）】")
            appendLine("- 默认分工：$catSummary")
            if (bindSummary.isNotBlank()) appendLine("- 项目硬绑定：$bindSummary")
            if (projNames.isNotEmpty()) appendLine("- Mac 已知项目：${projNames.joinToString("、")}")
        }.trim()
    }
}

object AgentRoutingPolicyJson {
    @Suppress("UNCHECKED_CAST")
    fun fromJsonString(raw: String?): AgentRoutingPolicy {
        if (raw.isNullOrBlank()) return AgentRoutingPolicy.defaultPolicy()
        return runCatching {
            val map = MiniJson.parseObject(raw)
            fromMap(map)
        }.getOrElse { AgentRoutingPolicy.defaultPolicy() }
    }

    @Suppress("UNCHECKED_CAST")
    fun fromMap(map: Map<String, Any?>): AgentRoutingPolicy {
        val defaults = AgentRoutingPolicy.defaultPolicy()
        val defBackend = AgentRoutingPolicy.normalizeBackend(map["defaultBackend"]?.toString(), defaults.defaultBackend)
        val enabled = (map["enabledBackends"] as? List<*>)
            ?.mapNotNull { it?.toString()?.takeIf(String::isNotBlank) }
            ?.map { AgentRoutingPolicy.normalizeBackend(it, defBackend) }
            ?.distinct()
            ?.takeIf { it.isNotEmpty() }
            ?: defaults.enabledBackends
        val quotaMode = QuotaFallbackMode.fromKey(map["quotaFallbackMode"]?.toString())
        val threshold = ((map["lowQuotaThresholdPercent"] as? Number)?.toInt()
            ?: map["lowQuotaThresholdPercent"]?.toString()?.toIntOrNull()
            ?: defaults.lowQuotaThresholdPercent).coerceIn(1, 50)

        val rawCats = map["categoryRules"] as? Map<String, Any?> ?: emptyMap()
        val cats = LinkedHashMap<AgentTaskCategory, AgentCategoryRule>()
        AgentTaskCategory.entries.forEach { cat ->
            val defRule = defaults.categoryRules[cat]!!
            val incoming = rawCats[cat.key] as? Map<String, Any?>
            if (incoming != null) {
                val primary = AgentRoutingPolicy.normalizeBackend(incoming["primary"]?.toString(), defRule.primary)
                val fbRaw = incoming["fallback"]?.toString()?.trim().orEmpty()
                val fallback = if (fbRaw.isNotEmpty()) AgentRoutingPolicy.normalizeBackend(fbRaw, defRule.fallback ?: "codex") else defRule.fallback
                val strict = incoming["strictPin"] as? Boolean ?: defRule.strictPin
                cats[cat] = AgentCategoryRule(
                    primary = primary,
                    fallback = fallback?.takeIf { it != primary },
                    strictPin = strict
                )
            } else {
                cats[cat] = defRule
            }
        }

        val rawBinds = map["projectBindings"] as? List<*>
        val binds = if (rawBinds != null) {
            rawBinds.mapNotNull { item ->
                val bm = item as? Map<String, Any?> ?: return@mapNotNull null
                val key = bm["projectKey"]?.toString()?.trim().orEmpty()
                if (key.isEmpty()) return@mapNotNull null
                val aliases = (bm["aliases"] as? List<*>)
                    ?.mapNotNull { it?.toString()?.trim()?.takeIf(String::isNotEmpty) }
                    ?.distinct()
                    ?: emptyList()
                AgentProjectBinding(
                    projectKey = key,
                    aliases = aliases,
                    backend = AgentRoutingPolicy.normalizeBackend(bm["backend"]?.toString(), defBackend),
                    strictPin = bm["strictPin"] as? Boolean ?: false,
                    note = bm["note"]?.toString()?.trim().orEmpty()
                )
            }
        } else {
            defaults.projectBindings
        }

        val updated = (map["updatedAtMs"] as? Number)?.toLong()
            ?: map["updatedAtMs"]?.toString()?.toLongOrNull()
            ?: System.currentTimeMillis()

        return AgentRoutingPolicy(
            version = 1,
            defaultBackend = defBackend,
            enabledBackends = if (defBackend in enabled) enabled else listOf(defBackend) + enabled,
            quotaFallbackMode = quotaMode,
            lowQuotaThresholdPercent = threshold,
            categoryRules = cats,
            projectBindings = binds,
            updatedAtMs = updated
        )
    }
}

data class RoutingResolutionInput(
    val explicitBackend: String? = null,
    val taskCategory: String? = null,
    val projectQuery: String = "",
    val sessionId: String = "",
    val prompt: String = ""
)

data class RoutingResolutionResult(
    val backend: String,
    val workspacePath: String,
    val taskCategory: AgentTaskCategory,
    val strictPin: Boolean,
    val reason: String,
    val fallbackApplied: Boolean = false,
    val lowQuotaWarning: String = ""
)

object AgentRoutingResolver {

    fun resolve(
        input: RoutingResolutionInput,
        policy: AgentRoutingPolicy,
        projects: List<RemoteAgentProjectUi>,
        sessions: List<RemoteAgentSessionUi>,
        quotas: RemoteAgentQuotasUi? = null
    ): RoutingResolutionResult {
        val cat = inferTaskCategory(input.taskCategory, input.projectQuery, input.prompt)
        val promptMentionedBinding = if (input.projectQuery.isBlank()) {
            findBindingMentionedInPrompt(input.prompt, policy.projectBindings)
        } else null
        val effectiveProjectQuery = when {
            input.projectQuery.isNotBlank() -> input.projectQuery
            promptMentionedBinding != null -> promptMentionedBinding.projectKey
            cat == AgentTaskCategory.OMS_SELF_HEAL -> "one_more_step"
            else -> ""
        }
        val workspacePath = AssistantToolCatalog.matchWorkspacePath(
            query = effectiveProjectQuery,
            projects = projects,
            sessions = sessions,
            projectBindings = policy.projectBindings
        )

        // Priority 1: Continue existing session in-place (never switch backend mid-session)
        if (input.sessionId.isNotBlank()) {
            val matchedSession = sessions.firstOrNull { it.sessionId == input.sessionId }
            if (matchedSession != null) {
                return RoutingResolutionResult(
                    backend = AgentRoutingPolicy.normalizeBackend(matchedSession.backend, policy.defaultBackend),
                    workspacePath = matchedSession.workspacePath.ifBlank { workspacePath },
                    taskCategory = cat,
                    strictPin = true,
                    reason = "原位接续已有 ${AgentRoutingPolicy.backendDisplayLabel(matchedSession.backend)} 会话"
                )
            }
        }

        // Priority 2: User explicitly named an agent in this turn
        val explicit = AgentRoutingPolicy.normalizeExplicitBackend(input.explicitBackend)
        if (explicit != null) {
            return applyQuotaCheck(
                candidateBackend = explicit,
                fallbackBackend = policy.categoryRules[cat]?.fallback,
                strictPin = true,
                reason = "用户本轮指定 ${AgentRoutingPolicy.backendDisplayLabel(explicit)}",
                workspacePath = workspacePath,
                taskCategory = cat,
                policy = policy,
                quotas = quotas
            )
        }

        // Priority 3: Project binding rule (e.g. one_more_step -> agy strictPin=true)
        val matchedBinding = findMatchingProjectBinding(effectiveProjectQuery, workspacePath, policy.projectBindings)
        if (matchedBinding != null) {
            val catFallback = policy.categoryRules[cat]?.fallback
            return applyQuotaCheck(
                candidateBackend = AgentRoutingPolicy.normalizeBackend(matchedBinding.backend, policy.defaultBackend),
                fallbackBackend = catFallback?.takeIf { it != matchedBinding.backend },
                strictPin = matchedBinding.strictPin,
                reason = "项目绑定 ${matchedBinding.projectKey} → ${AgentRoutingPolicy.backendDisplayLabel(matchedBinding.backend)}",
                workspacePath = workspacePath,
                taskCategory = cat,
                policy = policy,
                quotas = quotas
            )
        }

        // Priority 4: Task category rule
        val catRule = policy.categoryRules[cat]
        if (catRule != null && cat != AgentTaskCategory.GENERAL) {
            return applyQuotaCheck(
                candidateBackend = AgentRoutingPolicy.normalizeBackend(catRule.primary, policy.defaultBackend),
                fallbackBackend = catRule.fallback,
                strictPin = catRule.strictPin,
                reason = "${cat.label} → ${AgentRoutingPolicy.backendDisplayLabel(catRule.primary)}",
                workspacePath = workspacePath,
                taskCategory = cat,
                policy = policy,
                quotas = quotas
            )
        }

        // Priority 5: Global default backend
        val defaultRule = policy.categoryRules[AgentTaskCategory.GENERAL]
        val defaultTarget = AgentRoutingPolicy.normalizeBackend(policy.defaultBackend, "agy")
        return applyQuotaCheck(
            candidateBackend = defaultTarget,
            fallbackBackend = defaultRule?.fallback?.takeIf { it != defaultTarget },
            strictPin = false,
            reason = "默认主力 → ${AgentRoutingPolicy.backendDisplayLabel(defaultTarget)}",
            workspacePath = workspacePath,
            taskCategory = cat,
            policy = policy,
            quotas = quotas
        )
    }

    private fun inferTaskCategory(rawCategory: String?, projectQuery: String, prompt: String): AgentTaskCategory {
        if (!rawCategory.isNullOrBlank()) return AgentTaskCategory.fromKey(rawCategory)
        val combined = "${projectQuery.lowercase()} ${prompt.lowercase()}"
        val omsHints = listOf("one_more_step", "onemorestep", "青简", "咫尺", "oms")
        val fixHints = listOf("报错", "异常", "崩溃", "bug", "修复", "诊断", "闪退", "卡死", "自我进化", "修一下")
        if (omsHints.any { combined.contains(it) } && fixHints.any { combined.contains(it) }) {
            return AgentTaskCategory.OMS_SELF_HEAL
        }
        val officeHints = listOf("钉钉", "周报", "日报", "会议纪要", "审批", "发邮件", "办公", "表格", "excel", "ppt")
        if (officeHints.any { combined.contains(it) }) return AgentTaskCategory.OFFICE_COLLAB
        val reviewHints = listOf("review", "代码审阅", "code review", "并行", "diff 审查")
        if (reviewHints.any { combined.contains(it) }) return AgentTaskCategory.CODING_PARALLEL_REVIEW
        return AgentTaskCategory.GENERAL
    }

    private fun findBindingMentionedInPrompt(
        prompt: String,
        bindings: List<AgentProjectBinding>
    ): AgentProjectBinding? {
        val rawPrompt = prompt.trim().lowercase()
        if (rawPrompt.isEmpty()) return null
        val normPrompt = rawPrompt.replace("-", "_")
        for (binding in bindings) {
            val normKey = binding.projectKey.trim().lowercase().replace("-", "_").replace(" ", "_")
            val tokens = buildList {
                if (normKey.isNotEmpty()) add(normKey)
                binding.aliases.forEach { a ->
                    val t = a.trim().lowercase().replace("-", "_").replace(" ", "_")
                    if (t.isNotEmpty()) add(t)
                }
            }
            if (tokens.any { tok ->
                    if (tok.length <= 3 && tok.all { it.isLetterOrDigit() && it.code < 128 }) {
                        // Avoid false positives on short ASCII tokens inside unrelated English words
                        Regex("""(?<![a-z0-9_])${Regex.escape(tok)}(?![a-z0-9_])""").containsMatchIn(normPrompt)
                    } else {
                        normPrompt.contains(tok) || rawPrompt.contains(tok)
                    }
                }
            ) {
                return binding
            }
        }
        return null
    }

    private fun findMatchingProjectBinding(
        projectQuery: String,
        workspacePath: String,
        bindings: List<AgentProjectBinding>
    ): AgentProjectBinding? {
        val normQuery = projectQuery.trim().lowercase().replace("-", "_").replace(" ", "_")
        val normBase = workspacePath.trim().substringAfterLast('/').lowercase().replace("-", "_")
        val normPath = workspacePath.trim().lowercase()
        for (binding in bindings) {
            val normKey = binding.projectKey.trim().lowercase().replace("-", "_").replace(" ", "_")
            if (normKey.isEmpty()) continue
            val allTokens = buildList {
                add(normKey)
                binding.aliases.forEach { add(it.trim().lowercase().replace("-", "_").replace(" ", "_")) }
            }.filter { it.isNotEmpty() }

            if (normQuery.isNotEmpty() && allTokens.any { tok -> normQuery == tok || normQuery.contains(tok) }) {
                return binding
            }
            if (normBase.isNotEmpty() && allTokens.any { tok -> normBase == tok }) {
                return binding
            }
            if (binding.projectKey.startsWith("/") && normPath == binding.projectKey.trim().lowercase()) {
                return binding
            }
        }
        return null
    }

    private fun applyQuotaCheck(
        candidateBackend: String,
        fallbackBackend: String?,
        strictPin: Boolean,
        reason: String,
        workspacePath: String,
        taskCategory: AgentTaskCategory,
        policy: AgentRoutingPolicy,
        quotas: RemoteAgentQuotasUi?
    ): RoutingResolutionResult {
        if (quotas == null || policy.quotaFallbackMode == QuotaFallbackMode.OFF) {
            return RoutingResolutionResult(
                backend = candidateBackend,
                workspacePath = workspacePath,
                taskCategory = taskCategory,
                strictPin = strictPin,
                reason = reason
            )
        }
        val status = lookupQuota(quotas, candidateBackend) ?: return RoutingResolutionResult(
            backend = candidateBackend,
            workspacePath = workspacePath,
            taskCategory = taskCategory,
            strictPin = strictPin,
            reason = reason
        )
        val lowestRemaining = status.windows.minOfOrNull { it.remainingPercent }
        val isLow = !status.available || (lowestRemaining != null && lowestRemaining < policy.lowQuotaThresholdPercent)
        if (!isLow) {
            return RoutingResolutionResult(
                backend = candidateBackend,
                workspacePath = workspacePath,
                taskCategory = taskCategory,
                strictPin = strictPin,
                reason = reason
            )
        }

        val lowDesc = if (!status.available) {
            "${AgentRoutingPolicy.backendDisplayLabel(candidateBackend)} 当前不可用"
        } else {
            "${AgentRoutingPolicy.backendDisplayLabel(candidateBackend)} 剩余配额仅 ${lowestRemaining}%"
        }

        val usableFallback = fallbackBackend
            ?.takeIf { it != candidateBackend && it in policy.enabledBackends }
            ?.takeIf { fb -> lookupQuota(quotas, fb)?.available != false }

        if (!strictPin && policy.quotaFallbackMode == QuotaFallbackMode.AUTO && usableFallback != null) {
            return RoutingResolutionResult(
                backend = usableFallback,
                workspacePath = workspacePath,
                taskCategory = taskCategory,
                strictPin = false,
                reason = "$lowDesc，已自动切至 ${AgentRoutingPolicy.backendDisplayLabel(usableFallback)}",
                fallbackApplied = true,
                lowQuotaWarning = lowDesc
            )
        }

        return RoutingResolutionResult(
            backend = candidateBackend,
            workspacePath = workspacePath,
            taskCategory = taskCategory,
            strictPin = strictPin,
            reason = reason,
            fallbackApplied = false,
            lowQuotaWarning = if (strictPin) "$lowDesc（已严格锁定，未自动改派）" else "$lowDesc，可在卡片一键改派备用引擎"
        )
    }

    private fun lookupQuota(quotas: RemoteAgentQuotasUi, backend: String): RemoteAgentBackendQuotaUi? = when (backend) {
        "agy" -> quotas.agy
        "codex" -> quotas.codex
        "workbuddy" -> quotas.workbuddy
        "opencode" -> quotas.opencode
        else -> null
    }
}
