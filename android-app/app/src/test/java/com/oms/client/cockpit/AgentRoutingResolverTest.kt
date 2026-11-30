package com.oms.client.cockpit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentRoutingResolverTest {

    private val projects = listOf(
        RemoteAgentProjectUi("/Users/dqrcsc/x_project/one_more_step", "青简协同底座", "主力", 10, 0, 2L),
        RemoteAgentProjectUi("/Users/dqrcsc/x_project/cad", "3D 参数化硬件", "硬件", 3, 0, 1L)
    )

    private val sessions = listOf(
        RemoteAgentSessionUi(
            sessionId = "sess_codex_1",
            backend = "codex",
            origin = "desktop",
            title = "CAD 外壳导出修复",
            workspacePath = "/Users/dqrcsc/x_project/cad",
            projectDisplayName = "cad",
            status = "idle",
            lastSummary = "ok",
            updatedAtMs = 100L,
            canContinue = true
        )
    )

    @Test
    fun pinsOneMoreStepAndOmsAliasesStrictlyToAntigravity() {
        val policy = AgentRoutingPolicy.defaultPolicy()
        val res = AgentRoutingResolver.resolve(
            input = RoutingResolutionInput(
                taskCategory = "coding_parallel_review",
                projectQuery = "青简",
                prompt = "修一下刚才的报错"
            ),
            policy = policy,
            projects = projects,
            sessions = sessions
        )
        assertEquals("agy", res.backend)
        assertEquals("/Users/dqrcsc/x_project/one_more_step", res.workspacePath)
        assertTrue(res.strictPin)
        assertTrue(res.reason.contains("one_more_step"))
    }

    @Test
    fun preservesExistingSessionBackendOnContinuation() {
        val policy = AgentRoutingPolicy.defaultPolicy()
        val res = AgentRoutingResolver.resolve(
            input = RoutingResolutionInput(
                sessionId = "sess_codex_1",
                prompt = "继续补单测"
            ),
            policy = policy,
            projects = projects,
            sessions = sessions
        )
        assertEquals("codex", res.backend)
        assertEquals("/Users/dqrcsc/x_project/cad", res.workspacePath)
    }

    @Test
    fun explicitUserBackendOverridesProjectBindingAndCategory() {
        val policy = AgentRoutingPolicy.defaultPolicy()
        val res = AgentRoutingResolver.resolve(
            input = RoutingResolutionInput(
                explicitBackend = "codex",
                projectQuery = "one_more_step",
                prompt = "让 Codex 来 review 一下 diff"
            ),
            policy = policy,
            projects = projects,
            sessions = sessions
        )
        assertEquals("codex", res.backend)
        assertTrue(res.reason.contains("指定"))
    }

    @Test
    fun routesCategoriesToWorkBuddyCodexAndAntigravity() {
        val policy = AgentRoutingPolicy.defaultPolicy()
        val office = AgentRoutingResolver.resolve(
            input = RoutingResolutionInput(taskCategory = "office_collab", projectQuery = "cad", prompt = "汇总钉钉待办"),
            policy = policy,
            projects = projects,
            sessions = sessions
        )
        assertEquals("workbuddy", office.backend)

        val review = AgentRoutingResolver.resolve(
            input = RoutingResolutionInput(taskCategory = "coding_parallel_review", projectQuery = "cad", prompt = "code review"),
            policy = policy,
            projects = projects,
            sessions = sessions
        )
        assertEquals("codex", review.backend)

        val core = AgentRoutingResolver.resolve(
            input = RoutingResolutionInput(taskCategory = "coding_core", projectQuery = "cad", prompt = "新增参数化模块"),
            policy = policy,
            projects = projects,
            sessions = sessions
        )
        assertEquals("agy", core.backend)
    }

    @Test
    fun quotaFallbackSwitchesNonStrictAutoButProtectsStrictOmsPin() {
        val autoPolicy = AgentRoutingPolicy.defaultPolicy().copy(quotaFallbackMode = QuotaFallbackMode.AUTO)
        val lowAgyQuotas = RemoteAgentQuotasUi(
            codex = RemoteAgentBackendQuotaUi("codex", true, "Plus", "gpt-5", listOf(RemoteAgentQuotaWindowUi("w", "5h", 20, 80, 300, null)), "", "", 1L),
            agy = RemoteAgentBackendQuotaUi("agy", true, "Pro", "gemini", listOf(RemoteAgentQuotaWindowUi("w", "5h", 96, 4, 300, null)), "", "", 1L),
            fetchedAtMs = 1L
        )

        val nonStrict = AgentRoutingResolver.resolve(
            input = RoutingResolutionInput(taskCategory = "coding_core", projectQuery = "cad", prompt = "重构脚本"),
            policy = autoPolicy,
            projects = projects,
            sessions = sessions,
            quotas = lowAgyQuotas
        )
        assertEquals("codex", nonStrict.backend)
        assertTrue(nonStrict.fallbackApplied)

        val strictOms = AgentRoutingResolver.resolve(
            input = RoutingResolutionInput(taskCategory = "oms_self_heal", projectQuery = "one_more_step", prompt = "诊断修复青简异常"),
            policy = autoPolicy,
            projects = projects,
            sessions = sessions,
            quotas = lowAgyQuotas
        )
        assertEquals("agy", strictOms.backend)
        assertFalse(strictOms.fallbackApplied)
        assertTrue(strictOms.lowQuotaWarning.contains("锁定"))
    }

    @Test
    fun jsonRoundTripPreservesRoutingPolicy() {
        val original = AgentRoutingPolicy.defaultPolicy(nowMs = 123456L).copy(
            quotaFallbackMode = QuotaFallbackMode.AUTO,
            lowQuotaThresholdPercent = 15,
            projectBindings = AgentRoutingPolicy.defaultProjectBindings() + AgentProjectBinding(
                projectKey = "cad",
                aliases = listOf("3d"),
                backend = "codex",
                strictPin = false
            )
        )
        val parsed = AgentRoutingPolicyJson.fromJsonString(original.toJsonString())
        assertEquals(original.defaultBackend, parsed.defaultBackend)
        assertEquals(original.quotaFallbackMode, parsed.quotaFallbackMode)
        assertEquals(15, parsed.lowQuotaThresholdPercent)
        assertEquals(2, parsed.projectBindings.size)
        assertEquals("codex", parsed.projectBindings.first { it.projectKey == "cad" }.backend)
    }

    @Test
    fun neverMisroutesExplicitOneMoreStepQueryWhenCatalogMissingOrColdStart() {
        val policy = AgentRoutingPolicy.defaultPolicy()
        val onlyUnrelatedProjects = listOf(
            RemoteAgentProjectUi("/Users/dqrcsc/x_project/cad", "3D 参数化硬件", "硬件", 3, 0, 1L)
        )
        val coldRes = AgentRoutingResolver.resolve(
            input = RoutingResolutionInput(
                projectQuery = "青简",
                prompt = "检查一下视频工坊报错"
            ),
            policy = policy,
            projects = onlyUnrelatedProjects,
            sessions = emptyList()
        )
        assertEquals("agy", coldRes.backend)
        assertEquals("one_more_step", coldRes.workspacePath)
        assertTrue(coldRes.strictPin)

        val promptOnlyRes = AgentRoutingResolver.resolve(
            input = RoutingResolutionInput(
                projectQuery = "",
                prompt = "帮我给 one_more_step 增加一个新模块"
            ),
            policy = policy,
            projects = projects,
            sessions = sessions
        )
        assertEquals("agy", promptOnlyRes.backend)
        assertEquals("/Users/dqrcsc/x_project/one_more_step", promptOnlyRes.workspacePath)
    }
}
