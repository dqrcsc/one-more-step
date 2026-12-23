package com.oms.client.cockpit

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Base64
import com.oms.client.capability.NotificationExecutor
import com.oms.client.capability.SpeechAudioPolicy
import com.oms.client.creative.CreativeStudioRunner
import com.oms.client.data.CalendarJournalEntryModel
import com.oms.client.data.CalendarJournalRepository
import com.oms.client.data.PersonalVaultRepository
import com.oms.client.data.SecretVaultItemModel
import com.oms.client.data.StreamRepository
import com.oms.client.edge.EdgeSecureStore
import com.oms.client.transport.OmsFrameProtocol
import com.oms.client.transport.OmsTransportClient
import com.oms.core.ai.AssistantAgentLoop
import com.oms.core.ai.AssistantLoopEvent
import com.oms.core.ai.AssistantToolExecutionResult
import com.oms.core.ai.AssistantToolInvocation
import com.oms.core.ai.BotanicalGlassAnalyzer
import com.oms.core.ai.CockpitAiServices
import com.oms.core.ai.CreativeMediaEngine
import com.oms.core.ai.CreativeStudioPlanner
import com.oms.core.ai.DualLlmEngine
import com.oms.core.ai.FieldGuideSpecimenCard
import com.oms.core.ai.GroundingSource
import com.oms.core.ai.LlmImageAttachment
import com.oms.core.ai.LlmStreamEvent
import com.oms.core.ai.LlmTurnMessage
import com.oms.core.ai.MiniJson
import com.oms.core.ai.ModelCatalogItem
import com.oms.core.ai.ModelCatalogRefreshResult
import com.oms.core.ai.ModelCatalogRegistry
import com.oms.core.ai.ModelRoleCategory
import com.oms.core.ai.ModelRoleRoute
import com.oms.core.ai.ProviderHealthStatus
import com.oms.core.ai.ProviderQuotaSnapshot
import com.oms.core.ai.ProposedAlarmAction
import com.oms.core.ai.ProposedCalendarAction
import com.oms.core.ai.ProposedPhoneToolAction
import com.oms.core.ai.RouteIntent
import com.oms.core.ai.SongProjectSpec
import com.oms.core.ai.VideoProjectSpec
import com.oms.core.proxy.AiConnectivityReport
import com.oms.core.proxy.OmsProxyManager
import com.oms.core.proxy.ProxyNodeStatusView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

data class StreamingTurnState(
    val isStreaming: Boolean = false,
    val threadId: String = "",
    val messageId: String = "",
    val reasoningText: String = "",
    val markdownText: String = "",
    val sources: List<GroundingSource> = emptyList(),
    val toolBadges: List<String> = emptyList(),
    val modelLabel: String = "",
    val startedAtMs: Long = 0L,
    val statusHint: String = ""
)

data class RemoteAgentSessionUi(
    val sessionId: String,
    val backend: String, // "codex" | "agy"
    val origin: String,  // "desktop" | "mobile"
    val title: String,
    val workspacePath: String,
    val projectDisplayName: String = "",
    val status: String,  // "running" | "idle" | "completed" | "failed"
    val lastSummary: String,
    val updatedAtMs: Long,
    val canContinue: Boolean
)

data class RemoteAgentQuotaWindowUi(
    val key: String,
    val label: String,
    val usedPercent: Int,
    val remainingPercent: Int,
    val windowMinutes: Int?,
    val resetsAtMs: Long?
)

data class RemoteAgentBackendQuotaUi(
    val backend: String,
    val available: Boolean,
    val planLabel: String,
    val activeModel: String,
    val windows: List<RemoteAgentQuotaWindowUi>,
    val creditsSummary: String,
    val statusNote: String,
    val capturedAtMs: Long
)

data class RemoteAgentQuotasUi(
    val codex: RemoteAgentBackendQuotaUi,
    val agy: RemoteAgentBackendQuotaUi,
    val workbuddy: RemoteAgentBackendQuotaUi? = null,
    val opencode: RemoteAgentBackendQuotaUi? = null,
    val fetchedAtMs: Long
)

data class RemoteAgentStepUi(
    val stepIndex: Int,
    val kind: String,
    val title: String,
    val detail: String,
    val timestampMs: Long
)

data class RemoteAgentProjectUi(
    val projectPath: String,
    val displayName: String,
    val group: String,
    val sessionCount: Int,
    val runningCount: Int,
    val lastActiveAtMs: Long
)

data class OmniSearchHitUi(
    val source: String,
    val title: String,
    val pathOrRef: String,
    val snippet: String,
    val heading: String = "",
    val category: String = "",
    val articleId: Int? = null,
    val turnId: Int? = null
)

data class VaultDocPreviewUi(
    val relPath: String,
    val title: String,
    val category: String,
    val markdown: String,
    val truncated: Boolean = false
)

data class SecretaryCommitmentUi(
    val id: String,
    val title: String,
    val dueHint: String = "",
    val source: String = "",
    val status: String = "open",
    val createdAtMs: Long = 0L,
    val updatedAtMs: Long = 0L
)

data class SecretaryNudgeUi(
    val id: String,
    val kind: String,
    val title: String,
    val subtitle: String,
    val actionLabel: String,
    val actionType: String,
    val actionPayload: String
)

data class LivingMemoryEntryUi(
    val id: String,
    val text: String,
    val source: String, // "manual" | "auto" | "explicit_tool" | "behavior"
    val category: String, // "profile" | "working" | "vault"
    val dimension: String = "identity",
    val confidence: Double = 0.8,
    val pinned: Boolean = false,
    val supersededFromId: String = "",
    val originDetail: String = "",
    val observations: Int = 1,
    val createdAtMs: Long = 0L,
    val lastSeenAtMs: Long = 0L
)

data class EntityEdgeUi(
    val relation: String,
    val targetName: String = "",
    val evidenceRef: String = "",
    val snippet: String = "",
    val updatedAtMs: Long = 0L
)

data class EntityMemoryUi(
    val entityId: String,
    val type: String = "topic",
    val canonicalName: String,
    val aliases: List<String> = emptyList(),
    val summary: String = "",
    val lastSeenMs: Long = 0L,
    val edgeCount: Int = 0,
    val topEdges: List<EntityEdgeUi> = emptyList()
)

data class AttentionMutedMeetingUi(
    val pattern: String,
    val titleSample: String,
    val mutedAtMs: Long = 0L,
    val reason: String = ""
)

data class AttentionThrottledKindUi(
    val kind: String,
    val throttledAtMs: Long = 0L,
    val consecutiveIgnores: Int = 0,
    val reason: String = ""
)

data class AttentionSnapshotUi(
    val dateKey: String = "",
    val todayNonUrgentUsed: Int = 0,
    val dailyNonUrgentBudget: Int = 8,
    val foldedCount: Int = 0,
    val mutedMeetings: List<AttentionMutedMeetingUi> = emptyList(),
    val throttledKinds: List<AttentionThrottledKindUi> = emptyList()
)

data class MemoryCenterSnapshotUi(
    val profileEntries: List<LivingMemoryEntryUi> = emptyList(),
    val workingEntries: List<LivingMemoryEntryUi> = emptyList(),
    val vaultAnchors: List<LivingMemoryEntryUi> = emptyList(),
    val entities: List<EntityMemoryUi> = emptyList(),
    val attentionSnapshot: AttentionSnapshotUi? = null,
    val forgottenCount: Int = 0,
    val updatedAtMs: Long = 0L
)

data class MacInstalledAppUi(
    val name: String,
    val bundlePath: String,
    val running: Boolean
)

data class MacControlStatusUi(
    val macId: String = "",
    val macName: String = "Mac",
    val screenLocked: Boolean = false,
    val stayAwakeEnabled: Boolean = false,
    val unlockPasswordConfigured: Boolean = false,
    val accessibilityTrusted: Boolean = false,
    val volumePct: Int = 50,
    val muted: Boolean = false,
    val frontmostApp: String = "",
    val installedApps: List<MacInstalledAppUi> = emptyList(),
    val updatedAtMs: Long = 0L
)

data class SecretaryBriefUi(
    val greeting: String,
    val dateLabel: String,
    val headline: String,
    val profileItems: List<String> = emptyList(),
    val profileEntries: List<LivingMemoryEntryUi> = emptyList(),
    val desktopFocusItems: List<String> = emptyList(),
    val openLoops: List<SecretaryCommitmentUi> = emptyList(),
    val nudges: List<SecretaryNudgeUi> = emptyList(),
    val recentChisuCount: Int = 0,
    val activeAgentCount: Int = 0,
    val vaultFocusTitles: List<String> = emptyList(),
    val generatedAtMs: Long = 0L
)

/**
 * Application-scoped coordinator for 咫尺 v3.6:
 *  - Unlock TLS Prewarmer (`<800ms` TTFT)
 *  - Offline-resilient `BackgroundTurnExecutor` (`24ms` frame-aligned streaming + HyperOS haptics)
 *  - 3-Tier Memory Sync + Standalone Memory Center (`memory.center.*`, anti-resurrection tombstones)
 *  - Multi-Mac Heavy-Brain Hub (`Codex`, `Antigravity`, `WorkBuddy`, `OpenCode`) & Mac Remote OS Control
 */
data class AgentWorkspaceFileDiffUi(
    val path: String,
    val status: String,
    val additions: Int,
    val deletions: Int,
    val patchExcerpt: String
)

data class AgentWorkspaceDiffUi(
    val isGitRepo: Boolean,
    val branch: String,
    val totalFiles: Int,
    val totalAdditions: Int,
    val totalDeletions: Int,
    val truncated: Boolean,
    val files: List<AgentWorkspaceFileDiffUi>
)

class CockpitRuntimeCoordinator(
    private val appContext: Context,
    val chatRepo: ChatMemoryRepository,
    private val streamRepo: StreamRepository,
    private val edgeStore: EdgeSecureStore,
    private val proxyManager: OmsProxyManager,
    val llmEngine: DualLlmEngine,
    private val transportClient: OmsTransportClient
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val chatSync = ChatSyncQueue.withOutcome(
        chatRepo,
        { currentMacId() },
        { transportClient.activeTierFlow.value != "DISCONNECTED" }
    ) { method, payload, macId ->
        val resp = transportClient.callHostRpc(
            method,
            payload,
            if (method == "chat.sync.batch") 8000L else 10_000L,
            macId
        )
        ChatSyncQueue.classifyHostRpcResponse(resp)
    }
    private val macScope = MacRequestScope().apply { switchTo(streamRepo.getPairedMac()?.macId.orEmpty()) }
    private var detailJob: Job? = null
    private val detailGeneration = java.util.concurrent.atomic.AtomicLong(0)
    private val catalogGeneration = java.util.concurrent.atomic.AtomicLong(0)
    private fun currentMacId() = streamRepo.getPairedMac()?.macId.orEmpty()
    private fun accepts(ticket: MacRequestScope.Ticket) = macScope.accepts(ticket) && currentMacId() == ticket.macId
    val aiServices = CockpitAiServices({ proxyManager.getOrCreateOkHttpClient() }, llmEngine)
    val assistantAgentLoop = AssistantAgentLoop({ proxyManager.getOrCreateOkHttpClient() }, llmEngine, maxSteps = 6)
    val assistantWatchdog = AssistantWatchdogEngine(SharedPreferencesWatchStore(appContext))
    val proactiveDedupeStore = SharedPreferencesProactiveDedupeStore(appContext)
    val proactiveConfigStore = ProactiveConfigStore(appContext)
    val botanicalAnalyzer = BotanicalGlassAnalyzer(llmEngine)

    private val _pendingOpenThreadIdFlow = MutableStateFlow<String?>(null)
    val pendingOpenThreadIdFlow: StateFlow<String?> = _pendingOpenThreadIdFlow

    private val _liveVoiceInitialContextFlow = MutableStateFlow<String?>(null)
    val liveVoiceInitialContextFlow: StateFlow<String?> = _liveVoiceInitialContextFlow

    private val _proactiveConfigFlow = MutableStateFlow(proactiveConfigStore.load())
    val proactiveConfigFlow: StateFlow<ProactiveChiefConfigUi> = _proactiveConfigFlow

    private val _proactiveDriveInfoFlow = MutableStateFlow("")
    val proactiveDriveInfoFlow: StateFlow<String> = _proactiveDriveInfoFlow

    private val _isSyncingProactiveConfigFlow = MutableStateFlow(false)
    val isSyncingProactiveConfigFlow: StateFlow<Boolean> = _isSyncingProactiveConfigFlow

    private val _personalSchedulesFlow = MutableStateFlow<List<PersonalScheduleUi>>(emptyList())
    val personalSchedulesFlow: StateFlow<List<PersonalScheduleUi>> = _personalSchedulesFlow

    private val _workflowsFlow = MutableStateFlow<List<DurableWorkflowUi>>(emptyList())
    val workflowsFlow: StateFlow<List<DurableWorkflowUi>> = _workflowsFlow

    private val _workflowRoutinesFlow = MutableStateFlow<List<WorkflowRoutineUi>>(emptyList())
    val workflowRoutinesFlow: StateFlow<List<WorkflowRoutineUi>> = _workflowRoutinesFlow

    private val _chiefAuditSummaryFlow = MutableStateFlow<ChiefAuditSummaryUi?>(null)
    val chiefAuditSummaryFlow: StateFlow<ChiefAuditSummaryUi?> = _chiefAuditSummaryFlow

    private val _isRefreshingChiefHubFlow = MutableStateFlow(false)
    val isRefreshingChiefHubFlow: StateFlow<Boolean> = _isRefreshingChiefHubFlow

    private val _streamingFlow = MutableStateFlow(StreamingTurnState())
    val streamingFlow: StateFlow<StreamingTurnState> = _streamingFlow

    private val _agentSessionsFlow = MutableStateFlow<List<RemoteAgentSessionUi>>(emptyList())
    val agentSessionsFlow: StateFlow<List<RemoteAgentSessionUi>> = _agentSessionsFlow

    private val _agentProjectsFlow = MutableStateFlow<List<RemoteAgentProjectUi>>(emptyList())
    val agentProjectsFlow: StateFlow<List<RemoteAgentProjectUi>> = _agentProjectsFlow

    private val _agentQuotasFlow = MutableStateFlow<RemoteAgentQuotasUi?>(null)
    val agentQuotasFlow: StateFlow<RemoteAgentQuotasUi?> = _agentQuotasFlow

    private val _selectedAgentStepsFlow = MutableStateFlow<List<RemoteAgentStepUi>>(emptyList())
    val selectedAgentStepsFlow: StateFlow<List<RemoteAgentStepUi>> = _selectedAgentStepsFlow

    private val agentDetailGeneration = java.util.concurrent.atomic.AtomicLong()
    private val _selectedAgentSessionFlow = MutableStateFlow<RemoteAgentSessionUi?>(null)
    val selectedAgentSessionFlow: StateFlow<RemoteAgentSessionUi?> = _selectedAgentSessionFlow

    private val _isLoadingAgentDetailFlow = MutableStateFlow(false)
    val isLoadingAgentDetailFlow: StateFlow<Boolean> = _isLoadingAgentDetailFlow

    // Chisu (尺素) Mac-Synced Article Library + Dual-Doc (Report / Summary / Original Source) Cache
    private val _chisuArticlesFlow = MutableStateFlow<List<ChisuArticleItemUi>>(emptyList())
    val chisuArticlesFlow: StateFlow<List<ChisuArticleItemUi>> = _chisuArticlesFlow

    private val _isRefreshingChisuFlow = MutableStateFlow(false)
    val isRefreshingChisuFlow: StateFlow<Boolean> = _isRefreshingChisuFlow

    private val _activeChisuDetailFlow = MutableStateFlow<ChisuArticleDetailUi?>(null)
    val activeChisuDetailFlow: StateFlow<ChisuArticleDetailUi?> = _activeChisuDetailFlow

    private val _isLoadingChisuDetailFlow = MutableStateFlow(false)
    val isLoadingChisuDetailFlow: StateFlow<Boolean> = _isLoadingChisuDetailFlow

    private val _chisuDetailErrorFlow = MutableStateFlow<String?>(null)
    val chisuDetailErrorFlow: StateFlow<String?> = _chisuDetailErrorFlow

    // Omni-Search (Full Vault FTS5 + Chisu + Chat) & Vault Document Reader
    private val _omniSearchHitsFlow = MutableStateFlow<List<OmniSearchHitUi>>(emptyList())
    val omniSearchHitsFlow: StateFlow<List<OmniSearchHitUi>> = _omniSearchHitsFlow

    private val _isOmniSearchingFlow = MutableStateFlow(false)
    val isOmniSearchingFlow: StateFlow<Boolean> = _isOmniSearchingFlow

    private val _activeVaultDocFlow = MutableStateFlow<VaultDocPreviewUi?>(null)
    val activeVaultDocFlow: StateFlow<VaultDocPreviewUi?> = _activeVaultDocFlow

    private val _isLoadingVaultDocFlow = MutableStateFlow(false)
    val isLoadingVaultDocFlow: StateFlow<Boolean> = _isLoadingVaultDocFlow

    // Chief-of-Staff Executive Core (Today Brief + Living Memory + Open Loops)
    private val _secretaryBriefFlow = MutableStateFlow<SecretaryBriefUi?>(null)
    val secretaryBriefFlow: StateFlow<SecretaryBriefUi?> = _secretaryBriefFlow

    private val _isRefreshingBriefFlow = MutableStateFlow(false)
    val isRefreshingBriefFlow: StateFlow<Boolean> = _isRefreshingBriefFlow

    // Standalone Memory Center & Remote Mac OS Control Flows
    private val _memoryCenterFlow = MutableStateFlow(MemoryCenterSnapshotUi())
    val memoryCenterFlow: StateFlow<MemoryCenterSnapshotUi> = _memoryCenterFlow

    private val _isRefreshingMemoryCenterFlow = MutableStateFlow(false)
    val isRefreshingMemoryCenterFlow: StateFlow<Boolean> = _isRefreshingMemoryCenterFlow

    // Mail Secretary (163/126/QQ Smart Triage, Briefings & Drafts)
    private val _mailOverviewFlow = MutableStateFlow(MailOverviewSnapshotUi())
    val mailOverviewFlow: StateFlow<MailOverviewSnapshotUi> = _mailOverviewFlow

    private val _selectedMailDetailFlow = MutableStateFlow<MailDetailUi?>(null)
    val selectedMailDetailFlow: StateFlow<MailDetailUi?> = _selectedMailDetailFlow

    private val _isLoadingMailFlow = MutableStateFlow(false)
    val isLoadingMailFlow: StateFlow<Boolean> = _isLoadingMailFlow

    private val _isSyncingMailFlow = MutableStateFlow(false)
    val isSyncingMailFlow: StateFlow<Boolean> = _isSyncingMailFlow

    private val _macControlStatusFlow = MutableStateFlow<MacControlStatusUi?>(null)
    val macControlStatusFlow: StateFlow<MacControlStatusUi?> = _macControlStatusFlow

    // Configurable Multi-Agent Routing Policy & OMS Self-Heal Crash Recovery
    private val _routingPolicyFlow = MutableStateFlow(AgentRoutingPolicy.defaultPolicy())
    val routingPolicyFlow: StateFlow<AgentRoutingPolicy> = _routingPolicyFlow

    private val _pendingCrashDiagnosticFlow = MutableStateFlow<OmsDiagnosticSnapshot?>(null)
    val pendingCrashDiagnosticFlow: StateFlow<OmsDiagnosticSnapshot?> = _pendingCrashDiagnosticFlow

    // Proxy & Model Studio Reactive Flows
    private val _proxyNodesFlow = MutableStateFlow<List<ProxyNodeStatusView>>(emptyList())
    val proxyNodesFlow: StateFlow<List<ProxyNodeStatusView>> = _proxyNodesFlow

    private val _proxyRoutingModeFlow = MutableStateFlow("rule")
    val proxyRoutingModeFlow: StateFlow<String> = _proxyRoutingModeFlow

    private val _proxySummaryFlow = MutableStateFlow("")
    val proxySummaryFlow: StateFlow<String> = _proxySummaryFlow

    private val _aiConnectivityFlow = MutableStateFlow<AiConnectivityReport?>(null)
    val aiConnectivityFlow: StateFlow<AiConnectivityReport?> = _aiConnectivityFlow

    private val _modelCatalogFlow = MutableStateFlow<List<ModelCatalogItem>>(ModelCatalogRegistry.BUILTIN_PRESETS)
    val modelCatalogFlow: StateFlow<List<ModelCatalogItem>> = _modelCatalogFlow

    private val _modelRefreshedAtFlow = MutableStateFlow(0L)
    val modelRefreshedAtFlow: StateFlow<Long> = _modelRefreshedAtFlow

    private val _roleRoutesFlow = MutableStateFlow(ModelCatalogRegistry.defaultRoleRoutes())
    val roleRoutesFlow: StateFlow<Map<ModelRoleCategory, ModelRoleRoute>> = _roleRoutesFlow

    private val _roleSelectionsFlow = MutableStateFlow(ModelCatalogRegistry.defaultRoleSelections())
    val roleSelectionsFlow: StateFlow<Map<ModelRoleCategory, String>> = _roleSelectionsFlow

    private val _providerQuotaFlow = MutableStateFlow(llmEngine.quotaTracker.snapshot())
    val providerQuotaFlow: StateFlow<ProviderQuotaSnapshot> = _providerQuotaFlow

    val liveVoiceController = LiveAudioDuplexController(
        appContext = appContext,
        // readTimeoutSec = 0 disables socket idle read timeouts on persistent full-duplex WebSockets (relying on 15s WS ping)
        httpClientProvider = { proxyManager.getOrCreateOkHttpClient(connectTimeoutSec = 10, readTimeoutSec = 0) },
        runtimeConfigProvider = { llmEngine.runtimeConfig },
        roleSelectionProvider = { cat -> _roleSelectionsFlow.value[cat] ?: cat.defaultSelection },
        webSearchExecutor = { query -> executeLiveVoiceWebSearch(query) },
        onNodeHandshakeFailed = { host, geoBlocked ->
            proxyManager.penalizeActiveNodeForHost(host, geoBlocked)
            refreshProxyUiState()
        },
        roleRouteProvider = { cat -> _roleRoutesFlow.value[cat] ?: cat.defaultRoute() },
        quotaTracker = llmEngine.quotaTracker,
        chiefToolExecutor = { toolName, argsJson -> executeLiveVoiceChiefTool(toolName, argsJson) }
    )

    val creativeEngine = CreativeMediaEngine(
        // 600s read timeout for unary Lyria 3.5 music & Gemini Omni 1.2 Flash 5s HD video synthesis
        httpClientProvider = { proxyManager.getOrCreateOkHttpClient(connectTimeoutSec = 20, readTimeoutSec = 600, writeTimeoutSec = 60) },
        runtimeConfigProvider = { llmEngine.runtimeConfig },
        roleSelectionProvider = { cat -> _roleSelectionsFlow.value[cat] ?: cat.defaultSelection },
        roleRouteProvider = { cat -> _roleRoutesFlow.value[cat] ?: cat.defaultRoute() },
        quotaTracker = llmEngine.quotaTracker
    )

    val studioPlanner = CreativeStudioPlanner(llmEngine)
    val studioRunner = CreativeStudioRunner(appContext, scope, chatRepo, creativeEngine, transportClient)
    val personalVaultRepo = PersonalVaultRepository(appContext)
    val calendarJournalRepo = CalendarJournalRepository(appContext.filesDir)
    private val chiefOfflineEngine = ChiefOfflineFallbackEngine(appContext.filesDir)

    private val _vaultSyncBusyFlow = MutableStateFlow(false)
    val vaultSyncBusyFlow: StateFlow<Boolean> = _vaultSyncBusyFlow

    private val _calendarSyncBusyFlow = MutableStateFlow(false)
    val calendarSyncBusyFlow: StateFlow<Boolean> = _calendarSyncBusyFlow

    private var activeTurnJob: Job? = null
    private val completedTurnsSinceDistill = AtomicInteger(0)

    private val unlockReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == Intent.ACTION_USER_PRESENT || intent?.action == Intent.ACTION_SCREEN_ON) {
                proxyManager.prewarmAiEndpointsIfDue()
            }
        }
    }

    fun start() {
        runCatching {
            val filter = IntentFilter().apply {
                addAction(Intent.ACTION_USER_PRESENT)
                addAction(Intent.ACTION_SCREEN_ON)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                appContext.registerReceiver(unlockReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                appContext.registerReceiver(unlockReceiver, filter)
            }
        }
        proxyManager.addRouteChangeListener {
            refreshProxyUiState()
        }
        proxyManager.prewarmAiEndpointsIfDue()

        // Hydrate cached model catalog, role routes, quota health, proxy views, and cached Mac workspace catalog immediately
        val (cachedModels, cachedRefreshedAt) = edgeStore.loadCachedModelCatalog()
        _modelCatalogFlow.value = cachedModels
        _modelRefreshedAtFlow.value = cachedRefreshedAt
        reloadModelRoleSelectionsFromStore()
        _providerQuotaFlow.value = llmEngine.quotaTracker.snapshot()
        refreshProxyUiState()

        loadCachedCatalogForMac(currentMacId())
        loadCachedRoutingPolicy()?.let { _routingPolicyFlow.value = it }
        OmsDiagnosticRecorder.consumePendingCrashSnapshot(appContext.filesDir)?.let {
            _pendingCrashDiagnosticFlow.value = it
        }
        loadCachedSecretaryBrief()?.let { _secretaryBriefFlow.value = it }
        loadCachedMemoryCenter()?.let { _memoryCenterFlow.value = it } ?: syncLocalFallbackMemoryCenter()

        scope.launch {
            transportClient.activeTierFlow.collect { tier ->
                if (tier == "DISCONNECTED") {
                    trackpadMomentumScroller.stopImmediate()
                    hidCoalescer.clear()
                } else {
                    if (macScope.ticket().macId != currentMacId()) withContext(Dispatchers.Main.immediate) { loadCachedCatalogForMac(currentMacId()) }
                    flushPendingSyncToMac()
                    flushPendingBrowserCurates()
                    refreshRoutingPolicy()
                    refreshAgentSessions()
                    refreshMemoryCenter()
                    refreshMacControlStatus()
                    refreshChisuArticles()
                    refreshSecretaryBrief()
                    syncPersonalVault()
                    syncCalendarJournal()
                }
            }
        }
    }

    fun syncPersonalVault() {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            if (_vaultSyncBusyFlow.value) return@launch
            _vaultSyncBusyFlow.value = true
            try {
                val payload = JSONObject().apply {
                    put("items", personalVaultRepo.exportAllForSync())
                    put("clientSyncedAtMs", personalVaultRepo.lastSyncedAtFlow.value)
                }
                val res = transportClient.callHostRpc("vault.secrets.sync", payload, 12_000L)
                val items = res?.optJSONArray("items")
                if (items != null) {
                    personalVaultRepo.mergeFromRemote(items, res.optLong("serverTimeMs", System.currentTimeMillis()))
                }
            } catch (_: Throwable) {
                // Offline or transient transport disconnect: local encrypted store remains authoritative
            } finally {
                _vaultSyncBusyFlow.value = false
            }
        }
    }

    fun upsertSecretItem(
        id: String? = null,
        title: String,
        category: String,
        username: String,
        password: String,
        url: String?,
        notes: String?,
        tags: List<String>,
        pinned: Boolean
    ): SecretVaultItemModel {
        val saved = personalVaultRepo.upsert(id, title, category, username, password, url, notes, tags, pinned)
        syncPersonalVault()
        return saved
    }

    fun toggleSecretPin(id: String) {
        if (personalVaultRepo.togglePin(id) != null) {
            syncPersonalVault()
        }
    }

    fun deleteSecretItem(id: String) {
        if (personalVaultRepo.delete(id)) {
            syncPersonalVault()
        }
    }

    fun syncCalendarJournal() {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            if (_calendarSyncBusyFlow.value) return@launch
            _calendarSyncBusyFlow.value = true
            try {
                val payload = JSONObject().apply {
                    put("entries", calendarJournalRepo.exportAllForSync())
                    put("clientSyncedAtMs", calendarJournalRepo.lastSyncedAtFlow.value)
                }
                val res = transportClient.callHostRpc("calendar.journal.sync", payload, 12_000L)
                val entries = res?.optJSONArray("entries")
                if (entries != null) {
                    calendarJournalRepo.mergeFromRemote(entries, res.optLong("serverTimeMs", System.currentTimeMillis()))
                }
            } catch (_: Throwable) {
                // Local atomic file remains usable offline; will merge automatically on reconnect
            } finally {
                _calendarSyncBusyFlow.value = false
            }
        }
    }

    fun upsertCalendarEntry(
        id: String? = null,
        date: String,
        timeHint: String? = null,
        content: String,
        category: String = "life",
        done: Boolean? = null,
        source: String = "manual"
    ): CalendarJournalEntryModel {
        val saved = calendarJournalRepo.upsert(id, date, timeHint, content, category, done, source)
        syncCalendarJournal()
        return saved
    }

    fun toggleCalendarEntryDone(id: String) {
        if (calendarJournalRepo.toggleDone(id) != null) {
            syncCalendarJournal()
        }
    }

    fun deleteCalendarEntry(id: String) {
        if (calendarJournalRepo.delete(id)) {
            syncCalendarJournal()
        }
    }

    fun onAppForeground() {
        proxyManager.prewarmAiEndpointsIfDue(minIntervalMs = 90_000L)
        if (transportClient.activeTierFlow.value != "DISCONNECTED") {
            scope.launch {
                flushPendingSyncToMac()
                refreshAgentSessions()
                refreshChisuArticles()
                refreshSecretaryBrief()
                refreshProactiveConfig()
            }
        }
    }

    fun cancelActiveTurn() {
        activeTurnJob?.cancel()
        activeTurnJob = null
        val cur = _streamingFlow.value
        if (cur.isStreaming && cur.messageId.isNotBlank()) {
            val partial = cur.markdownText.ifBlank { "（已手动停止生成）" }
            chatRepo.upsertMessage(
                ChatMessageModel(
                    messageId = cur.messageId,
                    threadId = cur.threadId,
                    role = "assistant",
                    content = partial,
                    reasoning = cur.reasoningText,
                    modelUsed = cur.modelLabel,
                    sources = cur.sources,
                    status = "DONE",
                    createdAtMs = System.currentTimeMillis()
                ),
                autoTitleFromFirstUserTurn = false
            )
        }
        _streamingFlow.value = StreamingTurnState()
    }

    fun sendChatTurn(
        userText: String,
        imageJpegBytes: ByteArray? = null,
        imageLocalPath: String? = null,
        deepThinking: Boolean = false,
        forceWebSearch: Boolean = false
    ) {
        val trimmed = userText.trim()
        if (trimmed.isEmpty() && imageJpegBytes == null) return
        val threadId = chatRepo.activeThreadIdFlow.value.ifBlank {
            chatRepo.createNewThread(incognito = false).threadId
        }
        val now = System.currentTimeMillis()
        val userMsg = ChatMessageModel(
            messageId = "msg_${OmsFrameProtocol.generateUuidV7().takeLast(12)}",
            threadId = threadId,
            role = "user",
            content = trimmed.ifBlank { "📷 请分析这张图片" },
            imageLocalPath = imageLocalPath,
            status = "DONE",
            createdAtMs = now
        )
        chatRepo.upsertMessage(userMsg, autoTitleFromFirstUserTurn = true)

        val assistantMsgId = "msg_${OmsFrameProtocol.generateUuidV7().takeLast(12)}"
        activeTurnJob?.cancel()
        activeTurnJob = scope.launch {
            executeStreamingTurnWithResilience(
                threadId = threadId,
                assistantMsgId = assistantMsgId,
                latestImageBytes = imageJpegBytes,
                deepThinking = deepThinking,
                forceWebSearch = forceWebSearch
            )
        }
    }

    fun regenerateLastAssistantTurn(deepThinking: Boolean = false, forceWebSearch: Boolean = false) {
        val threadId = chatRepo.activeThreadIdFlow.value.takeIf { it.isNotBlank() } ?: return
        val history = chatRepo.loadMessagesForThread(threadId)
        val lastUser = history.lastOrNull { it.role == "user" } ?: return
        val imgBytes = lastUser.imageLocalPath?.let { p ->
            runCatching { File(p).takeIf { it.exists() }?.readBytes() }.getOrNull()
        }
        val assistantMsgId = "msg_${OmsFrameProtocol.generateUuidV7().takeLast(12)}"
        vibrateTick()
        activeTurnJob?.cancel()
        activeTurnJob = scope.launch {
            executeStreamingTurnWithResilience(
                threadId = threadId,
                assistantMsgId = assistantMsgId,
                latestImageBytes = imgBytes,
                deepThinking = deepThinking,
                forceWebSearch = forceWebSearch
            )
        }
    }

    private suspend fun executeStreamingTurnWithResilience(
        threadId: String,
        assistantMsgId: String,
        latestImageBytes: ByteArray?,
        deepThinking: Boolean,
        forceWebSearch: Boolean
    ) {
        val startedMs = System.currentTimeMillis()
        _streamingFlow.value = StreamingTurnState(
            isStreaming = true,
            threadId = threadId,
            messageId = assistantMsgId,
            startedAtMs = startedMs,
            statusHint = when {
                deepThinking && forceWebSearch -> "正在联网检索并深度推演…"
                forceWebSearch -> "正在实时联网检索…"
                deepThinking -> "正在深度思考…"
                else -> "正在连接…"
            }
        )

        val history = chatRepo.loadMessagesForThread(threadId)
            .filter { it.messageId != assistantMsgId && it.content.isNotBlank() }
            .takeLast(16)

        val turns = history.mapIndexed { idx, m ->
            val isLastUser = idx == history.lastIndex && m.role == "user" && latestImageBytes != null
            val imgs = if (isLastUser && latestImageBytes != null) {
                listOf(LlmImageAttachment("image/jpeg", Base64.encodeToString(latestImageBytes, Base64.NO_WRAP)))
            } else emptyList()
            LlmTurnMessage(
                role = if (m.role == "assistant") "assistant" else "user",
                content = m.content,
                images = imgs
            )
        }

        val intent = when {
            deepThinking -> RouteIntent.DEEP_THINKING
            forceWebSearch -> RouteIntent.WEB_SEARCH_GROUNDED
            else -> RouteIntent.AUTO
        }
        val nowFmt = SimpleDateFormat("yyyy-MM-dd HH:mm EEEE", Locale.CHINA).format(Date())
        val baseDevPrompt = CockpitAiServices.buildCockpitDeveloperPrompt(
            nowEpochMs = System.currentTimeMillis(),
            nowFormatted = nowFmt,
            deepThinking = deepThinking,
            webSearchEnabled = forceWebSearch
        )
        val activeThreadForPrompt = chatRepo.getThreadById(threadId)
        val recentUserTexts = history.filter { it.role == "user" }.map { it.content }
        val currentQueryForMem = recentUserTexts.lastOrNull().orEmpty()
        val secretaryContextSuffix = if (activeThreadForPrompt?.incognito == true) ""
        else buildSecretaryMemoryPromptBlock(currentQueryForMem, recentUserTexts.dropLast(1))

        // Detect pending unconfirmed `phone_call` from the immediately preceding assistant turn
        val prevAssistantMsg = history.dropLast(1).lastOrNull { it.role == "assistant" }
        val pendingCallAction = prevAssistantMsg?.phoneToolActions?.firstOrNull {
            it.tool == "phone_call" && it.requiresConfirm
        }
        val latestUserText = history.lastOrNull { it.role == "user" }?.content?.trim().orEmpty()
        val isDirectUserCallConfirm = pendingCallAction != null && (
            Regex("""^(确认|确定|打吧|拨吧|拨号|拨出去|好|好的|可以|行|直接打|直接拨|确认拨出|嗯|是的|是)[!！。.,，~～]*$""")
                .matches(latestUserText) ||
                latestUserText.startsWith("确认打") ||
                latestUserText.startsWith("确认拨")
            )
        val pendingCallPromptHint = if (pendingCallAction != null) {
            val resolved = com.oms.client.capability.PhoneToolExecutor
                .resolveContactCandidates(appContext, pendingCallAction.target)
                .firstOrNull()
            val numDesc = resolved?.let { "${it.displayName} (${it.number})" } ?: pendingCallAction.target
            "\n\n【待确认通话状态】：上一轮你正等待用户确认是否拨打「$numDesc」。如果用户本轮表达同意/确认，请直接输出 `{\"tool\":\"phone_call\",\"target\":\"${pendingCallAction.target}\",\"speaker\":${pendingCallAction.extra == "speaker"},\"confirmed\":true}` 立即直接呼出！"
        } else ""

        val devPrompt = buildString {
            append(baseDevPrompt)
            append("\n\n【v4.5 首席随行助理（Chief-of-Staff 主 Agent）端/Mac 分流与多步工具准则】：")
            append("\n- 你已挂载原生多步工具（最多 6 步串联），涵盖：**随身总管实况工具（邮箱 `chief_check_mail`/`chief_mail_action`、钉钉日程待办 `chief_check_schedule`、自动联动备会 `chief_prepare_meeting`、HuggingFace 每日热门模型雷达 `chief_hf_radar`、Google Drive 论文与调研雷达/检索 `chief_drive_radar`/`chief_drive_search`、一键综合简报 `chief_daily_brief`）**、日程/待办/知识库只读检索、手机应用与导航、**可配置 Mac 多智能体调度（`mac_agent_dispatch`、`routing_policy_manage`、`mac_agent_inspect_diff`）**、以及 **AI 多镜头影视工坊与音乐制作工坊（`studio_plan_video`、`studio_plan_song`）**。")
            append("\n- 【首席秘书优先直连工具】：")
            append("\n  · 问邮箱有没有需要关注的/重要邮件 → 立即调用 `chief_check_mail`；要求回复邮件先调用 `chief_mail_action(action=\"draft_reply\")` 给用户确认草稿，**绝不在用户明确确认前调用 `send_draft(confirmed=true)`**。")
            append("\n  · 问钉钉会议日程或钉钉待办 → 立即调用 `chief_check_schedule`。")
            append("\n  · 问会议需要提前准备什么或「帮我准备好」 → 立即调用 `chief_prepare_meeting`（如需深度调研或长文稿可置 `deepPrep=true`）。")
            append("\n  · 问 HuggingFace 今天有哪些流行/最新/值得关注的模型 → 立即调用 `chief_hf_radar`。")
            append("\n  · 问 Google Drive 里的论文雷达/调研今日推荐、或要求「换一篇」 → 立即调用 `chief_drive_radar`（换一篇传 `next=true`）；搜索 Drive 里的论文/笔记 → 立即调用 `chief_drive_search`。")
            append("\n  · 问今天整体安排/早晚报 → 立即调用 `chief_daily_brief`。")
            append("\n  · 用户要求「每周五下午4点帮我总结…」「两小时后提醒我…」「帮我盯着某网页/某发件人邮件有更新通知我」「查看/暂停/删除我的定时任务」 → 立即调用 `chief_schedule_manage` 在 Mac 后台创建或管理个人定时与盯办任务。")
            append("\n  · 用户要求「帮我做一次全局巡检 / 看看有没有漏掉的重要事」 → 立即调用 `chief_heartbeat_run`。")
            append("\n  · 用户要清理/完成/顺延/转派未闭环承诺或日历手账 → 调用 `chief_commitment_action` 或 `chief_journal_done`。")
            append("\n  · 【v5.3 按需能力发现与持久化工作流】：若当前常驻工具未覆盖用户所需长尾能力（如微信读书、百度/高德地图、YouTube 字幕、翻译、3D 打印、HuggingFace、外部 MCP 等），先调 `mac_skill_search` 找到对应 `toolId`，再调 `mac_skill_invoke` 执行；若任务包含多阶段步骤且中途需要等你拍板确认，调 `chief_workflow_manage` 创建持久化异步工作流。")
            append("\n- 【端侧直解 vs Mac 派单边界（支持隐式意图识别，无需用户显式说“让电脑/让 Antigravity”）】：")
            append("\n  1. 留在手机端直接完成：日常问答/深度思考/联网搜索/文案或思路草稿、手机原生操作（日历/闹钟/待办/打开App/导航/打电话）、只读检索知识库或尺素（`vault_and_chisu_search`）、轻量查看 Mac 项目/Diff 或锁屏唤醒（`mac_list_workspaces` / `mac_agent_inspect_diff` / `mac_device_control`）。")
            append("\n  2. 自动派发给 Mac Agent（调用 `mac_agent_dispatch`）：凡涉及读写本地代码仓库、修 Bug/加功能/跑测试/构建打包、**青简/OMS 自身问题诊断与自我进化**、向个人知识库 Vault **写入/整理笔记**、调用 Mac 本地文件/钉钉 CLI(`dws`)/3D硬件/专属 Skill 或长耗时后台重活——即使用户没提“电脑”或具体 Agent 名字，也要主动识别并派单。")
            append("\n  3. 派单参数规则：务必准确填写 `taskCategory`；**除非用户本轮明确点名指定了某个 Agent，否则不要填 `explicitBackend`**，由本地确定性路由引擎自动匹配对应 Agent。")
            append("\n  4. 当用户想调整分工/绑定（如“以后某项目派给 Codex”“主力改成 Antigravity”）时，调用 `routing_policy_manage` 立即生效。")
            append("\n- 当用户想拍视频、剪短片、做 Vlog/MV 时，调用 `studio_plan_video`；当用户想写歌、编曲、做背景音乐时，调用 `studio_plan_song`。")
            append("\n\n")
            append(_routingPolicyFlow.value.buildCompactPromptSummary(_agentProjectsFlow.value))
            if (activeThreadForPrompt?.incognito != true) {
                val sitHeader = buildLiveSituationalHeader(nowFmt)
                if (sitHeader.isNotBlank()) {
                    append("\n\n")
                    append(sitHeader)
                }
            }
            if (secretaryContextSuffix.isNotBlank()) {
                append("\n\n")
                append(secretaryContextSuffix)
            }
            if (pendingCallPromptHint.isNotBlank()) {
                append(pendingCallPromptHint)
            }
        }

        try {
            val stagedCalendars = ArrayList<ProposedCalendarAction>()
            val stagedAlarms = ArrayList<ProposedAlarmAction>()
            val stagedPhoneTools = ArrayList<ProposedPhoneToolAction>()
            val stagedRichCards = ArrayList<AssistantRichCardModel>()

            val completed = streamAgenticPassWithFallback(
                threadId = threadId,
                assistantMsgId = assistantMsgId,
                startedMs = startedMs,
                intent = intent,
                devPrompt = devPrompt,
                turns = turns,
                forceWebSearch = forceWebSearch,
                stagedCalendars = stagedCalendars,
                stagedAlarms = stagedAlarms,
                stagedPhoneTools = stagedPhoneTools,
                stagedRichCards = stagedRichCards
            )
            val parsedInline = CockpitAiServices.parseAssistantActions(completed.fullText)
            val rawCleanMd = parsedInline.cleanMarkdown.ifBlank { completed.fullText }
            val finalCleanMd = if (activeThreadForPrompt?.incognito == true) {
                rawCleanMd
            } else {
                extractAndApplySecretaryCommitments(rawCleanMd)
            }
            val combinedCalendars = stagedCalendars + parsedInline.calendarActions
            val combinedAlarms = stagedAlarms + parsedInline.alarmActions
            val basePhoneTools = stagedPhoneTools + parsedInline.phoneToolActions
            val mergedPhoneTools = if (isDirectUserCallConfirm && pendingCallAction != null) {
                val existingCalls = basePhoneTools.filter { it.tool == "phone_call" }
                if (existingCalls.isEmpty()) {
                    basePhoneTools + pendingCallAction.copy(
                        title = "正在呼叫：${pendingCallAction.target}",
                        detail = "已收到你的确认 · 正在直接拨出电话",
                        requiresConfirm = false
                    )
                } else {
                    basePhoneTools.map { act ->
                        if (act.tool == "phone_call") {
                            act.copy(
                                title = "正在呼叫：${act.target}",
                                detail = "已收到你的确认 · 正在直接拨出电话",
                                requiresConfirm = false
                            )
                        } else act
                    }
                }
            } else {
                basePhoneTools
            }
            chatRepo.upsertMessage(
                ChatMessageModel(
                    messageId = assistantMsgId,
                    threadId = threadId,
                    role = "assistant",
                    content = finalCleanMd,
                    reasoning = completed.fullReasoning,
                    modelUsed = completed.modelUsed,
                    sources = completed.sources,
                    calendarActions = combinedCalendars,
                    alarmActions = combinedAlarms,
                    phoneToolActions = mergedPhoneTools,
                    richCards = stagedRichCards,
                    toolBadges = completed.executedBadges,
                    status = "DONE",
                    createdAtMs = System.currentTimeMillis()
                ),
                autoTitleFromFirstUserTurn = false
            )
            // Kick off immediate full auto-production if user explicitly asked for `autoStart = true`
            stagedRichCards.forEach { rc ->
                if (rc.status == "autostart") {
                    when (rc.kind) {
                        "studio_video" -> VideoProjectSpec.fromJson(rc.extra)?.let { spec ->
                            studioRunner.startFullVideoProduction(threadId, assistantMsgId, rc.cardId, spec)
                        }
                        "studio_song" -> SongProjectSpec.fromJson(rc.extra)?.let { spec ->
                            studioRunner.startSongStudioRecording(threadId, assistantMsgId, rc.cardId, spec)
                        }
                    }
                }
            }
            vibrateConfirm()
            _streamingFlow.value = StreamingTurnState()

            // Background L0 mirror & dual-speed living-memory evolution (high-signal single turn OR every 3 turns)
            flushPendingSyncToMac()
            val thread = chatRepo.getThreadById(threadId)
            val highSignalHit = MemorySignalDetector.shouldTriggerSingleTurnDistill(latestUserText, finalCleanMd)
            if (thread?.incognito == false && (highSignalHit || completedTurnsSinceDistill.incrementAndGet() >= 3)) {
                completedTurnsSinceDistill.set(0)
                distillWorkingMemoryQuietly(threadId)
            }
        } catch (err: Throwable) {
            if (err is kotlinx.coroutines.CancellationException) return
            val appVer = runCatching {
                appContext.packageManager.getPackageInfo(appContext.packageName, 0).versionName ?: "4.0.0"
            }.getOrDefault("4.0.0")
            val diagSnap = OmsDiagnosticRecorder.captureError(
                source = "chat_error",
                throwable = err,
                fallbackMessage = "对话流执行异常",
                appVersion = appVer,
                transportTier = transportClient.activeTierFlow.value
            )
            val diagCard = AssistantRichCardModel(
                cardId = "diag_${OmsFrameProtocol.generateUuidV7().takeLast(8)}",
                kind = "oms_diagnostic",
                title = "检测到异常：${diagSnap.errorType}",
                subtitle = diagSnap.errorMessage.take(120),
                backend = "agy",
                workspacePath = AssistantToolCatalog.matchWorkspacePath(
                    "one_more_step",
                    _agentProjectsFlow.value,
                    _agentSessionsFlow.value
                ),
                status = "ready",
                extra = diagSnap.toJsonString()
            )
            val fallbackMsg = "⚠️ 请求未完成：${err.message ?: "网络异常，请检查内置节点或密钥配置"}"
            chatRepo.upsertMessage(
                ChatMessageModel(
                    messageId = assistantMsgId,
                    threadId = threadId,
                    role = "assistant",
                    content = _streamingFlow.value.markdownText.takeIf { it.length > 20 }
                        ?.let { "$it\n\n---\n*$fallbackMsg*" } ?: fallbackMsg,
                    reasoning = _streamingFlow.value.reasoningText,
                    richCards = listOf(diagCard),
                    status = "ERROR",
                    createdAtMs = System.currentTimeMillis()
                ),
                autoTitleFromFirstUserTurn = false
            )
            _streamingFlow.value = StreamingTurnState()
        }
    }

    private fun buildLiveSituationalHeader(nowFormatted: String): String {
        val paired = streamRepo.getPairedMac()
        val wanCfg = edgeStore.loadWanRelayConfig()
        val hasWan = wanCfg != null && wanCfg.enabled && wanCfg.wssUrl.isNotBlank() && wanCfg.authToken.isNotBlank()
        val headset = if (NotificationExecutor.isExternalHeadsetConnected(appContext)) "耳机已连接（支持私密语音播报）" else ""
        val calLines = runCatching {
            com.oms.client.capability.PhoneToolExecutor.readUpcomingCalendarSummary(appContext)
                .lineSequence()
                .map { it.trim() }
                .filter { it.startsWith("- ") || it.startsWith("• ") }
                .map { it.removePrefix("- ").removePrefix("• ") }
                .take(3)
                .toList()
        }.getOrDefault(emptyList())
        val todos = _secretaryBriefFlow.value?.openLoops
            ?.filter { it.status == "open" }
            ?.take(3)
            ?.map { if (it.dueHint.isNotBlank()) "${it.title} (${it.dueHint})" else it.title }
            .orEmpty()
        val runningAgents = _agentSessionsFlow.value
            .filter { it.status.lowercase() in setOf("running", "waiting_approval") }
            .take(3)
            .map { "[${it.backend} · ${it.status}] ${it.title} (${it.projectDisplayName.ifBlank { it.workspacePath.substringAfterLast('/') }})" }

        return SituationalCapsuleBuilder.buildHeader(
            SituationalSnapshotInput(
                nowFormatted = nowFormatted,
                activeTier = transportClient.activeTierFlow.value,
                wanRelayConfigured = hasWan,
                pairedMacName = paired?.macName?.ifBlank { "Mac" } ?: "Mac",
                headsetLabel = headset,
                upcomingCalendarLines = calLines,
                openTodos = todos,
                activeRemoteAgents = runningAgents
            )
        )
    }

    private suspend fun streamAgenticPassWithFallback(
        threadId: String,
        assistantMsgId: String,
        startedMs: Long,
        intent: RouteIntent,
        devPrompt: String,
        turns: List<LlmTurnMessage>,
        forceWebSearch: Boolean,
        stagedCalendars: MutableList<ProposedCalendarAction>,
        stagedAlarms: MutableList<ProposedAlarmAction>,
        stagedPhoneTools: MutableList<ProposedPhoneToolAction>,
        stagedRichCards: MutableList<AssistantRichCardModel>
    ): AssistantLoopEvent.Completed {
        val textBuf = StringBuilder()
        val reasonBuf = StringBuilder()
        val liveBadges = ArrayList<String>()
        var latestSources: List<GroundingSource> = emptyList()
        var firstTokenVibrated = false
        var lastUiFlushMs = 0L
        var completedEvent: AssistantLoopEvent.Completed? = null

        try {
            val turnTools = AssistantToolCatalog.selectToolsForTurn(
                turns.lastOrNull { it.role == "user" }?.content.orEmpty()
            )
            assistantAgentLoop.runTurn(
                intent = intent,
                developerPrompt = devPrompt,
                turns = turns,
                tools = turnTools,
                forceWebSearch = forceWebSearch
            ) { inv ->
                executeAssistantToolInvocation(
                    threadId = threadId,
                    inv = inv,
                    stagedCalendars = stagedCalendars,
                    stagedAlarms = stagedAlarms,
                    stagedPhoneTools = stagedPhoneTools,
                    stagedRichCards = stagedRichCards
                )
            }.collect { evt ->
                val now = System.currentTimeMillis()
                when (evt) {
                    is AssistantLoopEvent.ToolStepStarted -> {
                        _streamingFlow.value = _streamingFlow.value.copy(
                            threadId = threadId,
                            messageId = assistantMsgId,
                            toolBadges = liveBadges.toList(),
                            startedAtMs = startedMs,
                            statusHint = evt.hint
                        )
                    }
                    is AssistantLoopEvent.ToolStepCompleted -> {
                        liveBadges.add(evt.badge)
                        vibrateTick()
                        _streamingFlow.value = _streamingFlow.value.copy(
                            threadId = threadId,
                            messageId = assistantMsgId,
                            toolBadges = liveBadges.toList(),
                            startedAtMs = startedMs,
                            statusHint = "✓ ${evt.badge}"
                        )
                    }
                    is AssistantLoopEvent.StreamRetryReset -> {
                        textBuf.clear()
                        if (evt.clearReasoning) reasonBuf.clear()
                        firstTokenVibrated = false
                        lastUiFlushMs = 0L
                        _streamingFlow.value = _streamingFlow.value.copy(
                            threadId = threadId,
                            messageId = assistantMsgId,
                            toolBadges = liveBadges.toList(),
                            startedAtMs = startedMs,
                            statusHint = evt.hint
                        )
                    }
                    is AssistantLoopEvent.ReasoningDelta -> {
                        reasonBuf.append(evt.text)
                        if (now - lastUiFlushMs >= 24L) {
                            lastUiFlushMs = now
                            _streamingFlow.value = _streamingFlow.value.copy(
                                reasoningText = reasonBuf.toString(),
                                toolBadges = liveBadges.toList(),
                                statusHint = "💭 正在推演…"
                            )
                        }
                    }
                    is AssistantLoopEvent.TextDelta -> {
                        if (!firstTokenVibrated) {
                            firstTokenVibrated = true
                            vibrateTick()
                        }
                        textBuf.append(evt.text)
                        if (now - lastUiFlushMs >= 24L) {
                            lastUiFlushMs = now
                            _streamingFlow.value = _streamingFlow.value.copy(
                                threadId = threadId,
                                messageId = assistantMsgId,
                                reasoningText = reasonBuf.toString(),
                                markdownText = textBuf.toString(),
                                sources = latestSources,
                                toolBadges = liveBadges.toList(),
                                startedAtMs = startedMs,
                                statusHint = ""
                            )
                        }
                    }
                    is AssistantLoopEvent.Grounding -> {
                        latestSources = evt.sources
                        _streamingFlow.value = _streamingFlow.value.copy(sources = latestSources)
                    }
                    is AssistantLoopEvent.Completed -> {
                        completedEvent = evt
                        _streamingFlow.value = _streamingFlow.value.copy(
                            reasoningText = evt.fullReasoning,
                            markdownText = evt.fullText,
                            modelLabel = evt.modelUsed,
                            sources = evt.sources,
                            toolBadges = evt.executedBadges,
                            statusHint = ""
                        )
                    }
                }
            }
            completedEvent?.let { return it }
        } catch (ce: CancellationException) {
            throw ce
        } catch (loopErr: Throwable) {
            if (textBuf.length >= 32) throw loopErr
            // Fallback to single-pass streaming if custom proxy endpoint rejected native tools schema or stream failed early
            val fallback = streamSinglePassWithRetry(
                threadId = threadId,
                assistantMsgId = assistantMsgId,
                startedMs = startedMs,
                intent = intent,
                devPrompt = devPrompt,
                turns = turns,
                forceWebSearch = forceWebSearch
            )
            return AssistantLoopEvent.Completed(
                fullText = fallback.fullText,
                fullReasoning = fallback.fullReasoning,
                modelUsed = fallback.modelUsed,
                sources = fallback.sources,
                executedBadges = liveBadges.toList()
            )
        }

        return AssistantLoopEvent.Completed(
            fullText = textBuf.toString(),
            fullReasoning = reasonBuf.toString(),
            modelUsed = "",
            sources = latestSources,
            executedBadges = liveBadges.toList()
        )
    }

    private suspend fun executeAssistantToolInvocation(
        threadId: String,
        inv: AssistantToolInvocation,
        stagedCalendars: MutableList<ProposedCalendarAction>,
        stagedAlarms: MutableList<ProposedAlarmAction>,
        stagedPhoneTools: MutableList<ProposedPhoneToolAction>,
        stagedRichCards: MutableList<AssistantRichCardModel>
    ): AssistantToolExecutionResult {
        val args = inv.arguments
        fun str(key: String, default: String = "") = args[key]?.toString()?.trim().orEmpty().ifBlank { default }
        fun intVal(key: String, default: Int) = (args[key] as? Number)?.toInt() ?: args[key]?.toString()?.toIntOrNull() ?: default
        fun longVal(key: String, default: Long) = (args[key] as? Number)?.toLong() ?: args[key]?.toString()?.toLongOrNull() ?: default
        fun boolVal(key: String, default: Boolean = false): Boolean {
            val raw = args[key] ?: return default
            return raw == true || raw.toString().equals("true", ignoreCase = true)
        }

        return when (inv.name) {
            "calendar_query" -> {
                val summary = com.oms.client.capability.PhoneToolExecutor.readUpcomingCalendarSummary(appContext)
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(linkedMapOf("ok" to true, "calendar" to summary)),
                    stepBadge = "已核查近期日程"
                )
            }

            "calendar_add" -> {
                val title = str("title", "AI 日程安排")
                val startMs = longVal("startEpochMs", System.currentTimeMillis() + 3600_000L)
                val dur = intVal("durationMinutes", 60).coerceIn(5, 1440)
                stagedCalendars.add(
                    ProposedCalendarAction(
                        title = title,
                        startEpochMs = startMs,
                        durationMinutes = dur,
                        location = str("location"),
                        description = str("description")
                    )
                )
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(linkedMapOf("ok" to true, "scheduled" to title)),
                    stepBadge = "已编排日程：$title"
                )
            }

            "alarm_set" -> {
                val h = intVal("hour", 8).coerceIn(0, 23)
                val m = intVal("minute", 0).coerceIn(0, 59)
                val label = str("label", "咫尺提醒")
                stagedAlarms.add(ProposedAlarmAction(hour = h, minute = m, label = label))
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(linkedMapOf("ok" to true, "time" to "%02d:%02d".format(h, m))),
                    stepBadge = "已设定 %02d:%02d 闹钟".format(h, m)
                )
            }

            "calendar_journal_add" -> {
                val content = str("content")
                val date = CalendarJournalEntryModel.normalizeDateYmd(str("date"))
                val timeHint = str("timeHint").ifBlank { null }
                val category = CalendarJournalEntryModel.normalizeCategory(str("category", "life"))
                if (content.isNotBlank()) {
                    val saved = upsertCalendarEntry(
                        date = date,
                        timeHint = timeHint,
                        content = content,
                        category = category,
                        source = "assistant"
                    )
                    AssistantToolExecutionResult(
                        callId = inv.callId,
                        name = inv.name,
                        outputJson = MiniJson.stringify(
                            linkedMapOf(
                                "ok" to true,
                                "id" to saved.id,
                                "date" to saved.date,
                                "timeHint" to saved.timeHint.orEmpty(),
                                "category" to saved.category,
                                "content" to saved.content
                            )
                        ),
                        stepBadge = "已记入日历 ${saved.date}：${saved.content.take(14)}"
                    )
                } else {
                    AssistantToolExecutionResult(
                        callId = inv.callId,
                        name = inv.name,
                        outputJson = MiniJson.stringify(linkedMapOf("ok" to false, "error" to "记录内容不能为空")),
                        stepBadge = "日历记事内容为空"
                    )
                }
            }

            "calendar_journal_list" -> {
                val dateRaw = str("date")
                val monthRaw = str("month")
                val category = str("category", "all")
                val query = str("query")
                val entries = if (dateRaw.isNotBlank()) {
                    val ymd = CalendarJournalEntryModel.normalizeDateYmd(dateRaw)
                    calendarJournalRepo.entriesForDate(ymd).filter {
                        (category == "all" || it.category == category) &&
                            (query.isBlank() || it.content.contains(query, ignoreCase = true))
                    }
                } else {
                    calendarJournalRepo.searchEntries(
                        query = query,
                        category = category,
                        month = monthRaw.ifBlank { null }
                    ).take(40)
                }
                val rows = entries.map { e ->
                    linkedMapOf(
                        "id" to e.id,
                        "date" to e.date,
                        "timeHint" to e.timeHint.orEmpty(),
                        "category" to e.category,
                        "content" to e.content,
                        "done" to (e.done == true)
                    )
                }
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(linkedMapOf("ok" to true, "count" to rows.size, "entries" to rows)),
                    stepBadge = "查到 ${rows.size} 条日历记录"
                )
            }

            "todo_manage" -> {
                val act = str("action", "list").lowercase()
                when (act) {
                    "add" -> {
                        val title = str("title")
                        val due = str("dueHint")
                        if (title.isNotBlank()) {
                            addCommitment(title, due, source = "assistant_tool")
                            val latestId = _secretaryBriefFlow.value?.openLoops?.firstOrNull { it.title == title }?.id.orEmpty()
                            stagedRichCards.add(
                                AssistantRichCardModel(
                                    cardId = "todo_${OmsFrameProtocol.generateUuidV7().takeLast(8)}",
                                    kind = "todo_commitment",
                                    title = title,
                                    subtitle = due,
                                    sessionId = latestId,
                                    status = "open"
                                )
                            )
                        }
                        AssistantToolExecutionResult(
                            callId = inv.callId,
                            name = inv.name,
                            outputJson = MiniJson.stringify(linkedMapOf("ok" to title.isNotBlank(), "added" to title)),
                            stepBadge = "已记入待办：${title.take(14)}"
                        )
                    }
                    "toggle" -> {
                        val id = str("id")
                        if (id.isNotBlank()) toggleCommitment(id)
                        AssistantToolExecutionResult(
                            callId = inv.callId,
                            name = inv.name,
                            outputJson = MiniJson.stringify(linkedMapOf("ok" to id.isNotBlank(), "id" to id)),
                            stepBadge = "已更新待办状态"
                        )
                    }
                    else -> {
                        val loops = _secretaryBriefFlow.value?.openLoops.orEmpty().map {
                            linkedMapOf("id" to it.id, "title" to it.title, "due" to it.dueHint, "status" to it.status)
                        }
                        AssistantToolExecutionResult(
                            callId = inv.callId,
                            name = inv.name,
                            outputJson = MiniJson.stringify(linkedMapOf("ok" to true, "todos" to loops)),
                            stepBadge = "已读取待办清单 (${loops.size})"
                        )
                    }
                }
            }

            "vault_and_chisu_search" -> {
                val query = str("query")
                val recalled = recallPersonalContext(query)
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(linkedMapOf("ok" to true, "results" to recalled)),
                    stepBadge = "已检索知识库与尺素：${query.take(12)}"
                )
            }

            "memory_manage" -> {
                val action = str("action", "list").lowercase()
                val content = str("content").trim()
                val targetQuery = str("targetQuery").trim()
                val dimUi = MemoryDimensionUi.fromKey(str("dimension"), content.ifBlank { targetQuery })
                val pinFlag = if (inv.arguments.containsKey("pin")) boolVal("pin", false) else null

                val curEntries = currentStructuredProfileEntries()
                when (action) {
                    "list" -> {
                        val listText = curEntries.take(16).map { e ->
                            "[${e.id}|${MemoryDimensionUi.fromKey(e.dimension, e.text).label}] ${e.text}"
                        }
                        AssistantToolExecutionResult(
                            callId = inv.callId,
                            name = inv.name,
                            outputJson = MiniJson.stringify(linkedMapOf("ok" to true, "count" to curEntries.size, "memories" to listText)),
                            stepBadge = "已查看核心画像 (${curEntries.size})"
                        )
                    }
                    "forget" -> {
                        val needle = targetQuery.ifBlank { content }.lowercase()
                        val matched = curEntries.firstOrNull {
                            it.id.equals(needle, ignoreCase = true) ||
                                (needle.isNotBlank() && it.text.lowercase().contains(needle))
                        }
                        val opId = "memop_${OmsFrameProtocol.generateUuidV7().takeLast(10)}"
                        val delta = JSONObject()
                            .put("op", "forget")
                            .put("id", matched?.id.orEmpty())
                            .put("text", matched?.text ?: needle)
                            .put("source", "explicit_tool")
                        if (matched != null) {
                            deleteMemoryCenterEntry(matched)
                        } else {
                            submitOrQueueMemoryDeltas(opId, listOf(delta), emptyList())
                        }
                        AssistantToolExecutionResult(
                            callId = inv.callId,
                            name = inv.name,
                            outputJson = MiniJson.stringify(
                                linkedMapOf("ok" to true, "action" to "forget", "forgotten" to (matched?.text ?: needle))
                            ),
                            stepBadge = "已遗忘并屏蔽该记忆"
                        )
                    }
                    "correct", "remember" -> {
                        val clean = content.take(140)
                        if (clean.isBlank()) {
                            AssistantToolExecutionResult(
                                callId = inv.callId,
                                name = inv.name,
                                outputJson = MiniJson.stringify(linkedMapOf("ok" to false, "error" to "content required")),
                                stepBadge = "记忆内容为空"
                            )
                        } else {
                            val matchedOld = if (action == "correct" && targetQuery.isNotBlank()) {
                                val tq = targetQuery.lowercase()
                                curEntries.firstOrNull {
                                    it.id.equals(tq, ignoreCase = true) || it.text.lowercase().contains(tq)
                                }
                            } else null
                            val opId = "memop_${OmsFrameProtocol.generateUuidV7().takeLast(10)}"
                            val entryId = matchedOld?.id ?: "mem_${clean.hashCode()}_${System.currentTimeMillis()}"
                            val delta = JSONObject()
                                .put("op", if (matchedOld != null) "update" else "add")
                                .put("id", matchedOld?.id.orEmpty())
                                .put("text", clean)
                                .put("dimension", dimUi.key)
                                .put("source", "explicit_tool")
                                .put("originDetail", if (matchedOld != null) "对话显式更新" else "对话显式记住")
                                .apply { if (pinFlag != null) put("pinned", pinFlag) }
                            applyLocalMemoryDeltaOptimistic(
                                id = entryId,
                                op = if (matchedOld != null) "update" else "add",
                                text = clean,
                                dimension = dimUi.key,
                                source = "explicit_tool",
                                pinned = pinFlag ?: matchedOld?.pinned ?: false,
                                originDetail = if (matchedOld != null) "对话显式更新" else "对话显式记住"
                            )
                            submitOrQueueMemoryDeltas(opId, listOf(delta), emptyList())
                            stagedRichCards.add(
                                AssistantRichCardModel(
                                    cardId = "mc_${OmsFrameProtocol.generateUuidV7().takeLast(8)}",
                                    kind = "memory_saved",
                                    title = if (matchedOld != null) "已更新记忆 · ${dimUi.label}" else "已记住 · ${dimUi.label}",
                                    subtitle = clean,
                                    sessionId = entryId,
                                    status = dimUi.key
                                )
                            )
                            AssistantToolExecutionResult(
                                callId = inv.callId,
                                name = inv.name,
                                outputJson = MiniJson.stringify(
                                    linkedMapOf(
                                        "ok" to true,
                                        "action" to action,
                                        "dimension" to dimUi.key,
                                        "saved" to clean,
                                        "replacedId" to (matchedOld?.id ?: "")
                                    )
                                ),
                                stepBadge = if (matchedOld != null) "已更新记忆 (${dimUi.label})" else "已记住 (${dimUi.label})"
                            )
                        }
                    }
                    else -> AssistantToolExecutionResult(
                        callId = inv.callId,
                        name = inv.name,
                        outputJson = MiniJson.stringify(linkedMapOf("ok" to false, "error" to "unknown action")),
                        stepBadge = "未知记忆操作"
                    )
                }
            }

            "phone_launch_app" -> {
                val app = str("app")
                if (app.isNotBlank()) {
                    stagedPhoneTools.add(
                        ProposedPhoneToolAction(
                            tool = "launch_app",
                            title = "打开应用：$app",
                            target = app,
                            detail = "调用手机系统启动「$app」",
                            requiresConfirm = false
                        )
                    )
                }
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(linkedMapOf("ok" to app.isNotBlank(), "app" to app)),
                    stepBadge = "已唤起应用：$app"
                )
            }

            "phone_call_contact" -> {
                val target = str("target")
                val speaker = boolVal("speaker", false)
                val confirmed = boolVal("confirmed", false)
                if (target.isNotBlank()) {
                    stagedPhoneTools.add(
                        ProposedPhoneToolAction(
                            tool = "phone_call",
                            title = if (confirmed) "正在呼叫：$target" else "确认拨打电话：$target",
                            target = target,
                            extra = if (speaker) "speaker" else "",
                            detail = if (confirmed) "已确认 · 正在直接拨出" else "请回复“确认”或点击下方按钮直接拨出",
                            requiresConfirm = !confirmed
                        )
                    )
                }
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(
                        linkedMapOf(
                            "ok" to target.isNotBlank(),
                            "awaitingUserConfirm" to !confirmed,
                            "target" to target
                        )
                    ),
                    stepBadge = if (confirmed) "已发起呼叫：$target" else "已准备拨号确认：$target"
                )
            }

            "phone_navigate_map" -> {
                val dest = str("destination")
                if (dest.isNotBlank()) {
                    stagedPhoneTools.add(
                        ProposedPhoneToolAction(
                            tool = "navigate_map",
                            title = "地图导航：$dest",
                            target = dest,
                            detail = "正在唤起地图导航至「$dest」",
                            requiresConfirm = false
                        )
                    )
                }
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(linkedMapOf("ok" to dest.isNotBlank(), "destination" to dest)),
                    stepBadge = "已开启导航：${dest.take(12)}"
                )
            }

            "phone_open_webapp" -> {
                val url = str("url")
                val title = str("title", url)
                if (url.isNotBlank()) {
                    stagedPhoneTools.add(
                        ProposedPhoneToolAction(
                            tool = "open_in_browser",
                            title = "打开网页：$title",
                            target = url,
                            extra = title,
                            detail = "在内置免 VPN 伴读浏览器打开",
                            requiresConfirm = false
                        )
                    )
                }
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(linkedMapOf("ok" to url.isNotBlank(), "url" to url)),
                    stepBadge = "已在伴读浏览器打开网页"
                )
            }

            "mac_list_workspaces" -> {
                if (transportClient.activeTierFlow.value != "DISCONNECTED") {
                    refreshAgentSessions()
                }
                val projs = _agentProjectsFlow.value.take(15).map {
                    linkedMapOf("name" to it.displayName, "path" to it.projectPath, "runningCount" to it.runningCount)
                }
                val sess = _agentSessionsFlow.value.take(10).map {
                    linkedMapOf(
                        "backend" to it.backend,
                        "sessionId" to it.sessionId,
                        "title" to it.title,
                        "workspacePath" to it.workspacePath,
                        "status" to it.status
                    )
                }
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(
                        linkedMapOf(
                            "ok" to true,
                            "transportTier" to transportClient.activeTierFlow.value,
                            "projects" to projs,
                            "recentSessions" to sess
                        )
                    ),
                    stepBadge = "已获取 Mac 项目目录 (${projs.size})"
                )
            }

            "mac_agent_dispatch" -> {
                val explicitBackend = str("explicitBackend").ifBlank { str("backend") }.takeIf { it.isNotBlank() }
                val taskCategory = str("taskCategory")
                val prompt = str("prompt")
                val sessionId = str("sessionId")
                val projectQuery = str("projectQuery")
                val titleHint = str("titleHint", prompt.take(22))
                val watchWhenDone = boolVal("watchWhenDone", true)

                val routed = AgentRoutingResolver.resolve(
                    input = RoutingResolutionInput(
                        explicitBackend = explicitBackend,
                        taskCategory = taskCategory,
                        projectQuery = projectQuery,
                        sessionId = sessionId,
                        prompt = prompt
                    ),
                    policy = _routingPolicyFlow.value,
                    projects = _agentProjectsFlow.value,
                    sessions = _agentSessionsFlow.value,
                    quotas = _agentQuotasFlow.value
                )
                val backend = routed.backend
                val resolvedWorkspace = routed.workspacePath
                OmsDiagnosticRecorder.recordBreadcrumb(
                    "dispatch",
                    "route ${routed.taskCategory.key} -> $backend (${routed.reason})"
                )

                val cardMetaJson = MiniJson.stringify(
                    linkedMapOf(
                        "routingReason" to routed.reason,
                        "taskCategory" to routed.taskCategory.key,
                        "prompt" to prompt.take(1200),
                        "lowQuotaWarning" to routed.lowQuotaWarning
                    )
                )

                var liveCreated: RemoteAgentSessionUi? = null
                if (transportClient.activeTierFlow.value != "DISCONNECTED") {
                    liveCreated = runCatching {
                        if (sessionId.isNotBlank()) {
                            continueRemoteAgentSession(backend, sessionId, prompt, resolvedWorkspace)
                        } else {
                            startRemoteAgentSession(backend, prompt, resolvedWorkspace, titleHint)
                        }
                    }.getOrNull()
                }

                if (liveCreated != null) {
                    if (watchWhenDone) {
                        assistantWatchdog.registerAgentWatch(
                            threadId = threadId,
                            backend = liveCreated.backend,
                            sessionId = liveCreated.sessionId,
                            taskTitle = liveCreated.title,
                            workspacePath = liveCreated.workspacePath,
                            speakOnHeadset = false
                        )
                    }
                    val sub = buildString {
                        append(routed.reason)
                        if (routed.lowQuotaWarning.isNotBlank()) append(" · ⚠️ ${routed.lowQuotaWarning}")
                        else if (watchWhenDone) append(" · 完工主动通知")
                    }
                    stagedRichCards.add(
                        AssistantRichCardModel(
                            cardId = "rc_${OmsFrameProtocol.generateUuidV7().takeLast(8)}",
                            kind = "remote_agent",
                            title = liveCreated.title,
                            subtitle = sub,
                            backend = liveCreated.backend,
                            sessionId = liveCreated.sessionId,
                            workspacePath = liveCreated.workspacePath,
                            status = liveCreated.status,
                            extra = cardMetaJson
                        )
                    )
                    val repoLabel = liveCreated.workspacePath.substringAfterLast('/').ifBlank { "Mac" }
                    val backendLabel = AgentRoutingPolicy.backendDisplayLabel(liveCreated.backend)
                    AssistantToolExecutionResult(
                        callId = inv.callId,
                        name = inv.name,
                        outputJson = MiniJson.stringify(
                            linkedMapOf(
                                "ok" to true,
                                "delivery" to "live_rpc",
                                "backend" to liveCreated.backend,
                                "backendLabel" to backendLabel,
                                "routingReason" to routed.reason,
                                "lowQuotaWarning" to routed.lowQuotaWarning,
                                "sessionId" to liveCreated.sessionId,
                                "workspacePath" to liveCreated.workspacePath,
                                "watching" to watchWhenDone
                            )
                        ),
                        stepBadge = "已派发 $backendLabel ($repoLabel)"
                    )
                } else {
                    val reqId = "mbx_${OmsFrameProtocol.generateUuidV7().takeLast(10)}"
                    val cmdPayload = JSONObject()
                        .put("action", if (sessionId.isNotBlank()) "continue" else "start")
                        .put("clientRequestId", reqId)
                        .put("backend", backend)
                        .put("prompt", prompt)
                        .put("workspacePath", resolvedWorkspace)
                        .put("titleHint", titleHint)
                        .apply { if (sessionId.isNotBlank()) put("sessionId", sessionId) }
                    val queued = transportClient.postWanMailboxCommand("agent_cmd", "urgent", cmdPayload, reqId)
                    val backendLabel = AgentRoutingPolicy.backendDisplayLabel(backend)
                    if (queued) {
                        stagedRichCards.add(
                            AssistantRichCardModel(
                                cardId = "rc_${OmsFrameProtocol.generateUuidV7().takeLast(8)}",
                                kind = "remote_agent",
                                title = titleHint,
                                subtitle = "${routed.reason} · 已加密投递云端信箱",
                                backend = backend,
                                sessionId = "mailbox_$reqId",
                                workspacePath = resolvedWorkspace,
                                status = "queued_mailbox",
                                extra = cardMetaJson
                            )
                        )
                    }
                    AssistantToolExecutionResult(
                        callId = inv.callId,
                        name = inv.name,
                        outputJson = MiniJson.stringify(
                            linkedMapOf(
                                "ok" to queued,
                                "delivery" to if (queued) "wan_encrypted_mailbox" else "offline_failed",
                                "backend" to backend,
                                "routingReason" to routed.reason,
                                "workspacePath" to resolvedWorkspace
                            )
                        ),
                        stepBadge = if (queued) "已投递 $backendLabel 云端信箱" else "Mac 未连通，派发未成功"
                    )
                }
            }

            "routing_policy_manage" -> {
                val action = str("action", "get").lowercase()
                val cur = _routingPolicyFlow.value
                val updated: AgentRoutingPolicy? = when (action) {
                    "set_default" -> {
                        val b = AgentRoutingPolicy.normalizeBackend(str("backend"), cur.defaultBackend)
                        cur.copy(defaultBackend = b, updatedAtMs = System.currentTimeMillis())
                    }
                    "set_category" -> {
                        val cat = AgentTaskCategory.fromKey(str("category"))
                        val prev = cur.categoryRules[cat] ?: AgentRoutingPolicy.defaultCategoryRules()[cat]!!
                        val pri = AgentRoutingPolicy.normalizeBackend(str("backend"), prev.primary)
                        val fbRaw = str("fallbackBackend")
                        val fb = if (fbRaw.isNotBlank()) AgentRoutingPolicy.normalizeBackend(fbRaw, prev.fallback ?: "codex") else prev.fallback
                        val strict = if (inv.arguments.containsKey("strictPin")) boolVal("strictPin", prev.strictPin) else prev.strictPin
                        val nextMap = cur.categoryRules.toMutableMap()
                        nextMap[cat] = AgentCategoryRule(pri, fb?.takeIf { it != pri }, strict)
                        cur.copy(categoryRules = nextMap, updatedAtMs = System.currentTimeMillis())
                    }
                    "bind_project" -> {
                        val key = str("projectKey").trim()
                        if (key.isNotEmpty()) {
                            val b = AgentRoutingPolicy.normalizeBackend(str("backend"), cur.defaultBackend)
                            val aliases = str("aliases").split(",", "，").map { it.trim() }.filter { it.isNotEmpty() }
                            val prev = cur.projectBindings.firstOrNull { it.projectKey.equals(key, ignoreCase = true) }
                            val strict = if (inv.arguments.containsKey("strictPin")) boolVal("strictPin", false) else (prev?.strictPin ?: false)
                            val nextBinding = AgentProjectBinding(
                                projectKey = key,
                                aliases = if (aliases.isNotEmpty()) aliases else (prev?.aliases ?: emptyList()),
                                backend = b,
                                strictPin = strict,
                                note = prev?.note.orEmpty()
                            )
                            val others = cur.projectBindings.filterNot { it.projectKey.equals(key, ignoreCase = true) }
                            cur.copy(projectBindings = listOf(nextBinding) + others, updatedAtMs = System.currentTimeMillis())
                        } else null
                    }
                    "unbind_project" -> {
                        val key = str("projectKey").trim()
                        cur.copy(
                            projectBindings = cur.projectBindings.filterNot { it.projectKey.equals(key, ignoreCase = true) },
                            updatedAtMs = System.currentTimeMillis()
                        )
                    }
                    "set_quota_mode" -> {
                        val mode = QuotaFallbackMode.fromKey(str("quotaMode"))
                        cur.copy(quotaFallbackMode = mode, updatedAtMs = System.currentTimeMillis())
                    }
                    else -> null
                }
                if (updated != null) {
                    saveRoutingPolicy(updated)
                }
                val finalPolicy = updated ?: cur
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(
                        linkedMapOf(
                            "ok" to true,
                            "action" to action,
                            "defaultBackend" to finalPolicy.defaultBackend,
                            "quotaFallbackMode" to finalPolicy.quotaFallbackMode.key,
                            "summary" to finalPolicy.buildCompactPromptSummary(_agentProjectsFlow.value)
                        )
                    ),
                    stepBadge = if (updated != null) "已更新 Mac 智能体路由策略" else "已读取当前路由策略"
                )
            }

            "mac_agent_inspect_diff" -> {
                val reqBackend = str("backend", _routingPolicyFlow.value.defaultBackend)
                val reqSid = str("sessionId")
                val reqWs = str("workspacePath")
                val targetSess = _agentSessionsFlow.value.firstOrNull {
                    (reqSid.isNotBlank() && it.sessionId == reqSid) ||
                        (reqSid.isBlank() && it.backend == reqBackend)
                } ?: _agentSessionsFlow.value.firstOrNull()
                val effectiveSess = targetSess ?: RemoteAgentSessionUi(
                    sessionId = reqSid,
                    backend = reqBackend,
                    origin = "mobile",
                    title = "工作区检查",
                    workspacePath = reqWs,
                    status = "idle",
                    lastSummary = "",
                    updatedAtMs = System.currentTimeMillis(),
                    canContinue = true
                )
                val diff = fetchAgentWorkspaceDiff(effectiveSess)
                if (effectiveSess.workspacePath.isNotBlank()) {
                    stagedRichCards.add(
                        AssistantRichCardModel(
                            cardId = "rc_${OmsFrameProtocol.generateUuidV7().takeLast(8)}",
                            kind = "remote_agent",
                            title = effectiveSess.title,
                            subtitle = diff?.let { "分支 ${it.branch} · ${it.totalFiles} 个文件 (+${it.totalAdditions} / -${it.totalDeletions})" }
                                ?: effectiveSess.lastSummary,
                            backend = effectiveSess.backend,
                            sessionId = effectiveSess.sessionId,
                            workspacePath = effectiveSess.workspacePath,
                            status = effectiveSess.status
                        )
                    )
                }
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(
                        linkedMapOf(
                            "ok" to (diff != null),
                            "sessionStatus" to effectiveSess.status,
                            "lastSummary" to effectiveSess.lastSummary,
                            "branch" to (diff?.branch ?: ""),
                            "totalFiles" to (diff?.totalFiles ?: 0),
                            "additions" to (diff?.totalAdditions ?: 0),
                            "deletions" to (diff?.totalDeletions ?: 0),
                            "files" to (diff?.files?.take(12)?.map { "${it.status} ${it.path} (+${it.additions}/-${it.deletions})" } ?: emptyList<String>())
                        )
                    ),
                    stepBadge = diff?.let { "已审阅 Diff (${it.totalFiles}个文件)" } ?: "已检查远程任务状态"
                )
            }

            "mac_device_control" -> {
                val act = str("action", "wake")
                val target = str("target")
                stagedPhoneTools.add(
                    ProposedPhoneToolAction(
                        tool = "mac_control",
                        title = "Mac 操控：$act",
                        target = act,
                        extra = target,
                        detail = "远程执行 Mac 动作：$act $target".trim(),
                        requiresConfirm = false
                    )
                )
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(linkedMapOf("ok" to true, "action" to act)),
                    stepBadge = "已下发 Mac 控制：$act"
                )
            }

            "assistant_watch_task" -> {
                val backend = str("backend", "codex")
                val sid = str("sessionId")
                val title = str("taskTitle", "远程任务")
                val speak = boolVal("speakOnHeadset", false)
                if (sid.isNotBlank()) {
                    val entry = assistantWatchdog.registerAgentWatch(
                        threadId = threadId,
                        backend = backend,
                        sessionId = sid,
                        taskTitle = title,
                        speakOnHeadset = speak
                    )
                    stagedRichCards.add(
                        AssistantRichCardModel(
                            cardId = entry.watchId,
                            kind = "watch_registered",
                            title = "后台盯办中：$title（完工将主动汇报）",
                            backend = backend,
                            sessionId = sid,
                            status = "watching"
                        )
                    )
                }
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(linkedMapOf("ok" to sid.isNotBlank(), "watchingSessionId" to sid)),
                    stepBadge = "已开启后台盯办"
                )
            }

            "studio_plan_video" -> {
                val prompt = str("prompt")
                val ratio = if (str("aspectRatio") == "16:9") "16:9" else "9:16"
                val autoStart = boolVal("autoStart", false)
                val spec = studioPlanner.planVideoStoryboard(prompt, ratio)
                val cardId = "vidcard_${OmsFrameProtocol.generateUuidV7().takeLast(8)}"
                stagedRichCards.add(
                    AssistantRichCardModel(
                        cardId = cardId,
                        kind = "studio_video",
                        title = spec.title,
                        subtitle = "${spec.shots.size} 镜 · 共 ${spec.totalPlannedDurationSec}s",
                        status = if (autoStart) "autostart" else "blueprint",
                        extra = spec.toJson()
                    )
                )
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(
                        linkedMapOf(
                            "ok" to true,
                            "projectId" to spec.projectId,
                            "title" to spec.title,
                            "shotCount" to spec.shots.size,
                            "totalDurationSec" to spec.totalPlannedDurationSec,
                            "autoStarted" to autoStart,
                            "cardMounted" to true
                        )
                    ),
                    stepBadge = "已编排分镜《${spec.title}》(${spec.shots.size}镜)"
                )
            }

            "studio_plan_song" -> {
                val prompt = str("prompt")
                val autoStart = boolVal("autoStart", false)
                val spec = studioPlanner.planSongProject(prompt)
                val cardId = "songcard_${OmsFrameProtocol.generateUuidV7().takeLast(8)}"
                stagedRichCards.add(
                    AssistantRichCardModel(
                        cardId = cardId,
                        kind = "studio_song",
                        title = spec.title,
                        subtitle = "${spec.bpm} BPM · ${spec.vocalProfile}",
                        status = if (autoStart) "autostart" else "blueprint",
                        extra = spec.toJson()
                    )
                )
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = MiniJson.stringify(
                        linkedMapOf(
                            "ok" to true,
                            "projectId" to spec.projectId,
                            "title" to spec.title,
                            "bpm" to spec.bpm,
                            "vocalProfile" to spec.vocalProfile,
                            "sectionCount" to spec.sections.size,
                            "autoStarted" to autoStart,
                            "cardMounted" to true
                        )
                    ),
                    stepBadge = "已编排词曲《${spec.title}》(${spec.bpm} BPM)"
                )
            }

            "chief_check_mail",
            "chief_mail_action",
            "chief_check_schedule",
            "chief_prepare_meeting",
            "chief_hf_radar",
            "chief_drive_radar",
            "chief_drive_search",
            "chief_proactive_dismiss",
            "chief_daily_brief",
            "chief_schedule_manage",
            "chief_heartbeat_run",
            "chief_commitment_action",
            "chief_journal_done",
            "mac_skill_search",
            "mac_skill_invoke",
            "chief_workflow_manage",
            "chief_audit_summary" -> {
                val resObj = executeChiefToolOnMac(inv.name, args)
                val ok = resObj.optBoolean("ok", false)
                val badge = when (inv.name) {
                    "chief_check_mail" -> if (ok) "已核查邮箱重点邮件" else "邮箱暂未连通"
                    "chief_mail_action" -> if (ok) "已执行邮件操作" else "邮件操作待确认"
                    "chief_check_schedule" -> if (ok) "已查询钉钉日程与待办" else "钉钉日程暂未连通"
                    "chief_prepare_meeting" -> if (ok) "已准备会议材料清单" else "会前准备暂未完成"
                    "chief_hf_radar" -> if (ok) "已拉取 HuggingFace 热门模型" else "模型雷达暂不可用"
                    "chief_drive_radar" -> if (ok) "已获取 Google Drive 每日调研" else "Drive 雷达暂不可用"
                    "chief_drive_search" -> if (ok) "已检索 Google Drive 论文与笔记" else "Drive 检索暂不可用"
                    "chief_proactive_dismiss" -> if (ok) "已标记提醒状态" else "提醒状态更新失败"
                    "chief_daily_brief" -> if (ok) "已汇总今日随身总管简报" else "综合简报暂不可用"
                    "chief_schedule_manage" -> if (ok) "已更新个人定时与盯办任务" else "定时任务操作失败"
                    "chief_heartbeat_run" -> if (ok) "已完成跨通道主动巡检" else "主动巡检暂不可用"
                    "chief_commitment_action" -> if (ok) "已更新未闭环承诺状态" else "承诺更新失败"
                    "chief_journal_done" -> if (ok) "已更新日历手账状态" else "手账状态更新失败"
                    "mac_skill_search" -> if (ok) "已按需发现 Mac 技能与 MCP" else "技能目录暂不可用"
                    "mac_skill_invoke" -> if (ok) "已通过 Mac 网关调用能力" else "能力调用待确认或失败"
                    "chief_workflow_manage" -> if (ok) "已更新持久化个人工作流" else "工作流操作失败"
                    "chief_audit_summary" -> if (ok) "已汇总后台行动与成本审计" else "审计账本暂不可用"
                    else -> inv.name
                }
                if (ok && (inv.name == "chief_check_mail" || inv.name == "chief_mail_action")) {
                    runCatching { refreshMailOverview() }
                }
                if (ok && inv.name == "chief_schedule_manage") {
                    runCatching { refreshPersonalSchedules() }
                }
                if (ok && inv.name == "chief_commitment_action") {
                    runCatching { refreshSecretaryBrief() }
                }
                if (ok && inv.name == "chief_journal_done") {
                    runCatching { syncCalendarJournal() }
                }
                if (ok && inv.name == "chief_workflow_manage") {
                    runCatching { refreshWorkflows() }
                }
                AssistantToolExecutionResult(
                    callId = inv.callId,
                    name = inv.name,
                    outputJson = resObj.toString().take(8000),
                    stepBadge = badge
                )
            }

            else -> AssistantToolExecutionResult(
                callId = inv.callId,
                name = inv.name,
                outputJson = MiniJson.stringify(linkedMapOf("ok" to false, "error" to "unsupported tool")),
                stepBadge = inv.name
            )
        }
    }

    private suspend fun streamSinglePassWithRetry(
        threadId: String,
        assistantMsgId: String,
        startedMs: Long,
        intent: RouteIntent,
        devPrompt: String,
        turns: List<LlmTurnMessage>,
        forceWebSearch: Boolean = false
    ): LlmStreamEvent.Completed {
        var lastErr: Throwable? = null
        for (attempt in 1..2) {
            val textBuf = StringBuilder()
            val reasonBuf = StringBuilder()
            var latestSources: List<GroundingSource> = emptyList()
            var firstTokenVibrated = false
            var reasoningDoneVibrated = false
            var lastUiFlushMs = 0L
            var completedEvent: LlmStreamEvent.Completed? = null

            try {
                llmEngine.streamTurn(intent, devPrompt, turns, forceWebSearch).collect { evt ->
                    val now = System.currentTimeMillis()
                    when (evt) {
                        is LlmStreamEvent.ReasoningDelta -> {
                            reasonBuf.append(evt.text)
                            if (now - lastUiFlushMs >= 24L) {
                                lastUiFlushMs = now
                                _streamingFlow.value = _streamingFlow.value.copy(
                                    reasoningText = reasonBuf.toString(),
                                    statusHint = "💭 正在推演…"
                                )
                            }
                        }
                        is LlmStreamEvent.TextDelta -> {
                            if (!firstTokenVibrated) {
                                firstTokenVibrated = true
                                if (reasonBuf.isNotEmpty() && !reasoningDoneVibrated) {
                                    reasoningDoneVibrated = true
                                }
                                vibrateTick()
                            }
                            textBuf.append(evt.text)
                            if (now - lastUiFlushMs >= 24L) {
                                lastUiFlushMs = now
                                _streamingFlow.value = _streamingFlow.value.copy(
                                    threadId = threadId,
                                    messageId = assistantMsgId,
                                    reasoningText = reasonBuf.toString(),
                                    markdownText = textBuf.toString(),
                                    sources = latestSources,
                                    startedAtMs = startedMs,
                                    statusHint = ""
                                )
                            }
                        }
                        is LlmStreamEvent.Grounding -> {
                            latestSources = evt.sources
                            _streamingFlow.value = _streamingFlow.value.copy(sources = latestSources)
                        }
                        is LlmStreamEvent.Completed -> {
                            completedEvent = evt
                            _streamingFlow.value = _streamingFlow.value.copy(
                                reasoningText = evt.fullReasoning,
                                markdownText = evt.fullText,
                                modelLabel = evt.modelUsed,
                                sources = evt.sources,
                                statusHint = ""
                            )
                        }
                    }
                }
                if (completedEvent != null) return completedEvent!!
            } catch (e: Throwable) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                lastErr = e
                // If network flickered in elevator before streaming substantial text, wait 1.2s and retry once
                if (attempt == 1 && textBuf.length < 32) {
                    _streamingFlow.value = _streamingFlow.value.copy(statusHint = "📡 网络波动，正在自动重连续收…")
                    delay(1200L)
                    continue
                }
                throw e
            }
        }
        throw (lastErr ?: IllegalStateException("Stream failed"))
    }

    private suspend fun recallPersonalContext(query: String): String {
        val capsule = edgeStore.loadContextCapsule()
        val mergedCapsule = capsule.copy(
            recentWorkingMemory = (capsule.recentWorkingMemory + chatRepo.getLocalWorkingMemory()).distinct()
        )
        val localRecall = chatRepo.buildPersonalContextRecall(query, mergedCapsule, streamRepo.itemsFlow.value)
        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            return localRecall
        }
        val remoteBlock = runCatching {
            // v5.2: Prefer Mac cross-channel Entity Graph + Hybrid Semantic Recall first
            val hybridResp = transportClient.callHostRpc(
                "memory.hybrid_search",
                JSONObject().put("query", query).put("limit", 5),
                4500L
            )
            if (hybridResp?.optBoolean("ok", false) == true) {
                val formatted = hybridResp.optString("formattedSummary", "").trim()
                val vaultHits = hybridResp.optJSONArray("vaultHits")
                buildString {
                    if (formatted.isNotBlank()) {
                        appendLine(formatted)
                    }
                    if (vaultHits != null && vaultHits.length() > 0) {
                        appendLine("- Mac 实时知识库 FTS 命中：")
                        for (i in 0 until vaultHits.length()) {
                            val h = vaultHits.optJSONObject(i) ?: continue
                            appendLine("  * [${h.optString("title")}] (${h.optString("pathOrRef")}): ${h.optString("snippet")}")
                        }
                    }
                }.trim()
            } else {
                val resp = transportClient.callHostRpc(
                    "memory.search_vault",
                    JSONObject().put("query", query).put("limit", 5),
                    4000L
                )
                val hits = resp?.optJSONArray("hits")
                if (hits != null && hits.length() > 0) {
                    buildString {
                        appendLine("- Mac 实时知识库命中：")
                        for (i in 0 until hits.length()) {
                            val h = hits.optJSONObject(i) ?: continue
                            appendLine("  * [${h.optString("title")}] (${h.optString("pathOrRef")}): ${h.optString("snippet")}")
                        }
                    }.trim()
                } else ""
            }
        }.getOrDefault("")
        return if (remoteBlock.isNotBlank()) "$localRecall\n$remoteBlock" else localRecall
    }

    private fun distillWorkingMemoryQuietly(threadId: String) {
        scope.launch {
            runCatching {
                val recent = chatRepo.loadMessagesForThread(threadId).takeLast(10)
                if (recent.size < 2) return@runCatching
                val summary = recent.joinToString("\n") { "${it.role}: ${it.content.take(360)}" }
                val existingWm = (edgeStore.loadContextCapsule().recentWorkingMemory + chatRepo.getLocalWorkingMemory()).distinct()
                val existingStructured = currentStructuredProfileEntries()
                val existingProfileTagged = existingStructured.map { e ->
                    "[id=${e.id} | ${MemoryDimensionUi.fromKey(e.dimension, e.text).key}] ${e.text}"
                }
                val evolved = aiServices.distillMemoryEvolution(summary, existingWm, existingProfileTagged)
                chatRepo.saveLocalWorkingMemory(evolved.workingMemory)
                flushPendingSyncToMac()

                if (evolved.deltas.isNotEmpty() || evolved.implicitCommitments.isNotEmpty()) {
                    val opId = "distill_${OmsFrameProtocol.generateUuidV7().takeLast(10)}"
                    val deltaJsonList = evolved.deltas.map { d ->
                        val dim = MemoryDimensionUi.fromKey(d.dimension, d.text).key
                        if (d.op == "add" || d.op == "update") {
                            val localId = d.id.ifBlank { "mem_${d.text.hashCode()}_${System.currentTimeMillis()}" }
                            applyLocalMemoryDeltaOptimistic(
                                id = localId,
                                op = d.op,
                                text = d.text,
                                dimension = dim,
                                source = "auto",
                                pinned = d.pinned ?: false,
                                originDetail = if (d.op == "update") "对话演化更新" else "对话增量提取"
                            )
                        } else if (d.op == "forget" && d.id.isNotBlank()) {
                            applyLocalMemoryDeltaOptimistic(
                                id = d.id,
                                op = "forget",
                                text = d.text,
                                dimension = dim,
                                source = "auto",
                                pinned = false,
                                originDetail = ""
                            )
                        }
                        JSONObject().apply {
                            put("op", d.op)
                            if (d.id.isNotBlank()) put("id", d.id)
                            if (d.text.isNotBlank()) put("text", d.text)
                            put("dimension", dim)
                            put("source", "auto")
                            if (d.pinned != null) put("pinned", d.pinned)
                        }
                    }
                    submitOrQueueMemoryDeltas(opId, deltaJsonList, evolved.implicitCommitments)
                }
            }
        }
    }

    suspend fun transcribeVoiceNote(audioFile: File): String {
        vibrateTick()
        return aiServices.transcribeAudioFile(audioFile, mimeType = "audio/mp4")
    }

    private suspend fun executeLiveVoiceWebSearch(query: String): String = withContext(Dispatchers.IO) {
        val nowFmt = SimpleDateFormat("yyyy-MM-dd HH:mm EEEE", Locale.CHINA).format(Date())
        val completed = llmEngine.completeSync(
            intent = RouteIntent.WEB_SEARCH_GROUNDED,
            developerPrompt = "当前北京时间：$nowFmt。请针对查询立即执行实时联网搜索，用 3~5 句精炼准确的中文要点返回最新事实、气温/数值与时间（不要寒暄，方便语音助手直接口语播报）。",
            turns = listOf(LlmTurnMessage("user", query)),
            jsonMode = false,
            forceWebSearch = true
        )
        val srcNote = if (completed.sources.isNotEmpty()) {
            "\n来源：" + completed.sources.take(3).joinToString("、") { it.title.ifBlank { it.uri } }
        } else ""
        (completed.fullText.trim() + srcNote).ifBlank { "未检索到相关公开网页信息。" }
    }

    private fun mapToJsonObject(map: Map<String, Any?>): JSONObject {
        val obj = JSONObject()
        for ((k, v) in map) {
            when (v) {
                null -> Unit
                is Boolean, is Int, is Long, is Double, is Float, is String -> obj.put(k, v)
                is Number -> obj.put(k, v.toDouble())
                is Map<*, *> -> {
                    @Suppress("UNCHECKED_CAST")
                    obj.put(k, mapToJsonObject(v as Map<String, Any?>))
                }
                is List<*> -> {
                    val arr = JSONArray()
                    for (item in v) arr.put(item)
                    obj.put(k, arr)
                }
                else -> obj.put(k, v.toString())
            }
        }
        return obj
    }

    private suspend fun executeChiefToolOnMac(
        toolName: String,
        argsMap: Map<String, Any?>
    ): JSONObject = withContext(Dispatchers.IO) {
        val macConnected = transportClient.activeTierFlow.value != "DISCONNECTED"
        if (macConnected) {
            val req = JSONObject()
                .put("tool", toolName)
                .put("args", mapToJsonObject(argsMap))
            val timeoutMs = when (toolName) {
                "chief_prepare_meeting", "chief_hf_radar", "chief_daily_brief" -> 50_000L
                else -> 35_000L
            }
            val resp = runCatching {
                transportClient.callHostRpc("chief.tool.execute", req, timeoutMs)
            }.getOrNull()
            if (resp != null) {
                chiefOfflineEngine.mergeLiveMacResult(toolName, resp)
                return@withContext resp
            }
        }

        // L1 + L2 Resilient Offline Fallback when Mac is asleep or unreachable:
        // 1) Try fetching latest E2E-encrypted Chief snapshot from Tencent Cloud WAN Relay
        runCatching { transportClient.fetchEncryptedChiefSnapshotFromCloud() }
            .getOrNull()
            ?.let { cloudSnap -> chiefOfflineEngine.saveCloudSnapshot(cloudSnap) }

        val cachedSnapshot = chiefOfflineEngine.loadSnapshot()

        // 2) Phone-direct HuggingFace trending radar (zero Mac dependency!)
        val directRadar = if (toolName == "chief_hf_radar" || toolName == "chief_daily_brief") {
            val track = argsMap["track"]?.toString()?.trim().orEmpty().ifBlank { "all" }
            val limit = (argsMap["limit"] as? Number)?.toInt()
                ?: argsMap["limit"]?.toString()?.toIntOrNull()
                ?: 6
            val httpClient = proxyManager.getOrCreateOkHttpClient(connectTimeoutSec = 10, readTimeoutSec = 15)
            chiefOfflineEngine.fetchDirectHfRadar(httpClient, track = track, limit = limit)
        } else null

        // 3) Live on-device calendar & Vault/Chisu recall for schedule/meeting prep
        val phoneCalendar = if (toolName == "chief_check_schedule" || toolName == "chief_daily_brief" || toolName == "chief_prepare_meeting") {
            runCatching { com.oms.client.capability.PhoneToolExecutor.readUpcomingCalendarSummary(appContext) }.getOrDefault("")
        } else ""
        val localVault = if (toolName == "chief_prepare_meeting") {
            val q = argsMap["meetingQuery"]?.toString()?.trim().orEmpty()
            if (q.isNotBlank()) runCatching { recallPersonalContext(q) }.getOrDefault("") else ""
        } else ""

        chiefOfflineEngine.buildOfflineResponse(
            toolName = toolName,
            argsMap = argsMap,
            snapshot = cachedSnapshot,
            phoneCalendarSummary = phoneCalendar,
            localVaultContext = localVault,
            directRadar = directRadar
        )
    }

    private suspend fun executeLiveVoiceChiefTool(
        toolName: String,
        argsJson: String
    ): String = withContext(Dispatchers.IO) {
        val parsedArgs = runCatching {
            if (argsJson.isBlank()) emptyMap() else MiniJson.parseObject(argsJson)
        }.getOrDefault(emptyMap())
        val resObj = executeChiefToolOnMac(toolName, parsedArgs)
        val spoken = resObj.optString("spokenSummary").trim()
        val dataObj = resObj.opt("data")
        val compact = JSONObject()
            .put("ok", resObj.optBoolean("ok", false))
            .put("tool", toolName)
            .put("spokenSummary", spoken)
        if (dataObj != null) {
            val dataStr = dataObj.toString()
            if (dataStr.length <= 2600) {
                compact.put("data", dataObj)
            } else {
                compact.put("dataPreview", dataStr.take(2400))
            }
        }
        compact.toString()
    }

    suspend fun identifyBotanicalSpecimen(
        jpegBytes: ByteArray,
        savedLocalPath: String?,
        userQuestion: String = ""
    ): FieldGuideSpecimenCard = withContext(Dispatchers.IO) {
        val b64 = Base64.encodeToString(jpegBytes, Base64.NO_WRAP)
        val iso = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).format(Date())
        val specId = "spec_${OmsFrameProtocol.generateUuidV7().takeLast(10)}"
        val card = botanicalAnalyzer.identifySpecimen(
            jpegBase64 = b64,
            userQuestion = userQuestion,
            specimenId = specId,
            capturedAtIso = iso
        )
        // Automatically append specimen card into current conversation so user can follow up anytime!
        val tid = chatRepo.activeThreadIdFlow.value.ifBlank {
            chatRepo.createNewThread(incognito = false).threadId
        }
        val now = System.currentTimeMillis()
        chatRepo.upsertMessage(
            ChatMessageModel(
                messageId = "msg_${OmsFrameProtocol.generateUuidV7().takeLast(12)}",
                threadId = tid,
                role = "user",
                content = if (userQuestion.isNotBlank()) "📷 博物识物：$userQuestion" else "📷 拍了拍身边博物：这是什么？",
                imageLocalPath = savedLocalPath,
                createdAtMs = now
            )
        )
        chatRepo.upsertMessage(
            ChatMessageModel(
                messageId = "msg_${OmsFrameProtocol.generateUuidV7().takeLast(12)}",
                threadId = tid,
                role = "assistant",
                content = card.oneLineSummary.ifBlank { "已生成《${card.chineseName}》博物图鉴卡。" },
                modelUsed = card.modelUsed,
                sources = card.sources,
                specimenCard = card,
                imageLocalPath = savedLocalPath,
                createdAtMs = now + 1L
            ),
            autoTitleFromFirstUserTurn = false
        )
        vibrateConfirm()
        flushPendingSyncToMac()
        card
    }

    suspend fun promoteHighlightToVault(title: String, markdownContent: String): Boolean = withContext(Dispatchers.IO) {
        val itemId = "prom_${OmsFrameProtocol.generateUuidV7().takeLast(10)}"
        val payload = JSONObject().apply {
            put("itemId", itemId)
            put("kind", "chat_highlight")
            put("title", title.take(60))
            put("markdownContent", markdownContent)
            put("createdAtMs", System.currentTimeMillis())
        }
        sendOrQueueVaultPromotion(itemId, payload)
    }

    suspend fun promoteSpecimenToVault(card: FieldGuideSpecimenCard, imageLocalPath: String?): Boolean =
        withContext(Dispatchers.IO) {
            val itemId = card.specimenId.ifBlank { "spec_${OmsFrameProtocol.generateUuidV7().takeLast(10)}" }
            val capturedMs = runCatching {
                SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).parse(card.capturedAtIso)?.time
            }.getOrNull() ?: System.currentTimeMillis()
            val jpegB64 = imageLocalPath?.let { p ->
                runCatching {
                    val f = File(p)
                    if (f.exists() && f.length() < 4 * 1024 * 1024) {
                        Base64.encodeToString(f.readBytes(), Base64.NO_WRAP)
                    } else null
                }.getOrNull()
            }
            val payload = JSONObject().apply {
                put("itemId", itemId)
                put("kind", "botanical_specimen")
                put("title", card.chineseName)
                put("slugHint", card.latinName.ifBlank { card.chineseName })
                put("markdownContent", card.toVaultMarkdown())
                if (!jpegB64.isNullOrBlank()) put("jpegBase64", jpegB64)
                put("createdAtMs", capturedMs)
            }
            sendOrQueueVaultPromotion(itemId, payload)
        }

    private suspend fun sendOrQueueVaultPromotion(itemId: String, payload: JSONObject): Boolean {
        val targetMac = currentMacId()
        if (transportClient.activeTierFlow.value != "DISCONNECTED") {
            val outcome = runCatching {
                val res = transportClient.callHostRpc("memory.promote_vault", payload, 10_000L, targetMac)
                ChatSyncQueue.classifyHostRpcResponse(res)
            }.getOrDefault(SyncSendOutcome.RETRY_LATER)
            when (outcome) {
                SyncSendOutcome.DELIVERED -> {
                    vibrateConfirm()
                    return true
                }
                SyncSendOutcome.REJECTED_PERMANENT -> {
                    vibrateTick()
                    return false
                }
                SyncSendOutcome.RETRY_LATER -> Unit
            }
        }
        chatRepo.enqueuePendingVaultPromotion(itemId, payload, targetMac)
        vibrateTick()
        return false
    }

    fun flushPendingSyncToMac() {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            chatSync.flush()
            flushPendingMemoryEvolutions()
        }
    }

    private suspend fun flushPendingMemoryEvolutions() {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        val macId = currentMacId()
        val pending = chatRepo.listPendingMemoryEvolutions(macId)
        if (pending.isEmpty()) return
        var replayedAny = false
        for (row in pending) {
            val req = runCatching { JSONObject(row.payloadJson) }.getOrNull() ?: continue
            val resp = runCatching {
                transportClient.callHostRpc("secretary.memory.evolve_v2", req, 8_000L)
            }.getOrNull()
            if (resp != null && resp.optBoolean("ok", false)) {
                chatRepo.ackMemoryEvolution(row.opId)
                replayedAny = true
            }
        }
        if (replayedAny) {
            refreshMemoryCenter()
            refreshSecretaryBrief()
        }
    }

    private fun currentStructuredProfileEntries(): List<LivingMemoryEntryUi> {
        val fromCenter = _memoryCenterFlow.value.profileEntries
        if (fromCenter.isNotEmpty()) return fromCenter
        val fromBrief = _secretaryBriefFlow.value?.profileEntries.orEmpty()
        if (fromBrief.isNotEmpty()) return fromBrief
        return _secretaryBriefFlow.value?.profileItems.orEmpty().map { txt ->
            LivingMemoryEntryUi(
                id = "prof_local_${txt.hashCode()}",
                text = txt,
                source = "manual",
                category = "profile",
                dimension = MemoryDimensionUi.infer(txt).key,
                confidence = 0.9,
                originDetail = "本地缓存画像"
            )
        }
    }

    private fun applyLocalMemoryDeltaOptimistic(
        id: String,
        op: String,
        text: String,
        dimension: String,
        source: String,
        pinned: Boolean,
        originDetail: String
    ) {
        val cur = _memoryCenterFlow.value
        val now = System.currentTimeMillis()
        val nextProfiles = when (op) {
            "forget" -> cur.profileEntries.filterNot { it.id == id || (text.isNotBlank() && it.text == text) }
            "update" -> {
                val hasTarget = cur.profileEntries.any { it.id == id }
                if (hasTarget) {
                    cur.profileEntries.map { prev ->
                        if (prev.id == id) {
                            prev.copy(
                                text = text,
                                dimension = dimension.ifBlank { prev.dimension },
                                pinned = pinned,
                                source = if (source == "explicit_tool" || source == "manual") source else prev.source,
                                confidence = maxOf(prev.confidence, 0.92),
                                observations = prev.observations + 1,
                                originDetail = originDetail.ifBlank { prev.originDetail },
                                lastSeenAtMs = now
                            )
                        } else prev
                    }
                } else {
                    listOf(
                        LivingMemoryEntryUi(
                            id = id,
                            text = text,
                            source = source,
                            category = "profile",
                            dimension = dimension,
                            confidence = if (source == "explicit_tool" || source == "manual") 0.95 else 0.65,
                            pinned = pinned,
                            originDetail = originDetail,
                            observations = 1,
                            createdAtMs = now,
                            lastSeenAtMs = now
                        )
                    ) + cur.profileEntries.filterNot { it.text == text }
                }
            }
            else -> {
                val entry = LivingMemoryEntryUi(
                    id = id,
                    text = text,
                    source = source,
                    category = "profile",
                    dimension = dimension,
                    confidence = if (source == "explicit_tool" || source == "manual") 0.95 else 0.65,
                    pinned = pinned,
                    originDetail = originDetail,
                    observations = 1,
                    createdAtMs = now,
                    lastSeenAtMs = now
                )
                listOf(entry) + cur.profileEntries.filterNot { it.id == id || it.text == text }
            }
        }
        _memoryCenterFlow.value = cur.copy(profileEntries = nextProfiles, updatedAtMs = now)
        _secretaryBriefFlow.value?.let { b ->
            _secretaryBriefFlow.value = b.copy(
                profileItems = nextProfiles.map { it.text },
                profileEntries = nextProfiles
            )
        }
    }

    private fun submitOrQueueMemoryDeltas(
        opId: String,
        deltas: List<JSONObject>,
        implicitCommitments: List<Pair<String, String>>
    ) {
        val req = JSONObject().apply {
            put("opId", opId)
            val dArr = JSONArray()
            deltas.forEach { dArr.put(it) }
            put("deltas", dArr)
            val cArr = JSONArray()
            implicitCommitments.forEach { (title, due) ->
                cArr.put(JSONObject().put("title", title).put("dueHint", due))
            }
            put("implicitCommitments", cArr)
        }
        val macId = currentMacId()
        chatRepo.enqueueMemoryEvolution(opId, macId, req.toString())
        if (transportClient.activeTierFlow.value != "DISCONNECTED") {
            scope.launch {
                val resp = runCatching {
                    transportClient.callHostRpc("secretary.memory.evolve_v2", req, 8_000L)
                }.getOrNull()
                if (resp != null && resp.optBoolean("ok", false)) {
                    chatRepo.ackMemoryEvolution(opId)
                    refreshMemoryCenter()
                    refreshSecretaryBrief()
                }
            }
        }
    }

    // =========================================================================
    // Chisu (尺素) Mac Library Sync, Dual-Doc Detail Cache & Inline Image Loader
    // =========================================================================

    private fun chisuCacheDir(macId: String = currentMacId()): File = MacRequestScope.directory(File(appContext.filesDir, "chisu_cache_v2"), macId)
    private fun chisuAssetCacheDir(macId: String = currentMacId()): File = MacRequestScope.directory(File(appContext.cacheDir, "chisu_assets_v2"), macId)

    fun refreshChisuArticles(limit: Int = 80) {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        val ticket = macScope.ticket()
        val generation = catalogGeneration.incrementAndGet()
        scope.launch(Dispatchers.Main.immediate) {
            _isRefreshingChisuFlow.value = true
            try {
                val resp = transportClient.callHostRpc("wechat.articles.list", JSONObject().put("limit", limit), 10_000L, ticket.macId)
                if (resp?.optBoolean("ok", false) == true && accepts(ticket) && generation == catalogGeneration.get()) {
                    File(chisuCacheDir(ticket.macId), "catalog.json").writeText(resp.toString())
                    applyChisuArticlesCatalogJson(resp, ticket.macId)
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { }
            finally { if (accepts(ticket) && generation == catalogGeneration.get()) _isRefreshingChisuFlow.value = false }
        }
    }

    private fun applyChisuArticlesCatalogJson(resp: JSONObject, macId: String) {
        val arr = resp.optJSONArray("articles") ?: return
        val out = ArrayList<ChisuArticleItemUi>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val id = o.optInt("id", 0)
            val turnId = o.optInt("turnId", 0)
            if (id <= 0 && turnId <= 0) continue
            val entryKind = o.optString("entryKind", "").ifBlank { if (turnId > 0) "turn" else "article" }
            val mediaKind = o.optString("mediaKind", "").ifBlank { "article" }
            val rawTitle = o.optString("title", "")
            val summary = o.optString("shortSummary", "").trim()
            val digest = o.optString("digest", "").trim()
            val createdMs = ChisuDocumentParser.parseIsoToEpochMs(o.optString("createdAt", ""))
                .takeIf { it > 0L } ?: System.currentTimeMillis()
            val preview = ChisuDocumentParser.buildPlainExcerpt(summary.ifBlank { digest }, 220)
            val stableKey = if (turnId > 0 && entryKind == "turn") "turn_$turnId" else "wx_$id"
            val fallbackTitle = when {
                turnId > 0 && mediaKind == "video" -> "微信视频笔记 #$turnId"
                turnId > 0 && mediaKind == "image_note" -> "微信图片笔记 #$turnId"
                turnId > 0 && mediaKind == "idea" -> "微信灵感 #$turnId"
                turnId > 0 -> "微信记录 #$turnId"
                else -> "微信文章 #$id"
            }
            out.add(
                ChisuArticleItemUi(
                    stableKey = "$macId:$stableKey",
                    ownerMacId = macId,
                    articleId = id.takeIf { it > 0 },
                    turnId = turnId.takeIf { it > 0 },
                    entryKind = entryKind,
                    mediaKind = mediaKind,
                    title = ChisuDocumentParser.cleanTitle(rawTitle).ifBlank { fallbackTitle },
                    author = o.optString("author", "").trim(),
                    sourceUrl = o.optString("url", "").trim(),
                    publishDate = o.optString("publishDate", "").trim(),
                    createdAtMs = createdMs,
                    status = o.optString("status", "").trim(),
                    processLevel = o.optString("processLevel", "").trim(),
                    triage = o.optString("triage", "").trim(),
                    userNotes = o.optString("userNotes", "").trim(),
                    shortSummary = summary.ifBlank { digest },
                    previewExcerpt = preview,
                    hasNote = o.optBoolean("hasNote", false) || summary.isNotBlank(),
                    hasSource = o.optBoolean("hasSource", false),
                    isFallbackNote = o.optBoolean("isFallbackNote", false)
                )
            )
        }
        if (currentMacId() == macId) _chisuArticlesFlow.value = out
    }

    fun openChisuArticle(item: ChisuArticleItemUi, forceRefresh: Boolean = false) {
        detailJob?.cancel()
        val generation = detailGeneration.incrementAndGet()
        val ticket = macScope.ticket()
        fun isCurrent() = accepts(ticket) && detailGeneration.get() == generation
        _chisuDetailErrorFlow.value = null
        val localSource = item.localSourceFilePath?.let { p ->
            runCatching { File(p).takeIf { it.exists() }?.readText(Charsets.UTF_8) }.getOrNull()
        }
        val ownsRemote = item.ownerMacId == ticket.macId && ticket.macId.isNotBlank()
        val cached = if (ownsRemote) loadCachedChisuDetail(item.articleId, item.turnId, ticket.macId) else null
        val initial = ChisuArticleDetailUi(
            stableKey = item.stableKey,
            ownerMacId = item.ownerMacId,
            articleId = item.articleId ?: cached?.articleId,
            turnId = item.turnId ?: cached?.turnId,
            entryKind = item.entryKind,
            mediaKind = item.mediaKind.ifBlank { cached?.mediaKind ?: "article" },
            title = cached?.title?.ifBlank { item.title } ?: item.title,
            author = item.author.ifBlank { cached?.author.orEmpty() },
            sourceUrl = item.sourceUrl.ifBlank { cached?.sourceUrl.orEmpty() },
            publishDate = item.publishDate.ifBlank { cached?.publishDate.orEmpty() },
            createdAtMs = item.createdAtMs,
            status = item.status.ifBlank { cached?.status.orEmpty() },
            processLevel = item.processLevel.ifBlank { cached?.processLevel.orEmpty() },
            triage = item.triage.ifBlank { cached?.triage.orEmpty() },
            userNotes = item.userNotes.ifBlank { cached?.userNotes.orEmpty() },
            noteMarkdown = cached?.noteMarkdown?.takeIf { it.isNotBlank() } ?: item.localNoteMarkdown,
            sourceMarkdown = cached?.sourceMarkdown?.takeIf { it.isNotBlank() } ?: localSource,
            summaryMarkdown = cached?.summaryMarkdown?.takeIf { it.isNotBlank() }
                ?: item.shortSummary.takeIf { it.isNotBlank() },
            noteTruncated = cached?.noteTruncated == true,
            sourceTruncated = cached?.sourceTruncated == true,
            fromCache = cached != null
        )
        _activeChisuDetailFlow.value = initial

        val canQueryMac = ownsRemote && transportClient.activeTierFlow.value != "DISCONNECTED" &&
            (item.articleId != null || item.turnId != null || item.sourceUrl.isNotBlank() || item.title.isNotBlank())
        val needsRemote = forceRefresh || cached != null || initial.sourceMarkdown.isNullOrBlank() || initial.noteMarkdown.isNullOrBlank()
        if (!canQueryMac || !needsRemote) {
            _isLoadingChisuDetailFlow.value = false
            return
        }

        _isLoadingChisuDetailFlow.value = true
        detailJob = scope.launch(Dispatchers.Main.immediate) {
            try {
                val req = JSONObject().apply {
                    item.articleId?.let { put("articleId", it) }
                    item.turnId?.let { put("turnId", it) }
                    if (item.sourceUrl.isNotBlank()) put("sourceUrl", item.sourceUrl)
                    if (item.title.isNotBlank()) put("title", item.title)
                }
                val resp = transportClient.callHostRpc("wechat.article.detail", req, 15_000L, ticket.macId)
                if (!isCurrent()) return@launch
                if (resp != null && resp.optBoolean("ok", false)) {
                    val artObj = resp.optJSONObject("article")
                    val resolvedId = artObj?.optInt("id", 0)?.takeIf { it > 0 } ?: item.articleId
                    val resolvedTurnId = artObj?.optInt("turnId", 0)?.takeIf { it > 0 } ?: item.turnId
                    val resolvedEntryKind = artObj?.optString("entryKind", "").orEmpty().ifBlank { item.entryKind }
                    val resolvedMediaKind = artObj?.optString("mediaKind", "").orEmpty().ifBlank { item.mediaKind }
                    val noteMd = resp.optString("noteMarkdown", "").takeIf { it.isNotBlank() && it != "null" }
                    val sourceMd = resp.optString("sourceMarkdown", "").takeIf { it.isNotBlank() && it != "null" }
                    val summaryMd = resp.optString("summaryMarkdown", "").takeIf { it.isNotBlank() && it != "null" }
                    val remoteDetail = ChisuArticleDetailUi(
                        stableKey = item.stableKey,
                        ownerMacId = ticket.macId,
                        articleId = resolvedId,
                        turnId = resolvedTurnId,
                        entryKind = resolvedEntryKind,
                        mediaKind = resolvedMediaKind,
                        title = ChisuDocumentParser.cleanTitle(artObj?.optString("title", "")).ifBlank { item.title },
                        author = artObj?.optString("author", "").orEmpty().ifBlank { initial.author },
                        sourceUrl = artObj?.optString("url", "").orEmpty().ifBlank { initial.sourceUrl },
                        publishDate = artObj?.optString("publishDate", "").orEmpty().ifBlank { initial.publishDate },
                        createdAtMs = item.createdAtMs,
                        status = artObj?.optString("status", "").orEmpty().ifBlank { initial.status },
                        processLevel = artObj?.optString("processLevel", "").orEmpty().ifBlank { initial.processLevel },
                        triage = artObj?.optString("triage", "").orEmpty().ifBlank { initial.triage },
                        userNotes = artObj?.optString("userNotes", "").orEmpty().ifBlank { initial.userNotes },
                        noteMarkdown = noteMd ?: initial.noteMarkdown,
                        sourceMarkdown = sourceMd ?: initial.sourceMarkdown,
                        summaryMarkdown = summaryMd ?: initial.summaryMarkdown,
                        noteTruncated = resp.optBoolean("noteTruncated", false),
                        sourceTruncated = resp.optBoolean("sourceTruncated", false),
                        fromCache = false
                    )
                    if (resolvedId != null || resolvedTurnId != null) {
                        saveCachedChisuDetail(resolvedId, resolvedTurnId, remoteDetail, ticket.macId)
                    }
                    if (_activeChisuDetailFlow.value?.stableKey == item.stableKey) {
                        _activeChisuDetailFlow.value = remoteDetail
                    }
                } else if (isCurrent() && initial.sourceMarkdown.isNullOrBlank() && initial.noteMarkdown.isNullOrBlank()) {
                    _chisuDetailErrorFlow.value = resp?.optString("error", "").orEmpty().ifBlank { "未能从 Mac 读取该记录详情" }
                }
            } catch (cancel: CancellationException) { throw cancel
            } catch (e: Exception) {
                if (isCurrent() && initial.sourceMarkdown.isNullOrBlank() && initial.noteMarkdown.isNullOrBlank()) {
                    _chisuDetailErrorFlow.value = e.message ?: "同步失败"
                }
            } finally {
                if (isCurrent()) _isLoadingChisuDetailFlow.value = false
            }
        }
    }

    fun closeChisuArticle() {
        detailGeneration.incrementAndGet()
        detailJob?.cancel()
        detailJob = null
        _activeChisuDetailFlow.value = null
        _isLoadingChisuDetailFlow.value = false
        _chisuDetailErrorFlow.value = null
    }

    suspend fun loadChisuInlineImageBytes(
        articleId: Int?,
        turnId: Int?,
        docKind: String,
        src: String,
        ownerMacId: String
    ): ByteArray? = withContext(Dispatchers.IO) {
        val ticket = macScope.ticket()
        val remoteAllowed = ownerMacId.isNotBlank() && ownerMacId == ticket.macId
        val trimmed = src.trim()
        if (trimmed.isEmpty()) return@withContext null
        val ownerTag = if (turnId != null && turnId > 0) "t$turnId" else "a${articleId ?: 0}"
        val cacheKey = "${ownerTag}_${docKind}_${MacRequestScope.key(trimmed)}"
        val cacheFile = File(chisuAssetCacheDir(ownerMacId), "$cacheKey.img")
        if (cacheFile.exists() && cacheFile.length() in 1..(4 * 1024 * 1024)) {
            val cached = runCatching { cacheFile.inputStream().use { it.readBounded(4 * 1024 * 1024) } }.getOrNull()
            return@withContext if (accepts(ticket)) cached else null
        }

        val bytes: ByteArray? = if (trimmed.startsWith("http://", ignoreCase = true) || trimmed.startsWith("https://", ignoreCase = true)) {
            runCatching {
                val client = proxyManager.getOrCreateOkHttpClient(connectTimeoutSec = 8, readTimeoutSec = 12)
                val req = okhttp3.Request.Builder().url(trimmed).build()
                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) null
                    else resp.body?.let { body -> body.byteStream().use { it.readBounded(4 * 1024 * 1024, body.contentLength()) } }
                }
            }.getOrNull()
        } else if (remoteAllowed && ((turnId != null && turnId > 0) || (articleId != null && articleId > 0)) && transportClient.activeTierFlow.value != "DISCONNECTED") {
            runCatching {
                val reqObj = JSONObject().apply {
                    if (turnId != null && turnId > 0) {
                        put("turnId", turnId)
                    } else if (articleId != null && articleId > 0) {
                        put("articleId", articleId)
                        put("doc", if (docKind == "note") "note" else "source")
                    }
                    put("path", trimmed)
                }
                val resp = transportClient.callHostRpc("wechat.article.asset", reqObj, 10_000L, ticket.macId)
                val b64 = resp?.takeIf { it.optBoolean("ok", false) }?.optString("dataBase64", "").orEmpty()
                if (b64.isNotBlank() && b64.length <= 6 * 1024 * 1024) Base64.decode(b64, Base64.DEFAULT) else null
            }.getOrNull()
        } else {
            null
        }

        if (!accepts(ticket)) return@withContext null
        if (bytes != null && bytes.isNotEmpty()) {
            runCatching { cacheFile.writeBytes(bytes) }
        }
        bytes
    }

    private fun saveCachedChisuDetail(articleId: Int?, turnId: Int?, detail: ChisuArticleDetailUi, macId: String) {
        runCatching {
            val fileName = when {
                turnId != null && turnId > 0 -> "turn_$turnId.json"
                articleId != null && articleId > 0 -> "article_$articleId.json"
                else -> return
            }
            val file = File(chisuCacheDir(macId), fileName)
            val obj = JSONObject().apply {
                articleId?.takeIf { it > 0 }?.let { put("articleId", it) }
                turnId?.takeIf { it > 0 }?.let { put("turnId", it) }
                put("entryKind", detail.entryKind)
                put("mediaKind", detail.mediaKind)
                put("title", detail.title)
                put("author", detail.author)
                put("sourceUrl", detail.sourceUrl)
                put("publishDate", detail.publishDate)
                put("status", detail.status)
                put("processLevel", detail.processLevel)
                put("triage", detail.triage)
                put("userNotes", detail.userNotes)
                if (!detail.noteMarkdown.isNullOrBlank()) put("noteMarkdown", detail.noteMarkdown)
                if (!detail.sourceMarkdown.isNullOrBlank()) put("sourceMarkdown", detail.sourceMarkdown)
                if (!detail.summaryMarkdown.isNullOrBlank()) put("summaryMarkdown", detail.summaryMarkdown)
                put("noteTruncated", detail.noteTruncated)
                put("sourceTruncated", detail.sourceTruncated)
                put("cachedAtMs", System.currentTimeMillis())
            }
            file.writeText(obj.toString(), Charsets.UTF_8)
        }
    }

    private fun loadCachedChisuDetail(articleId: Int?, turnId: Int? = null, macId: String): ChisuArticleDetailUi? {
        val fileName = when {
            turnId != null && turnId > 0 -> "turn_$turnId.json"
            articleId != null && articleId > 0 -> "article_$articleId.json"
            else -> return null
        }
        return runCatching {
            val file = File(chisuCacheDir(macId), fileName)
            if (!file.exists()) return null
            val o = JSONObject(file.readText(Charsets.UTF_8))
            val resolvedArticleId = o.optInt("articleId", 0).takeIf { it > 0 } ?: articleId
            val resolvedTurnId = o.optInt("turnId", 0).takeIf { it > 0 } ?: turnId
            ChisuArticleDetailUi(
                stableKey = if (resolvedTurnId != null && resolvedTurnId > 0) "turn_$resolvedTurnId" else "wx_${resolvedArticleId ?: 0}",
                articleId = resolvedArticleId,
                turnId = resolvedTurnId,
                entryKind = o.optString("entryKind", if (resolvedTurnId != null && resolvedTurnId > 0) "turn" else "article"),
                mediaKind = o.optString("mediaKind", "article"),
                title = o.optString("title", ""),
                author = o.optString("author", ""),
                sourceUrl = o.optString("sourceUrl", ""),
                publishDate = o.optString("publishDate", ""),
                status = o.optString("status", ""),
                processLevel = o.optString("processLevel", ""),
                triage = o.optString("triage", ""),
                userNotes = o.optString("userNotes", ""),
                noteMarkdown = o.optString("noteMarkdown", "").takeIf { it.isNotBlank() },
                sourceMarkdown = o.optString("sourceMarkdown", "").takeIf { it.isNotBlank() },
                summaryMarkdown = o.optString("summaryMarkdown", "").takeIf { it.isNotBlank() },
                noteTruncated = o.optBoolean("noteTruncated", false),
                sourceTruncated = o.optBoolean("sourceTruncated", false),
                fromCache = true
            )
        }.getOrNull()
    }

    // =========================================================================
    // Omni-Search (Full Vault FTS5 + Chisu + Chat) & Executive Secretary Core
    // =========================================================================

    private fun secretaryBriefCacheFile(): File = File(appContext.filesDir, "secretary_brief_cache.json")

    private fun buildSecretaryMemoryPromptBlock(
        currentUserQuery: String = "",
        recentUserTurns: List<String> = emptyList()
    ): String {
        val brief = _secretaryBriefFlow.value
        val structured = currentStructuredProfileEntries()
        val working = (edgeStore.loadContextCapsule().recentWorkingMemory + chatRepo.getLocalWorkingMemory()).distinct()
        return MemoryPromptComposer.compose(
            MemoryPromptInput(
                currentUserQuery = currentUserQuery,
                recentUserTurns = recentUserTurns,
                profileEntries = structured,
                workingItems = working,
                desktopFocusItems = brief?.desktopFocusItems.orEmpty(),
                openLoops = brief?.openLoops.orEmpty(),
                vaultFocusTitles = brief?.vaultFocusTitles.orEmpty()
            )
        )
    }

    private fun extractAndApplySecretaryCommitments(markdown: String): String {
        val re = Regex("""\[COMMITMENT:([^|\]]+)(?:\|([^\]]*))?\]""")
        val matches = re.findAll(markdown).toList()
        if (matches.isEmpty()) return markdown
        for (m in matches) {
            val title = m.groupValues.getOrNull(1)?.trim().orEmpty()
            val due = m.groupValues.getOrNull(2)?.trim().orEmpty()
            if (title.isNotBlank()) {
                addCommitment(title, due, source = "chat_auto")
            }
        }
        return markdown.replace(re, "").trimEnd()
    }

    fun searchOmniContext(query: String, limit: Int = 14) {
        val q = query.trim()
        if (q.length < 2) {
            _omniSearchHitsFlow.value = emptyList()
            _isOmniSearchingFlow.value = false
            return
        }
        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            _omniSearchHitsFlow.value = emptyList()
            _isOmniSearchingFlow.value = false
            return
        }
        scope.launch {
            _isOmniSearchingFlow.value = true
            try {
                val resp = transportClient.callHostRpc(
                    "memory.search_vault",
                    JSONObject().put("query", q).put("limit", limit),
                    6_000L
                )
                val arr = resp?.optJSONArray("hits")
                val out = ArrayList<OmniSearchHitUi>()
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val h = arr.optJSONObject(i) ?: continue
                        val src = h.optString("source", "vault")
                        if (src == "mobile_chat") continue // local chat FTS already covers mobile threads instantly
                        out.add(
                            OmniSearchHitUi(
                                source = src,
                                title = h.optString("title", "知识库文档"),
                                pathOrRef = h.optString("pathOrRef", ""),
                                snippet = h.optString("snippet", ""),
                                heading = h.optString("heading", ""),
                                category = h.optString("category", if (src == "chisu") "尺素" else "知识库"),
                                articleId = h.optInt("articleId", 0).takeIf { it > 0 },
                                turnId = h.optInt("turnId", 0).takeIf { it > 0 }
                            )
                        )
                    }
                }
                _omniSearchHitsFlow.value = out
            } catch (_: Throwable) {
            } finally {
                _isOmniSearchingFlow.value = false
            }
        }
    }

    fun openVaultDoc(relPath: String) {
        val clean = relPath.trim()
        if (clean.isEmpty() || transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            _isLoadingVaultDocFlow.value = true
            try {
                val resp = transportClient.callHostRpc(
                    "memory.read_vault_doc",
                    JSONObject().put("relPath", clean),
                    10_000L
                )
                if (resp != null && resp.optBoolean("ok", false)) {
                    _activeVaultDocFlow.value = VaultDocPreviewUi(
                        relPath = resp.optString("relPath", clean),
                        title = resp.optString("title", clean.substringAfterLast('/')),
                        category = resp.optString("category", "知识库"),
                        markdown = resp.optString("markdown", ""),
                        truncated = resp.optBoolean("truncated", false)
                    )
                }
            } catch (_: Throwable) {
            } finally {
                _isLoadingVaultDocFlow.value = false
            }
        }
    }

    fun closeVaultDoc() {
        _activeVaultDocFlow.value = null
        _isLoadingVaultDocFlow.value = false
    }

    // =========================================================================
    // Mail Secretary (163/126/QQ Triage, Briefings, Safe Archive & Draft Send)
    // =========================================================================

    fun refreshMailOverview(category: String = "all", query: String = "") {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            _isLoadingMailFlow.value = true
            try {
                val req = JSONObject()
                    .put("category", category)
                    .put("limit", 60)
                if (query.isNotBlank()) req.put("query", query.trim())
                val resp = transportClient.callHostRpc("mail.overview", req, 12_000L)
                if (resp != null && resp.optBoolean("ok", false)) {
                    _mailOverviewFlow.value = MailSecretaryJsonParser.parseOverview(resp)
                }
            } catch (_: Throwable) {
            } finally {
                _isLoadingMailFlow.value = false
            }
        }
    }

    fun syncMailNow(onDone: (Boolean, String) -> Unit = { _, _ -> }) {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            onDone(false, "请先连接 Mac 宿主")
            return
        }
        scope.launch {
            _isSyncingMailFlow.value = true
            try {
                val resp = transportClient.callHostRpc("mail.sync", JSONObject(), 45_000L)
                val ok = resp?.optBoolean("ok", false) == true
                if (ok) {
                    val results = resp?.optJSONArray("results")
                    var inserted = 0
                    if (results != null) {
                        for (i in 0 until results.length()) {
                            inserted += results.optJSONObject(i)?.optInt("inserted", 0) ?: 0
                        }
                    }
                    refreshMailOverview()
                    withContext(Dispatchers.Main) { onDone(true, "同步完成：新增 $inserted 封邮件") }
                } else {
                    withContext(Dispatchers.Main) { onDone(false, "同步未完成，请稍后重试") }
                }
            } catch (e: Throwable) {
                withContext(Dispatchers.Main) { onDone(false, e.message ?: "同步失败") }
            } finally {
                _isSyncingMailFlow.value = false
            }
        }
    }

    fun openMailDetail(mailId: String) {
        if (mailId.isBlank() || transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            _isLoadingMailFlow.value = true
            try {
                val resp = transportClient.callHostRpc("mail.show", JSONObject().put("mailId", mailId), 10_000L)
                val mailObj = resp?.optJSONObject("mail")
                if (mailObj != null) {
                    _selectedMailDetailFlow.value = MailSecretaryJsonParser.parseDetail(mailObj)
                }
            } catch (_: Throwable) {
            } finally {
                _isLoadingMailFlow.value = false
            }
        }
    }

    fun closeMailDetail() {
        _selectedMailDetailFlow.value = null
    }

    fun generateMailBrief(speakTts: Boolean, pushToPhone: Boolean = true, onDone: (Boolean, String) -> Unit = { _, _ -> }) {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            onDone(false, "请先连接 Mac 宿主")
            return
        }
        scope.launch {
            _isSyncingMailFlow.value = true
            try {
                val req = JSONObject()
                    .put("hours", 24)
                    .put("syncFirst", false)
                    .put("pushToPhone", pushToPhone)
                    .put("speakTts", speakTts)
                val resp = transportClient.callHostRpc("mail.brief", req, 35_000L)
                val briefObj = resp?.optJSONObject("brief")
                if (briefObj != null) {
                    val brief = MailSecretaryJsonParser.parseBrief(briefObj)
                    _mailOverviewFlow.value = _mailOverviewFlow.value.copy(latestBrief = brief)
                    withContext(Dispatchers.Main) {
                        onDone(true, if (speakTts) "已生成简报并开启语音播报" else "已生成最新邮件简报")
                    }
                } else {
                    withContext(Dispatchers.Main) { onDone(false, "未能生成简报") }
                }
            } catch (e: Throwable) {
                withContext(Dispatchers.Main) { onDone(false, e.message ?: "生成简报失败") }
            } finally {
                _isSyncingMailFlow.value = false
            }
        }
    }

    fun archiveNoiseMails(mailIds: List<String> = emptyList(), onDone: (Boolean, String) -> Unit = { _, _ -> }) {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            onDone(false, "请先连接 Mac 宿主")
            return
        }
        scope.launch {
            _isSyncingMailFlow.value = true
            try {
                val req = JSONObject().put("dryRun", false)
                if (mailIds.isNotEmpty()) {
                    req.put("mailIds", JSONArray(mailIds))
                }
                val resp = transportClient.callHostRpc("mail.archive_noise", req, 30_000L)
                val count = resp?.optInt("archivedCount", 0) ?: 0
                if (mailIds.isNotEmpty() && _selectedMailDetailFlow.value?.id in mailIds) {
                    _selectedMailDetailFlow.value = null
                }
                refreshMailOverview()
                withContext(Dispatchers.Main) { onDone(true, "已将 $count 封邮件标为已读并移入 OMS-Archive") }
            } catch (e: Throwable) {
                withContext(Dispatchers.Main) { onDone(false, e.message ?: "归档失败") }
            } finally {
                _isSyncingMailFlow.value = false
            }
        }
    }

    fun markMailRead(mailId: String, onDone: (Boolean, String) -> Unit = { _, _ -> }) {
        if (mailId.isBlank() || transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            try {
                transportClient.callHostRpc("mail.mark_read", JSONObject().put("mailId", mailId), 15_000L)
                _selectedMailDetailFlow.value = _selectedMailDetailFlow.value?.let {
                    if (it.id == mailId) it.copy(isReadRemote = true) else it
                }
                refreshMailOverview()
                withContext(Dispatchers.Main) { onDone(true, "已同步标为已读") }
            } catch (e: Throwable) {
                withContext(Dispatchers.Main) { onDone(false, e.message ?: "标已读失败") }
            }
        }
    }

    fun createMailReplyDraft(
        mailId: String,
        instruction: String = "",
        onDone: (MailDraftUi?, String) -> Unit
    ) {
        if (mailId.isBlank() || transportClient.activeTierFlow.value == "DISCONNECTED") {
            onDone(null, "请先连接 Mac 宿主")
            return
        }
        scope.launch {
            _isSyncingMailFlow.value = true
            try {
                val req = JSONObject().put("mailId", mailId)
                if (instruction.isNotBlank()) req.put("instruction", instruction.trim())
                val resp = transportClient.callHostRpc("mail.draft_reply", req, 30_000L)
                val draftObj = resp?.optJSONObject("draft")
                if (draftObj != null) {
                    val draft = MailSecretaryJsonParser.parseDraft(draftObj)
                    refreshMailOverview()
                    withContext(Dispatchers.Main) { onDone(draft, "已生成回复草稿，请审阅后确认发送") }
                } else {
                    withContext(Dispatchers.Main) { onDone(null, "起草失败") }
                }
            } catch (e: Throwable) {
                withContext(Dispatchers.Main) { onDone(null, e.message ?: "起草失败") }
            } finally {
                _isSyncingMailFlow.value = false
            }
        }
    }

    fun sendMailDraft(draftId: String, onDone: (Boolean, String) -> Unit) {
        if (draftId.isBlank() || transportClient.activeTierFlow.value == "DISCONNECTED") {
            onDone(false, "请先连接 Mac 宿主")
            return
        }
        scope.launch {
            _isSyncingMailFlow.value = true
            try {
                val req = JSONObject()
                    .put("draftId", draftId)
                    .put("confirmed", true)
                val resp = transportClient.callHostRpc("mail.send_draft", req, 30_000L)
                val ok = resp?.optBoolean("ok", false) == true
                refreshMailOverview()
                withContext(Dispatchers.Main) {
                    onDone(ok, if (ok) "邮件已正式发送" else "发送失败")
                }
            } catch (e: Throwable) {
                withContext(Dispatchers.Main) { onDone(false, e.message ?: "发送失败") }
            } finally {
                _isSyncingMailFlow.value = false
            }
        }
    }

    fun discardMailDraft(draftId: String, onDone: (Boolean, String) -> Unit = { _, _ -> }) {
        if (draftId.isBlank() || transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            try {
                transportClient.callHostRpc("mail.discard_draft", JSONObject().put("draftId", draftId), 10_000L)
                refreshMailOverview()
                withContext(Dispatchers.Main) { onDone(true, "草稿已丢弃") }
            } catch (e: Throwable) {
                withContext(Dispatchers.Main) { onDone(false, e.message ?: "丢弃失败") }
            }
        }
    }

    fun refreshSecretaryBrief() {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            _isRefreshingBriefFlow.value = true
            try {
                val resp = transportClient.callHostRpc("secretary.brief", JSONObject(), 8_000L)
                val briefObj = resp?.takeIf { it.optBoolean("ok", false) }?.optJSONObject("brief")
                if (briefObj != null) {
                    runCatching { secretaryBriefCacheFile().writeText(briefObj.toString(), Charsets.UTF_8) }
                    _secretaryBriefFlow.value = parseSecretaryBriefJson(briefObj)
                }
            } catch (_: Throwable) {
            } finally {
                _isRefreshingBriefFlow.value = false
            }
        }
    }

    fun addCommitment(title: String, dueHint: String = "", source: String = "mobile") {
        val clean = title.trim()
        if (clean.isEmpty()) return
        val localTemp = SecretaryCommitmentUi(
            id = "local_${System.currentTimeMillis()}",
            title = clean,
            dueHint = dueHint.trim(),
            source = source,
            status = "open",
            createdAtMs = System.currentTimeMillis(),
            updatedAtMs = System.currentTimeMillis()
        )
        _secretaryBriefFlow.value?.let { cur ->
            _secretaryBriefFlow.value = cur.copy(openLoops = listOf(localTemp) + cur.openLoops)
        }
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            runCatching {
                transportClient.callHostRpc(
                    "secretary.commitment.upsert",
                    JSONObject().put("title", clean).put("dueHint", dueHint.trim()).put("source", source),
                    6_000L
                )
                refreshSecretaryBrief()
            }
        }
    }

    fun toggleCommitment(id: String) {
        _secretaryBriefFlow.value?.let { cur ->
            _secretaryBriefFlow.value = cur.copy(openLoops = cur.openLoops.filterNot { it.id == id })
        }
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            runCatching {
                transportClient.callHostRpc("secretary.commitment.toggle", JSONObject().put("id", id), 6_000L)
                refreshSecretaryBrief()
            }
        }
    }

    fun saveSecretaryProfile(items: List<String>) {
        val cleaned = items.map { it.trim() }.filter { it.isNotBlank() }.distinct().take(24)
        _secretaryBriefFlow.value?.let { cur ->
            _secretaryBriefFlow.value = cur.copy(profileItems = cleaned)
        }
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            runCatching {
                val arr = JSONArray()
                cleaned.forEach { arr.put(it) }
                transportClient.callHostRpc("secretary.profile.save", JSONObject().put("items", arr), 6_000L)
                refreshSecretaryBrief()
            }
        }
    }

    fun dismissSecretaryNudge(id: String) {
        _secretaryBriefFlow.value?.let { cur ->
            _secretaryBriefFlow.value = cur.copy(nudges = cur.nudges.filterNot { it.id == id })
        }
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            runCatching {
                transportClient.callHostRpc("secretary.nudge.dismiss", JSONObject().put("id", id), 5_000L)
            }
        }
    }

    private fun loadCachedSecretaryBrief(): SecretaryBriefUi? = runCatching {
        val f = secretaryBriefCacheFile()
        if (!f.exists()) return null
        parseSecretaryBriefJson(JSONObject(f.readText(Charsets.UTF_8)))
    }.getOrNull()

    private fun parseSecretaryBriefJson(o: JSONObject): SecretaryBriefUi {
        val profile = ArrayList<String>()
        o.optJSONArray("profileItems")?.let { arr ->
            for (i in 0 until arr.length()) {
                val s = arr.optString(i, "").trim()
                if (s.isNotBlank()) profile.add(s)
            }
        }
        val loops = ArrayList<SecretaryCommitmentUi>()
        o.optJSONArray("openLoops")?.let { arr ->
            for (i in 0 until arr.length()) {
                val c = arr.optJSONObject(i) ?: continue
                loops.add(
                    SecretaryCommitmentUi(
                        id = c.optString("id", ""),
                        title = c.optString("title", ""),
                        dueHint = c.optString("dueHint", ""),
                        source = c.optString("source", ""),
                        status = c.optString("status", "open"),
                        createdAtMs = c.optLong("createdAtMs", 0L),
                        updatedAtMs = c.optLong("updatedAtMs", 0L)
                    )
                )
            }
        }
        val nudges = ArrayList<SecretaryNudgeUi>()
        o.optJSONArray("nudges")?.let { arr ->
            for (i in 0 until arr.length()) {
                val n = arr.optJSONObject(i) ?: continue
                nudges.add(
                    SecretaryNudgeUi(
                        id = n.optString("id", ""),
                        kind = n.optString("kind", ""),
                        title = n.optString("title", ""),
                        subtitle = n.optString("subtitle", ""),
                        actionLabel = n.optString("actionLabel", "查看"),
                        actionType = n.optString("actionType", "ask_chat"),
                        actionPayload = n.optString("actionPayload", "")
                    )
                )
            }
        }
        val focus = ArrayList<String>()
        o.optJSONArray("vaultFocusTitles")?.let { arr ->
            for (i in 0 until arr.length()) {
                val s = arr.optString(i, "").trim()
                if (s.isNotBlank()) focus.add(s)
            }
        }
        val desktopFocus = ArrayList<String>()
        o.optJSONArray("desktopFocusItems")?.let { arr ->
            for (i in 0 until arr.length()) {
                val s = arr.optString(i, "").trim()
                if (s.isNotBlank()) desktopFocus.add(s)
            }
        }
        val profileEntriesList = ArrayList<LivingMemoryEntryUi>()
        o.optJSONArray("profileEntries")?.let { arr ->
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val parsed = parseLivingEntryJson(item, "profile")
                if (parsed.text.isNotBlank()) profileEntriesList.add(parsed)
            }
        }
        return SecretaryBriefUi(
            greeting = o.optString("greeting", "你好"),
            dateLabel = o.optString("dateLabel", ""),
            headline = o.optString("headline", ""),
            profileItems = profile,
            profileEntries = profileEntriesList,
            desktopFocusItems = desktopFocus,
            openLoops = loops,
            nudges = nudges,
            recentChisuCount = o.optInt("recentChisuCount", 0),
            activeAgentCount = o.optInt("activeAgentCount", 0),
            vaultFocusTitles = focus,
            generatedAtMs = o.optLong("generatedAtMs", 0L)
        )
    }

    // =========================================================================
    // Milestone 3: Mac Heavy-Brain Hub (Codex & Antigravity Monitor / Dispatch / Resume)
    // =========================================================================

    suspend fun loadAgentHistory(
        backend: String,
        query: String,
        offset: Int
    ): Pair<List<RemoteAgentSessionUi>, Int> {
        val normBackend = if (backend == "codex") "codex" else "agy"
        val rpcMethod = if (normBackend == "codex") "agent.codex.history" else "agent.agy.history"
        val ticket = macScope.ticket()
        val result = transportClient.callHostRpcOrThrow(
            rpcMethod,
            JSONObject().put("query", query).put("offset", offset),
            20_000L,
            ticket.macId
        )
        check(accepts(ticket)) { "已切换 Mac，请重新打开历史会话" }
        val rows = result.optJSONArray("sessions") ?: error("历史会话不可用，请确认 Mac 服务已更新")
        val sessions = List(rows.length()) { parseSessionJson(rows.getJSONObject(it)) }
        check(result.getInt("offset") == offset && sessions.all { it.backend == normBackend && it.sessionId.isNotBlank() })
        return sessions to result.getInt("total")
    }

    suspend fun loadAgyHistory(query: String, offset: Int): Pair<List<RemoteAgentSessionUi>, Int> =
        loadAgentHistory("agy", query, offset)

    fun refreshAgentSessions() {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        val ticket = macScope.ticket()
        scope.launch {
            runCatching {
                val resp = transportClient.callHostRpc(
                    "agent.workspace_catalog",
                    JSONObject().put("limit", 96),
                    12_000L, ticket.macId
                ) ?: return@launch
                if (!accepts(ticket)) return@launch
                val activeMacId = ticket.macId
                edgeStore.saveCachedWorkspaceCatalogJson(resp.toString())
                if (activeMacId.isNotBlank()) {
                    runCatching {
                        File(appContext.filesDir, "agent_catalog_${activeMacId}.json").writeText(resp.toString(), Charsets.UTF_8)
                    }
                }
                withContext(Dispatchers.Main.immediate) { if (accepts(ticket)) applyWorkspaceCatalogJson(resp) }
            }
        }
    }

    fun loadCachedCatalogForMac(macId: String) {
        if (macScope.switchTo(macId)) {
            closeChisuArticle()
            catalogGeneration.incrementAndGet()
            _isRefreshingChisuFlow.value = false
            _chisuArticlesFlow.value = emptyList()
            closeSelectedAgentSession()
            _agentSessionsFlow.value = emptyList()
            _agentProjectsFlow.value = emptyList()
        }
        if (macId.isBlank()) return
        chatRepo.bindLegacyPromotions(macId)
        val catalog = File(chisuCacheDir(macId), "catalog.json")
        if (catalog.exists()) runCatching { applyChisuArticlesCatalogJson(JSONObject(catalog.readText()), macId) }
        val file = File(appContext.filesDir, "agent_catalog_${macId}.json")
        if (file.exists()) {
            runCatching { applyWorkspaceCatalogJson(JSONObject(file.readText(Charsets.UTF_8))) }
        } else {
            _agentSessionsFlow.value = emptyList()
            _agentQuotasFlow.value = null
        }
    }

    private fun applyWorkspaceCatalogJson(resp: JSONObject) {
        resp.optJSONArray("projects")?.let { pArr ->
            val pList = ArrayList<RemoteAgentProjectUi>(pArr.length())
            for (i in 0 until pArr.length()) {
                val o = pArr.optJSONObject(i) ?: continue
                pList.add(
                    RemoteAgentProjectUi(
                        projectPath = o.optString("projectPath"),
                        displayName = o.optString("displayName", o.optString("projectPath").substringAfterLast('/')),
                        group = o.optString("group", "项目"),
                        sessionCount = o.optInt("sessionCount", 0),
                        runningCount = o.optInt("runningCount", 0),
                        lastActiveAtMs = o.optLong("lastActiveAtMs", 0L)
                    )
                )
            }
            if (pList.isNotEmpty()) _agentProjectsFlow.value = pList
        }
        resp.optJSONArray("sessions")?.let { sArr ->
            val sList = ArrayList<RemoteAgentSessionUi>(sArr.length())
            for (i in 0 until sArr.length()) {
                val o = sArr.optJSONObject(i) ?: continue
                sList.add(parseSessionJson(o))
            }
            _agentSessionsFlow.value = sList
        }
        resp.optJSONObject("quotas")?.let { qObj ->
            _agentQuotasFlow.value = parseQuotasJson(qObj)
        }
    }

    // =========================================================================
    // v2.1: Proxy Node Selection, Speed Test, Model Matrix & Creative Media
    // =========================================================================

    fun refreshProxyUiState() {
        _proxyRoutingModeFlow.value = proxyManager.router.routing
        _proxyNodesFlow.value = proxyManager.router.getNodesStatusViews()
        _proxySummaryFlow.value = proxyManager.router.describeSelection()
    }

    fun setProxyRoutingPolicy(mode: String, pinnedNodeKey: String? = proxyManager.router.pinnedNodeKey) {
        proxyManager.setRoutingPolicyAndEvict(mode, pinnedNodeKey)
        edgeStore.saveProxyUserPolicy(mode, pinnedNodeKey)
        vibrateTick()
        refreshProxyUiState()
    }

    suspend fun runFullProxySpeedTest(): List<ProxyNodeStatusView> {
        val updated = proxyManager.runFullSpeedTest(concurrency = 14, timeoutMs = 4000)
        _proxyNodesFlow.value = updated
        _proxySummaryFlow.value = proxyManager.router.describeSelection()
        vibrateConfirm()
        return updated
    }

    suspend fun probeSingleProxyNode(nodeKey: String): Long? {
        val ms = proxyManager.probeSingleNodeByKey(nodeKey, timeoutMs = 4000)
        refreshProxyUiState()
        return ms
    }

    suspend fun probeAiConnectivity(): AiConnectivityReport {
        val cfg = llmEngine.runtimeConfig
        val rep = proxyManager.probeAiEndpointsConnectivity(
            openAiApiKey = cfg.openai?.apiKey.orEmpty(),
            openAiBaseUrl = cfg.openai?.baseUrl ?: "https://api.openai.com/v1",
            geminiApiKey = cfg.gemini?.apiKey.orEmpty(),
            geminiBaseUrl = cfg.gemini?.baseUrl ?: "https://generativelanguage.googleapis.com/v1beta"
        )
        _aiConnectivityFlow.value = rep
        refreshProxyUiState()
        vibrateConfirm()
        return rep
    }

    suspend fun refreshProxySubscriptionsFromUrls(): Int = withContext(Dispatchers.IO) {
        val (_, urls, _) = edgeStore.loadProxyBootstrapConfig()
        if (urls.isEmpty()) {
            // If phone has no subscription URLs yet, request fresh sync from Mac if connected
            if (transportClient.activeTierFlow.value != "DISCONNECTED") {
                transportClient.callHostRpc("edge.requestSync", JSONObject(), 12_000L)
                delay(800L)
            }
        }
        val (_, latestUrls, _) = edgeStore.loadProxyBootstrapConfig()
        val count = if (latestUrls.isNotEmpty()) proxyManager.refreshFromSubscriptionUrls(latestUrls) else 0
        if (count > 0) {
            proxyManager.runFullSpeedTest(concurrency = 12, timeoutMs = 4000)
        }
        refreshProxyUiState()
        proxyManager.router.allNodesSnapshot().size
    }

    fun reloadModelRoleSelectionsFromStore() {
        val routes = edgeStore.loadModelRoleRoutes()
        _roleRoutesFlow.value = routes
        val primaries = routes.mapValues { it.value.primary }
        _roleSelectionsFlow.value = primaries
        llmEngine.roleRoutes = routes
        llmEngine.roleOverrides = primaries
    }

    fun setModelRoleSelection(category: ModelRoleCategory, selectionKey: String) {
        setModelRolePrimary(category, selectionKey)
    }

    fun setModelRolePrimary(category: ModelRoleCategory, selectionKey: String) {
        val updated = _roleRoutesFlow.value.toMutableMap()
        val prev = updated[category] ?: category.defaultRoute()
        val adjustedFallback = when {
            prev.fallback != null && prev.fallback != selectionKey -> prev.fallback
            prev.primary != selectionKey -> prev.primary
            else -> category.defaultFallback?.takeIf { it != selectionKey }
        }
        updated[category] = ModelRoleRoute(primary = selectionKey, fallback = adjustedFallback)
        persistRoleRoutes(updated)
        vibrateTick()
    }

    fun setModelRoleFallback(category: ModelRoleCategory, fallbackKey: String?) {
        val updated = _roleRoutesFlow.value.toMutableMap()
        val prev = updated[category] ?: category.defaultRoute()
        val cleanFb = fallbackKey?.trim()?.takeIf { it.isNotEmpty() && it != prev.primary }
        updated[category] = prev.copy(fallback = cleanFb)
        persistRoleRoutes(updated)
        vibrateTick()
    }

    private fun persistRoleRoutes(routes: Map<ModelRoleCategory, ModelRoleRoute>) {
        _roleRoutesFlow.value = routes
        val primaries = routes.mapValues { it.value.primary }
        _roleSelectionsFlow.value = primaries
        edgeStore.saveModelRoleRoutes(routes)
        llmEngine.roleRoutes = routes
        llmEngine.roleOverrides = primaries
    }

    fun onProviderQuotaChanged(snapshot: ProviderQuotaSnapshot) {
        _providerQuotaFlow.value = snapshot
    }

    fun isProviderInQuotaCooldown(providerId: String): Boolean =
        llmEngine.quotaTracker.isInCooldown(providerId)

    fun remainingProviderCooldownMs(providerId: String): Long =
        llmEngine.quotaTracker.remainingCooldownMs(providerId)

    fun setProviderBillingResetDay(providerId: String, dayOfMonth: Int?) {
        llmEngine.quotaTracker.setBillingResetDay(providerId, dayOfMonth)
        _providerQuotaFlow.value = llmEngine.quotaTracker.snapshot()
        vibrateTick()
    }

    fun resetProviderQuotaHealth(providerId: String? = null) {
        if (providerId.isNullOrBlank()) {
            llmEngine.quotaTracker.resetAll()
        } else {
            llmEngine.quotaTracker.resetProvider(providerId)
        }
        _providerQuotaFlow.value = llmEngine.quotaTracker.snapshot()
        vibrateConfirm()
    }

    suspend fun refreshLiveProviderModels(): ModelCatalogRefreshResult {
        val res = ModelCatalogRegistry.refreshLiveProviderCatalog(
            httpClient = proxyManager.getOrCreateOkHttpClient(connectTimeoutSec = 12, readTimeoutSec = 20),
            config = llmEngine.runtimeConfig
        )
        _modelCatalogFlow.value = res.items
        _modelRefreshedAtFlow.value = res.refreshedAtMs
        edgeStore.saveCachedModelCatalog(res.items, res.refreshedAtMs)
        // Refresh proxy UI state in case AiGeoBlockFailoverInterceptor flagged & bypassed a geo-blocked node!
        refreshProxyUiState()
        vibrateConfirm()
        return res
    }

    fun launchMvStoryboardFromSong(
        threadId: String,
        song: SongProjectSpec,
        audioPath: String
    ) {
        val targetThread = threadId.ifBlank {
            chatRepo.activeThreadIdFlow.value.ifBlank {
                chatRepo.createNewThread(incognito = false).threadId
            }
        }
        val mvSpec = studioPlanner.convertSongToMvSpec(song, audioPath)
        val cardId = "mvcard_${OmsFrameProtocol.generateUuidV7().takeLast(8)}"
        chatRepo.upsertMessage(
            ChatMessageModel(
                messageId = "msg_${OmsFrameProtocol.generateUuidV7().takeLast(12)}",
                threadId = targetThread,
                role = "assistant",
                content = "🎬 已为单曲 **《${song.title}》** 自动生成 **${mvSpec.shots.size} 镜官方 MV 企划卡**，并绑定原声曲目与专辑视觉锚点。可微调任意镜头，或点击下方 **⚡ 一键全自动成片**。",
                richCards = listOf(
                    AssistantRichCardModel(
                        cardId = cardId,
                        kind = "studio_video",
                        title = mvSpec.title,
                        subtitle = "已绑定单曲原声与封面视觉锚点",
                        status = "blueprint",
                        extra = mvSpec.toJson()
                    )
                ),
                toolBadges = listOf("已生成歌曲专属 MV 分镜"),
                status = "DONE",
                createdAtMs = System.currentTimeMillis()
            ),
            autoTitleFromFirstUserTurn = false
        )
        vibrateConfirm()
        flushPendingSyncToMac()
    }

    fun sendCreativeTurn(category: ModelRoleCategory, prompt: String) {
        val trimmed = prompt.trim()
        if (trimmed.isEmpty()) return
        val threadId = chatRepo.activeThreadIdFlow.value.ifBlank {
            chatRepo.createNewThread(incognito = false).threadId
        }
        val now = System.currentTimeMillis()
        val badge = when (category) {
            ModelRoleCategory.IMAGE_GENERATION -> "🎨 图片创作"
            ModelRoleCategory.VIDEO_GENERATION -> "🎬 视频工坊"
            ModelRoleCategory.MUSIC_GENERATION -> "🎵 音乐工坊"
            else -> "✨ 创作"
        }
        chatRepo.upsertMessage(
            ChatMessageModel(
                messageId = "msg_${OmsFrameProtocol.generateUuidV7().takeLast(12)}",
                threadId = threadId,
                role = "user",
                content = "$badge：$trimmed",
                createdAtMs = now
            )
        )
        val assistantMsgId = "msg_${OmsFrameProtocol.generateUuidV7().takeLast(12)}"
        activeTurnJob?.cancel()
        activeTurnJob = scope.launch {
            _streamingFlow.value = StreamingTurnState(
                isStreaming = true,
                threadId = threadId,
                messageId = assistantMsgId,
                startedAtMs = now,
                statusHint = when (category) {
                    ModelRoleCategory.VIDEO_GENERATION -> "🎬 AI 导演正在拆解多镜分镜与设定角色一致性…"
                    ModelRoleCategory.MUSIC_GENERATION -> "🎵 AI 制作人正在编排分段歌词与曲风配器…"
                    else -> "$badge 生成中…"
                }
            )
            try {
                when (category) {
                    ModelRoleCategory.VIDEO_GENERATION -> {
                        val spec = studioPlanner.planVideoStoryboard(trimmed)
                        val cardId = "vidcard_${OmsFrameProtocol.generateUuidV7().takeLast(8)}"
                        chatRepo.upsertMessage(
                            ChatMessageModel(
                                messageId = assistantMsgId,
                                threadId = threadId,
                                role = "assistant",
                                content = "🎬 已为你生成 **《${spec.title}》** 的 **${spec.shots.size} 镜导演企划卡**（总长约 ${spec.totalPlannedDurationSec} 秒，已锁定角色一致性与画风）。\n可展开逐镜微调画幅/转场/字幕，或直接点击 **⚡ 一键全自动成片**。",
                                richCards = listOf(
                                    AssistantRichCardModel(
                                        cardId = cardId,
                                        kind = "studio_video",
                                        title = spec.title,
                                        subtitle = "${spec.shots.size} 镜 · 共 ${spec.totalPlannedDurationSec}s",
                                        status = "blueprint",
                                        extra = spec.toJson()
                                    )
                                ),
                                toolBadges = listOf("已编排分镜 (${spec.shots.size}镜)"),
                                status = "DONE",
                                createdAtMs = System.currentTimeMillis()
                            ),
                            autoTitleFromFirstUserTurn = false
                        )
                    }

                    ModelRoleCategory.MUSIC_GENERATION -> {
                        val spec = studioPlanner.planSongProject(trimmed)
                        val cardId = "songcard_${OmsFrameProtocol.generateUuidV7().takeLast(8)}"
                        chatRepo.upsertMessage(
                            ChatMessageModel(
                                messageId = assistantMsgId,
                                threadId = threadId,
                                role = "assistant",
                                content = "🎵 已为你完成原创单曲 **《${spec.title}》** 的词曲制作企划（${spec.bpm} BPM · ${spec.vocalProfile}）。\n可随时改词或切换曲风标签，点击 **⚡ 一键进棚录制** 将同步生成双演绎版本（Take A / B）与黑胶专辑封面，录完支持一键拍 MV。",
                                richCards = listOf(
                                    AssistantRichCardModel(
                                        cardId = cardId,
                                        kind = "studio_song",
                                        title = spec.title,
                                        subtitle = "${spec.bpm} BPM · ${spec.vocalProfile}",
                                        status = "blueprint",
                                        extra = spec.toJson()
                                    )
                                ),
                                toolBadges = listOf("已编排词曲 (${spec.bpm} BPM)"),
                                status = "DONE",
                                createdAtMs = System.currentTimeMillis()
                            ),
                            autoTitleFromFirstUserTurn = false
                        )
                    }

                    else -> {
                        val res = creativeEngine.generateCreativeMedia(category, trimmed)
                        val ext = when {
                            res.mimeType.contains("jpeg") -> "jpg"
                            res.mimeType.contains("png") -> "png"
                            res.mimeType.contains("mp4") || res.mediaKind == "video" -> "mp4"
                            res.mimeType.contains("wav") -> "wav"
                            res.mediaKind == "music" -> "mp3"
                            else -> "bin"
                        }
                        val outDir = File(appContext.filesDir, "creative_media").apply { mkdirs() }
                        val outFile = File(outDir, "gen_${System.currentTimeMillis()}.$ext")
                        outFile.writeBytes(res.bytes)

                        val summaryMd = buildString {
                            appendLine("✅ **$badge 已生成**（模型：`${res.modelUsed}`）")
                            if (res.caption.isNotBlank()) {
                                appendLine()
                                appendLine(res.caption)
                            }
                            appendLine()
                            appendLine("📁 本地文件：`${outFile.name}` (${res.bytes.size / 1024} KB)")
                        }
                        chatRepo.upsertMessage(
                            ChatMessageModel(
                                messageId = assistantMsgId,
                                threadId = threadId,
                                role = "assistant",
                                content = summaryMd,
                                modelUsed = res.modelUsed,
                                imageLocalPath = outFile.absolutePath,
                                status = "DONE",
                                createdAtMs = System.currentTimeMillis()
                            ),
                            autoTitleFromFirstUserTurn = false
                        )
                    }
                }
                vibrateConfirm()
                flushPendingSyncToMac()
            } catch (e: Throwable) {
                chatRepo.upsertMessage(
                    ChatMessageModel(
                        messageId = assistantMsgId,
                        threadId = threadId,
                        role = "assistant",
                        content = "⚠️ $badge 未完成：${e.message}",
                        status = "ERROR",
                        createdAtMs = System.currentTimeMillis()
                    ),
                    autoTitleFromFirstUserTurn = false
                )
            } finally {
                _streamingFlow.value = StreamingTurnState()
            }
        }
    }

    fun selectAndLoadAgentSession(session: RemoteAgentSessionUi, preserveExistingStepsWhileLoading: Boolean = false) {
        val ticket = macScope.ticket()
        val generation = agentDetailGeneration.incrementAndGet()
        _isLoadingAgentDetailFlow.value = false
        _selectedAgentSessionFlow.value = session
        if (!preserveExistingStepsWhileLoading) {
            _selectedAgentStepsFlow.value = emptyList()
        }
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        _isLoadingAgentDetailFlow.value = true
        scope.launch {
            try {
                val resp = transportClient.callHostRpc(
                    "agent.session.detail",
                    JSONObject().put("backend", session.backend).put("sessionId", session.sessionId),
                    15_000L, ticket.macId
                )
                if (!accepts(ticket) || generation != agentDetailGeneration.get()) return@launch
                resp?.optJSONObject("session")?.let { parsedSess ->
                    val detail = parseSessionJson(parsedSess)
                    if (detail.backend != session.backend) return@launch
                    _selectedAgentSessionFlow.value = detail.copy(canContinue = session.canContinue && detail.canContinue)
                }
                val stepsArr = resp?.optJSONArray("steps")
                if (stepsArr != null) {
                    val steps = ArrayList<RemoteAgentStepUi>(stepsArr.length())
                    for (i in 0 until stepsArr.length()) {
                        val s = stepsArr.optJSONObject(i) ?: continue
                        steps.add(parseStepJson(s))
                    }
                    if (steps.isNotEmpty() || !preserveExistingStepsWhileLoading) {
                        _selectedAgentStepsFlow.value = steps
                    }
                }
            } catch (_: Throwable) {
            } finally {
                if (generation == agentDetailGeneration.get()) _isLoadingAgentDetailFlow.value = false
            }
        }
    }

    fun closeSelectedAgentSession() {
        agentDetailGeneration.incrementAndGet()
        _selectedAgentSessionFlow.value = null
        _selectedAgentStepsFlow.value = emptyList()
        _isLoadingAgentDetailFlow.value = false
    }

    suspend fun startRemoteAgentSession(
        backend: String,
        prompt: String,
        workspacePath: String = "",
        titleHint: String = ""
    ): RemoteAgentSessionUi? = withContext(Dispatchers.IO) {
        val req = JSONObject().apply {
            put("clientRequestId", OmsFrameProtocol.generateUuidV7())
            put("backend", backend)
            put("prompt", prompt)
            if (workspacePath.isNotBlank()) put("workspacePath", workspacePath.trim())
            if (titleHint.isNotBlank()) put("titleHint", titleHint.trim())
        }
        val ticket = macScope.ticket()
        val resp = transportClient.callHostRpcOrThrow("agent.session.start", req, 25_000L, ticket.macId)
        check(accepts(ticket)) { "已切换 Mac，请检查原电脑上的任务状态" }
        val sObj = resp.optJSONObject("session")
            ?: error(resp.optJSONObject("error")?.optString("message") ?: "未收到派单回执，请先核对任务状态")
        val created = parseSessionJson(sObj)
        vibrateConfirm()
        refreshAgentSessions()
        selectAndLoadAgentSession(created)
        created
    }

    suspend fun continueRemoteAgentSession(
        backend: String,
        sessionId: String,
        prompt: String,
        workspacePath: String = ""
    ): RemoteAgentSessionUi? = withContext(Dispatchers.IO) {
        val req = JSONObject().apply {
            put("clientRequestId", OmsFrameProtocol.generateUuidV7())
            put("backend", backend)
            put("sessionId", sessionId)
            put("prompt", prompt)
            if (workspacePath.isNotBlank()) put("workspacePath", workspacePath.trim())
        }
        val ticket = macScope.ticket()
        val resp = transportClient.callHostRpcOrThrow("agent.session.continue", req, 25_000L, ticket.macId)
        check(accepts(ticket)) { "已切换 Mac，请检查原电脑上的任务状态" }
        val sObj = resp.optJSONObject("session")
            ?: error(resp.optJSONObject("error")?.optString("message") ?: "未收到接续回执，请先核对原会话")
        val resumed = parseSessionJson(sObj)
        vibrateConfirm()
        refreshAgentSessions()
        selectAndLoadAgentSession(resumed)
        resumed
    }

    fun cancelRemoteAgentSession(backend: String, sessionId: String) {
        scope.launch {
            runCatching {
                transportClient.callHostRpc(
                    "agent.session.cancel",
                    JSONObject().put("backend", backend).put("sessionId", sessionId),
                    5000L
                )
                refreshAgentSessions()
            }
        }
    }

    suspend fun fetchAgentWorkspaceDiff(session: RemoteAgentSessionUi): AgentWorkspaceDiffUi? =
        withContext(Dispatchers.IO) {
            val req = JSONObject().apply {
                put("backend", session.backend)
                put("sessionId", session.sessionId)
                if (session.workspacePath.isNotBlank()) put("workspacePath", session.workspacePath)
            }
            val resp = transportClient.callHostRpc("agent.session.diff", req, 12_000L) ?: return@withContext null
            val diffObj = resp.optJSONObject("diff") ?: return@withContext null
            val filesArr = diffObj.optJSONArray("files")
            val files = ArrayList<AgentWorkspaceFileDiffUi>(filesArr?.length() ?: 0)
            if (filesArr != null) {
                for (i in 0 until filesArr.length()) {
                    val f = filesArr.optJSONObject(i) ?: continue
                    files.add(
                        AgentWorkspaceFileDiffUi(
                            path = f.optString("path"),
                            status = f.optString("status", "M"),
                            additions = f.optInt("additions", 0),
                            deletions = f.optInt("deletions", 0),
                            patchExcerpt = f.optString("patchExcerpt", "")
                        )
                    )
                }
            }
            AgentWorkspaceDiffUi(
                isGitRepo = diffObj.optBoolean("isGitRepo", false),
                branch = diffObj.optString("branch", ""),
                totalFiles = diffObj.optInt("totalFiles", files.size),
                totalAdditions = diffObj.optInt("totalAdditions", 0),
                totalDeletions = diffObj.optInt("totalDeletions", 0),
                truncated = diffObj.optBoolean("truncated", false),
                files = files
            )
        }

    fun requestOpenThread(threadId: String) {
        val clean = threadId.trim()
        if (clean.isEmpty()) return
        if (clean == ChatMemoryRepository.PROACTIVE_SECRETARY_THREAD_ID) {
            chatRepo.ensureProactiveSecretaryThread()
        }
        chatRepo.selectThread(clean)
        _pendingOpenThreadIdFlow.value = clean
    }

    fun consumePendingOpenThread() {
        _pendingOpenThreadIdFlow.value = null
    }

    fun openProactiveSecretaryDesk(): String {
        val thr = chatRepo.ensureProactiveSecretaryThread()
        chatRepo.selectThread(thr.threadId)
        return thr.threadId
    }

    fun consumeLiveVoiceInitialContext(): String? {
        val v = _liveVoiceInitialContextFlow.value
        _liveVoiceInitialContextFlow.value = null
        return v
    }

    fun setLiveVoiceInitialContext(contextPrompt: String) {
        _liveVoiceInitialContextFlow.value = contextPrompt.trim().take(600).ifBlank { null }
    }

    fun refreshProactiveConfig() {
        scope.launch(Dispatchers.IO) {
            if (transportClient.activeTierFlow.value == "DISCONNECTED") return@launch
            _isSyncingProactiveConfigFlow.value = true
            try {
                // If user edited settings while offline, push local changes to Mac first
                if (proactiveConfigStore.isPendingSync()) {
                    val localCfg = _proactiveConfigFlow.value
                    val pushResp = runCatching {
                        transportClient.callHostRpc(
                            "chief.proactive.update_config",
                            JSONObject().put("config", localCfg.toJson()),
                            10_000L
                        )
                    }.getOrNull()
                    if (pushResp?.optBoolean("ok", false) == true) {
                        proactiveConfigStore.markSynced()
                    }
                }
                val resp = runCatching {
                    transportClient.callHostRpc("chief.proactive.get_config", JSONObject(), 10_000L)
                }.getOrNull()
                if (resp?.optBoolean("ok", false) == true) {
                    val remoteCfg = ProactiveChiefConfigUi.fromJson(resp.optJSONObject("config"))
                    _proactiveConfigFlow.value = remoteCfg
                    proactiveConfigStore.save(remoteCfg, pendingSync = false)
                    val driveSummary = resp.optJSONObject("status")?.optJSONObject("driveSummary")
                    if (driveSummary != null) {
                        val ok = driveSummary.optBoolean("ok", false)
                        val docs = driveSummary.optInt("totalDocs", 0)
                        val papers = driveSummary.optInt("totalIndexPapers", 0)
                        val roots = driveSummary.optJSONArray("rootPaths")
                        val rootName = roots?.optString(0, "")?.substringAfterLast('/').orEmpty()
                        _proactiveDriveInfoFlow.value = if (ok) {
                            "已挂载「${rootName.ifBlank { "Google Drive" }}」· $docs 份文档 / $papers 篇索引论文"
                        } else {
                            "未检测到 Mac 本地 Google Drive 同步目录"
                        }
                    }
                }
                val schedResp = runCatching {
                    transportClient.callHostRpc("chief.schedules.list", JSONObject(), 10_000L)
                }.getOrNull()
                if (schedResp?.optBoolean("ok", false) == true) {
                    _personalSchedulesFlow.value = PersonalScheduleUi.listFromJsonArray(schedResp.optJSONArray("items"))
                }
                val wfResp = runCatching {
                    transportClient.callHostRpc("chief.workflow.list", JSONObject(), 10_000L)
                }.getOrNull()
                if (wfResp?.optBoolean("ok", false) == true) {
                    _workflowsFlow.value = DurableWorkflowUi.listFromJsonArray(wfResp.optJSONArray("workflows"))
                    _workflowRoutinesFlow.value = WorkflowRoutineUi.listFromJsonArray(wfResp.optJSONArray("routines"))
                }
            } finally {
                _isSyncingProactiveConfigFlow.value = false
            }
        }
    }

    fun refreshWorkflows() {
        scope.launch(Dispatchers.IO) {
            if (transportClient.activeTierFlow.value == "DISCONNECTED") return@launch
            val resp = runCatching {
                transportClient.callHostRpc("chief.workflow.list", JSONObject(), 10_000L)
            }.getOrNull()
            if (resp?.optBoolean("ok", false) == true) {
                _workflowsFlow.value = DurableWorkflowUi.listFromJsonArray(resp.optJSONArray("workflows"))
                _workflowRoutinesFlow.value = WorkflowRoutineUi.listFromJsonArray(resp.optJSONArray("routines"))
            }
        }
    }

    fun refreshChiefAuditSummary(windowHours: Int = 24) {
        scope.launch(Dispatchers.IO) {
            if (transportClient.activeTierFlow.value == "DISCONNECTED") return@launch
            val resp = runCatching {
                transportClient.callHostRpc(
                    "chief.audit.summary",
                    JSONObject().put("windowHours", windowHours).put("recentLimit", 30),
                    10_000L
                )
            }.getOrNull()
            if (resp?.optBoolean("ok", false) == true) {
                _chiefAuditSummaryFlow.value = ChiefAuditSummaryUi.fromJson(resp.optJSONObject("summary"))
            }
        }
    }

    fun refreshChiefHubOverview(windowHours: Int = 24) {
        scope.launch(Dispatchers.IO) {
            if (transportClient.activeTierFlow.value == "DISCONNECTED") return@launch
            _isRefreshingChiefHubFlow.value = true
            try {
                val wfResp = runCatching {
                    transportClient.callHostRpc("chief.workflow.list", JSONObject(), 10_000L)
                }.getOrNull()
                if (wfResp?.optBoolean("ok", false) == true) {
                    _workflowsFlow.value = DurableWorkflowUi.listFromJsonArray(wfResp.optJSONArray("workflows"))
                    _workflowRoutinesFlow.value = WorkflowRoutineUi.listFromJsonArray(wfResp.optJSONArray("routines"))
                }
                val schedResp = runCatching {
                    transportClient.callHostRpc("chief.schedules.list", JSONObject(), 10_000L)
                }.getOrNull()
                if (schedResp?.optBoolean("ok", false) == true) {
                    _personalSchedulesFlow.value = PersonalScheduleUi.listFromJsonArray(schedResp.optJSONArray("items"))
                }
                val auditResp = runCatching {
                    transportClient.callHostRpc(
                        "chief.audit.summary",
                        JSONObject().put("windowHours", windowHours).put("recentLimit", 30),
                        10_000L
                    )
                }.getOrNull()
                if (auditResp?.optBoolean("ok", false) == true) {
                    _chiefAuditSummaryFlow.value = ChiefAuditSummaryUi.fromJson(auditResp.optJSONObject("summary"))
                }
                refreshMemoryCenter()
            } finally {
                _isRefreshingChiefHubFlow.value = false
            }
        }
    }

    fun runHeartbeatPatrolFromHub() {
        scope.launch(Dispatchers.IO) {
            if (transportClient.activeTierFlow.value == "DISCONNECTED") {
                withContext(Dispatchers.Main) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        "Mac 当前未连接，无法执行巡检",
                        com.oms.client.ui.theme.OmsToastKind.WARNING
                    )
                }
                return@launch
            }
            val res = executeChiefToolOnMac("chief_heartbeat_run", mapOf("emitCard" to true, "force" to true))
            val summary = res.optString("spokenSummary", "巡检已完成")
            withContext(Dispatchers.Main) {
                com.oms.client.ui.theme.OmsFeedbackController.show(
                    summary.take(68),
                    if (res.optBoolean("ok", false)) com.oms.client.ui.theme.OmsToastKind.SUCCESS
                    else com.oms.client.ui.theme.OmsToastKind.WARNING
                )
            }
            refreshChiefAuditSummary()
        }
    }

    fun performWorkflowAction(
        action: String,
        workflowId: String? = null,
        routineId: String? = null,
        routineName: String? = null
    ) {
        scope.launch(Dispatchers.IO) {
            if (transportClient.activeTierFlow.value == "DISCONNECTED") {
                withContext(Dispatchers.Main) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        "Mac 当前未连接，无法操作工作流",
                        com.oms.client.ui.theme.OmsToastKind.WARNING
                    )
                }
                return@launch
            }
            val payload = JSONObject().put("action", action)
            if (!workflowId.isNullOrBlank()) payload.put("workflowId", workflowId)
            if (!routineId.isNullOrBlank()) payload.put("routineId", routineId)
            if (!routineName.isNullOrBlank()) payload.put("routineName", routineName)
            val resp = runCatching {
                transportClient.callHostRpc("chief.workflow.action", payload, 25_000L)
            }.getOrNull()
            if (resp?.optBoolean("ok", false) == true) {
                _workflowsFlow.value = DurableWorkflowUi.listFromJsonArray(resp.optJSONArray("workflows"))
                _workflowRoutinesFlow.value = WorkflowRoutineUi.listFromJsonArray(resp.optJSONArray("routines"))
                val summary = resp.optString("spokenSummary", "工作流状态已更新")
                withContext(Dispatchers.Main) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        summary.take(68),
                        com.oms.client.ui.theme.OmsToastKind.SUCCESS
                    )
                }
            }
        }
    }

    fun refreshPersonalSchedules() {
        scope.launch(Dispatchers.IO) {
            if (transportClient.activeTierFlow.value == "DISCONNECTED") return@launch
            val resp = runCatching {
                transportClient.callHostRpc("chief.schedules.list", JSONObject(), 10_000L)
            }.getOrNull()
            if (resp?.optBoolean("ok", false) == true) {
                _personalSchedulesFlow.value = PersonalScheduleUi.listFromJsonArray(resp.optJSONArray("items"))
            }
        }
    }

    fun togglePersonalScheduleEnabled(scheduleId: String, enabled: Boolean) {
        scope.launch(Dispatchers.IO) {
            if (transportClient.activeTierFlow.value == "DISCONNECTED") {
                withContext(Dispatchers.Main) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        "Mac 当前未连接，无法修改定时任务",
                        com.oms.client.ui.theme.OmsToastKind.WARNING
                    )
                }
                return@launch
            }
            val resp = runCatching {
                transportClient.callHostRpc(
                    "chief.schedules.upsert",
                    JSONObject().put("id", scheduleId).put("enabled", enabled),
                    10_000L
                )
            }.getOrNull()
            if (resp?.optBoolean("ok", false) == true) {
                _personalSchedulesFlow.value = PersonalScheduleUi.listFromJsonArray(resp.optJSONArray("items"))
                withContext(Dispatchers.Main) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        if (enabled) "已恢复该定时任务" else "已暂停该定时任务",
                        com.oms.client.ui.theme.OmsToastKind.SUCCESS
                    )
                }
            }
        }
    }

    fun deletePersonalSchedule(scheduleId: String) {
        scope.launch(Dispatchers.IO) {
            if (transportClient.activeTierFlow.value == "DISCONNECTED") return@launch
            val resp = runCatching {
                transportClient.callHostRpc(
                    "chief.schedules.delete",
                    JSONObject().put("id", scheduleId),
                    10_000L
                )
            }.getOrNull()
            if (resp?.optBoolean("ok", false) == true) {
                _personalSchedulesFlow.value = PersonalScheduleUi.listFromJsonArray(resp.optJSONArray("items"))
                withContext(Dispatchers.Main) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        "已删除定时任务",
                        com.oms.client.ui.theme.OmsToastKind.SUCCESS
                    )
                }
            }
        }
    }

    fun runPersonalScheduleNow(scheduleId: String) {
        scope.launch(Dispatchers.IO) {
            if (transportClient.activeTierFlow.value == "DISCONNECTED") {
                withContext(Dispatchers.Main) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        "Mac 当前未连接，无法立即触发任务",
                        com.oms.client.ui.theme.OmsToastKind.WARNING
                    )
                }
                return@launch
            }
            val resp = runCatching {
                transportClient.callHostRpc(
                    "chief.schedules.run_now",
                    JSONObject().put("id", scheduleId),
                    20_000L
                )
            }.getOrNull()
            if (resp?.optBoolean("ok", false) == true) {
                _personalSchedulesFlow.value = PersonalScheduleUi.listFromJsonArray(resp.optJSONArray("items"))
                val summary = resp.optString("summary", "已立即执行")
                withContext(Dispatchers.Main) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        summary.take(64),
                        com.oms.client.ui.theme.OmsToastKind.SUCCESS
                    )
                }
            } else {
                withContext(Dispatchers.Main) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        "立即执行失败，请检查 Mac 端连接",
                        com.oms.client.ui.theme.OmsToastKind.WARNING
                    )
                }
            }
        }
    }

    fun updateProactiveConfig(updated: ProactiveChiefConfigUi) {
        _proactiveConfigFlow.value = updated
        val macOnline = transportClient.activeTierFlow.value != "DISCONNECTED"
        proactiveConfigStore.save(updated, pendingSync = !macOnline)
        if (!macOnline) {
            com.oms.client.ui.theme.OmsFeedbackController.show(
                "已保存本地设置，连上 Mac 后自动同步",
                com.oms.client.ui.theme.OmsToastKind.INFO
            )
            return
        }
        scope.launch(Dispatchers.IO) {
            _isSyncingProactiveConfigFlow.value = true
            try {
                val resp = runCatching {
                    transportClient.callHostRpc(
                        "chief.proactive.update_config",
                        JSONObject().put("config", updated.toJson()),
                        10_000L
                    )
                }.getOrNull()
                if (resp?.optBoolean("ok", false) == true) {
                    val confirmed = ProactiveChiefConfigUi.fromJson(resp.optJSONObject("config"))
                    _proactiveConfigFlow.value = confirmed
                    proactiveConfigStore.save(confirmed, pendingSync = false)
                    withContext(Dispatchers.Main) {
                        com.oms.client.ui.theme.OmsFeedbackController.show(
                            "主动参谋设置已同步至 Mac",
                            com.oms.client.ui.theme.OmsToastKind.SUCCESS
                        )
                    }
                } else {
                    proactiveConfigStore.save(updated, pendingSync = true)
                    withContext(Dispatchers.Main) {
                        com.oms.client.ui.theme.OmsFeedbackController.show(
                            "Mac 暂未响应，设置将在重连后同步",
                            com.oms.client.ui.theme.OmsToastKind.WARNING
                        )
                    }
                }
            } finally {
                _isSyncingProactiveConfigFlow.value = false
            }
        }
    }

    fun triggerProactiveTestCard(kind: String) {
        scope.launch(Dispatchers.IO) {
            if (transportClient.activeTierFlow.value == "DISCONNECTED") {
                withContext(Dispatchers.Main) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        "Mac 当前未连接，无法触发实时测试推送",
                        com.oms.client.ui.theme.OmsToastKind.WARNING
                    )
                }
                return@launch
            }
            val resp = runCatching {
                transportClient.callHostRpc(
                    "chief.proactive.test",
                    JSONObject().put("kind", kind),
                    25_000L
                )
            }.getOrNull()
            withContext(Dispatchers.Main) {
                if (resp?.optBoolean("ok", false) == true) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        "已触发测试卡片，请查看「随行助理」对话",
                        com.oms.client.ui.theme.OmsToastKind.SUCCESS
                    )
                } else {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        "测试推送触发失败，请确认 Mac daemon 已更新运行",
                        com.oms.client.ui.theme.OmsToastKind.WARNING
                    )
                }
            }
        }
    }

    fun onIncomingProactiveCard(raw: JSONObject): Boolean {
        val payload = ProactiveChiefParser.parsePayload(raw) ?: return false
        if (!proactiveDedupeStore.markIfNew(payload.cardId)) {
            return false
        }
        val thread = chatRepo.ensureProactiveSecretaryThread()
        val richCard = payload.toRichCardModel()
        val msg = ChatMessageModel(
            messageId = "pro_${OmsFrameProtocol.generateUuidV7().takeLast(12)}",
            threadId = thread.threadId,
            role = "assistant",
            content = payload.assistantMarkdown,
            modelUsed = "Chief-of-Staff",
            richCards = listOf(richCard),
            status = "DONE",
            syncedToMac = true,
            createdAtMs = payload.createdAtMs
        )
        chatRepo.upsertMessage(msg, autoTitleFromFirstUserTurn = false)

        val silentByDesktop = payload.silentByHostDesktopActive || payload.deliveryHint == "desktop_silent"
        val quietNow = silentByDesktop || (
            payload.respectQuietHours &&
                (payload.silentByHostQuietHours || ProactiveQuietHours.isQuietForConfig(_proactiveConfigFlow.value))
            )
        com.oms.client.capability.NotificationExecutor.showProactiveSecretaryNotification(
            context = appContext,
            title = payload.notificationTitle,
            body = payload.notificationBody,
            threadId = thread.threadId,
            silent = quietNow
        )
        return true
    }

    fun reportProactiveCardFeedback(
        cardId: String,
        kind: String,
        title: String,
        outcome: String
    ) {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        val wireKind = when (kind) {
            "chief_mail_alert" -> "mail_alert"
            "chief_mail_digest" -> "mail_digest"
            "chief_meeting_prep" -> "meeting_prep_ask"
            "chief_drive_daily" -> "drive_daily"
            "chief_custom_schedule" -> "custom_schedule"
            "chief_watcher_alert" -> "watcher_alert"
            "chief_heartbeat_insight" -> "heartbeat_insight"
            "chief_open_loop_review" -> "open_loop_review"
            "chief_workflow_checkpoint" -> "workflow_checkpoint"
            else -> kind
        }
        scope.launch(Dispatchers.IO) {
            runCatching {
                transportClient.callHostRpc(
                    "chief.proactive.feedback",
                    JSONObject()
                        .put("cardId", cardId)
                        .put("kind", wireKind)
                        .put("title", title)
                        .put("outcome", outcome),
                    5_000L
                )
            }
        }
    }

    fun executeProactiveCardAction(
        threadId: String,
        messageId: String,
        card: AssistantRichCardModel,
        action: ProactiveCardActionUi,
        onLaunchLiveVoice: ((String) -> Unit)? = null,
        draftSendConfirmed: Boolean = false
    ) {
        val isDismiss = action.toolName == "chief_proactive_dismiss" || action.id.contains("dismiss") || action.id.contains("skip")
        if (action.mode != "confirm_draft_send" || draftSendConfirmed) {
            reportProactiveCardFeedback(
                cardId = card.cardId,
                kind = card.kind,
                title = card.title,
                outcome = if (isDismiss) "dismissed" else "acted"
            )
        }
        when (action.mode) {
            "live_voice" -> {
                val ctx = action.prompt.ifBlank { "${card.title}：${card.subtitle}" }
                setLiveVoiceInitialContext(ctx)
                onLaunchLiveVoice?.invoke(ctx)
            }
            "confirm_draft_send" -> {
                if (!draftSendConfirmed) {
                    com.oms.client.ui.theme.OmsFeedbackController.show(
                        "外发邮件前请先在确认框中核对正文并点击确认发送",
                        com.oms.client.ui.theme.OmsToastKind.WARNING
                    )
                    return
                }
                scope.launch(Dispatchers.IO) {
                    val argsMap = runCatching {
                        val obj = JSONObject(action.toolArgsJson.ifBlank { "{}" })
                        val out = LinkedHashMap<String, Any?>()
                        val keys = obj.keys()
                        while (keys.hasNext()) {
                            val k = keys.next()
                            out[k] = obj.opt(k)
                        }
                        out["confirmed"] = true
                        out
                    }.getOrElse { linkedMapOf("action" to "send_draft", "confirmed" to true) }
                    val resp = executeChiefToolOnMac(action.toolName.ifBlank { "chief_mail_action" }, argsMap)
                    val ok = resp.optBoolean("ok", false)
                    val summary = resp.optString("spokenSummary", "").trim()
                    if (ok) {
                        val updatedExtra = ProactiveChiefParser.withResolvedLabelInExtra(card.extra, action.resolvedLabel)
                        chatRepo.updateRichCardInMessage(
                            threadId = threadId,
                            messageId = messageId,
                            cardId = card.cardId,
                            newStatus = "RESOLVED",
                            newExtra = updatedExtra
                        )
                        runCatching { refreshMailOverview() }
                    }
                    withContext(Dispatchers.Main) {
                        com.oms.client.ui.theme.OmsFeedbackController.show(
                            summary.ifBlank { if (ok) "回复邮件已发送" else "邮件发送失败，请检查 Mac 邮箱连接" }.take(70),
                            if (ok) com.oms.client.ui.theme.OmsToastKind.SUCCESS else com.oms.client.ui.theme.OmsToastKind.WARNING
                        )
                    }
                }
            }
            "chief_tool" -> {
                val updatedExtra = ProactiveChiefParser.withResolvedLabelInExtra(card.extra, action.resolvedLabel)
                chatRepo.updateRichCardInMessage(
                    threadId = threadId,
                    messageId = messageId,
                    cardId = card.cardId,
                    newStatus = "RESOLVED",
                    newExtra = updatedExtra
                )
                if (action.toolName.isNotBlank()) {
                    scope.launch(Dispatchers.IO) {
                        val argsMap = runCatching {
                            val obj = JSONObject(action.toolArgsJson.ifBlank { "{}" })
                            val out = LinkedHashMap<String, Any?>()
                            val keys = obj.keys()
                            while (keys.hasNext()) {
                                val k = keys.next()
                                out[k] = obj.opt(k)
                            }
                            out
                        }.getOrElse { emptyMap() }
                        val resp = executeChiefToolOnMac(action.toolName, argsMap)
                        when (action.toolName) {
                            "chief_schedule_manage" -> runCatching { refreshPersonalSchedules() }
                            "chief_mail_action" -> runCatching { refreshMailOverview() }
                            "chief_commitment_action" -> runCatching { refreshSecretaryBrief() }
                            "chief_journal_done" -> runCatching { syncCalendarJournal() }
                            "chief_workflow_manage" -> runCatching { refreshWorkflows() }
                        }
                        val summary = resp.optString("spokenSummary", "").trim()
                        if (summary.isNotBlank()) {
                            withContext(Dispatchers.Main) {
                                com.oms.client.ui.theme.OmsFeedbackController.show(
                                    summary.take(70),
                                    com.oms.client.ui.theme.OmsToastKind.SUCCESS
                                )
                            }
                        }
                    }
                }
            }
            else -> {
                val prompt = action.prompt.trim().ifBlank { action.label }
                chatRepo.selectThread(threadId)
                sendChatTurn(prompt)
            }
        }
    }

    fun onRemoteAgentSessionEvent(params: JSONObject) {
        val backend = params.optString("backend", "codex")
        val sessionId = params.optString("sessionId")
        val previousSessionId = params.optString("previousSessionId")
        val status = params.optString("status", "running")
        val finalSummary = params.optString("finalSummary")
        val updatedAtMs = params.optLong("updatedAtMs", System.currentTimeMillis())
        val stepObj = params.optJSONObject("step")
        val parsedStep = stepObj?.let(::parseStepJson)

        val currentList = _agentSessionsFlow.value.toMutableList()
        val idx = currentList.indexOfFirst {
            it.backend == backend && (
                it.sessionId == sessionId ||
                    (previousSessionId.isNotBlank() && it.sessionId == previousSessionId)
                )
        }
        if (idx >= 0) {
            val prev = currentList[idx]
            currentList[idx] = prev.copy(
                sessionId = sessionId.ifBlank { prev.sessionId },
                status = status,
                lastSummary = finalSummary.ifBlank {
                    parsedStep?.let { "${it.title}: ${it.detail}".take(120) } ?: prev.lastSummary
                },
                updatedAtMs = updatedAtMs
            )
            _agentSessionsFlow.value = currentList
        } else {
            refreshAgentSessions()
        }

        val sel = _selectedAgentSessionFlow.value
        val matchesSelected = sel != null && sel.backend == backend && (
            sel.sessionId == sessionId ||
                (previousSessionId.isNotBlank() && sel.sessionId == previousSessionId) ||
                sel.sessionId.startsWith("pending_")
            )
        if (matchesSelected && sel != null) {
            val updatedSel = sel.copy(
                sessionId = sessionId.ifBlank { sel.sessionId },
                status = status,
                lastSummary = finalSummary.ifBlank { sel.lastSummary },
                updatedAtMs = updatedAtMs
            )
            _selectedAgentSessionFlow.value = updatedSel
            if (parsedStep != null) {
                _selectedAgentStepsFlow.value = (_selectedAgentStepsFlow.value + parsedStep).takeLast(140)
            }
            if (status == "completed" || status == "failed") {
                refreshAgentSessions()
                selectAndLoadAgentSession(updatedSel, preserveExistingStepsWhileLoading = true)
            }
        }

        // Proactive Chief-of-Staff Watchdog check: notify user & append card into originating chat thread!
        val matchedSess = _agentSessionsFlow.value.firstOrNull { it.backend == backend && it.sessionId == sessionId }
        val stepSummaryText = finalSummary.ifBlank {
            parsedStep?.let { "${it.title}: ${it.detail}".take(160) } ?: matchedSess?.lastSummary.orEmpty()
        }
        val triggeredReports = assistantWatchdog.evaluateAgentEvent(
            backend = backend,
            sessionId = sessionId,
            previousSessionId = previousSessionId,
            rawStatus = status,
            sessionTitle = matchedSess?.title.orEmpty(),
            workspacePath = matchedSess?.workspacePath.orEmpty(),
            stepSummary = stepSummaryText
        )
        for (rep in triggeredReports) {
            val followUpCard = AssistantRichCardModel(
                cardId = "rc_watch_${OmsFrameProtocol.generateUuidV7().takeLast(8)}",
                kind = "remote_agent",
                title = matchedSess?.title?.ifBlank { rep.watch.taskTitle } ?: rep.watch.taskTitle,
                subtitle = stepSummaryText,
                backend = backend,
                sessionId = sessionId,
                workspacePath = rep.watch.workspacePath,
                status = rep.finalStatus
            )
            chatRepo.upsertMessage(
                ChatMessageModel(
                    messageId = "msg_watch_${OmsFrameProtocol.generateUuidV7().takeLast(10)}",
                    threadId = rep.watch.threadId,
                    role = "assistant",
                    content = rep.assistantMarkdown,
                    modelUsed = "随行助理·主动盯办",
                    richCards = listOf(followUpCard),
                    toolBadges = listOf("后台盯办已回执"),
                    status = "DONE",
                    createdAtMs = System.currentTimeMillis()
                ),
                autoTitleFromFirstUserTurn = false
            )
            runCatching {
                NotificationExecutor.sendNotification(
                    appContext,
                    JSONObject()
                        .put("title", rep.notificationTitle)
                        .put("body", rep.notificationBody)
                        .put("level", "urgent")
                )
            }
            if (rep.watch.speakOnHeadset && NotificationExecutor.isExternalHeadsetConnected(appContext)) {
                runCatching {
                    transportClient.speakTextSmart(
                        rep.speechText,
                        useAlarmStream = false,
                        audioPolicy = SpeechAudioPolicy.MEDIA_COMMUTE
                    )
                }
            }
        }
    }

    private fun parseSessionJson(o: JSONObject): RemoteAgentSessionUi {
        val ws = o.optString("workspacePath", "")
        val backend = o.optString("backend", "codex")
        val projName = o.optString("projectDisplayName", "").ifBlank {
            if (ws == "/") "全局会话" else ws.trimEnd('/').substringAfterLast('/').ifBlank { "工作区" }
        }
        val backendLabel = when (backend) {
            "agy" -> "Antigravity"
            "workbuddy" -> "WorkBuddy"
            "opencode" -> "OpenCode"
            else -> "Codex"
        }
        return RemoteAgentSessionUi(
            sessionId = o.optString("sessionId"),
            backend = backend,
            origin = o.optString("origin", "desktop"),
            title = o.optString("title", "").ifBlank { "$backendLabel · $projName" },
            workspacePath = ws,
            projectDisplayName = projName,
            status = o.optString("status", "idle"),
            lastSummary = o.optString("lastSummary", ""),
            updatedAtMs = o.optLong("updatedAtMs", System.currentTimeMillis()),
            canContinue = o.optBoolean("canContinue", true)
        )
    }

    private fun parseQuotasJson(qObj: JSONObject): RemoteAgentQuotasUi {
        fun parseBackend(bKey: String): RemoteAgentBackendQuotaUi {
            val b = qObj.optJSONObject(bKey) ?: JSONObject()
            val wArr = b.optJSONArray("windows") ?: JSONArray()
            val winList = ArrayList<RemoteAgentQuotaWindowUi>(wArr.length())
            for (i in 0 until wArr.length()) {
                val w = wArr.optJSONObject(i) ?: continue
                winList.add(
                    RemoteAgentQuotaWindowUi(
                        key = w.optString("key", "primary"),
                        label = w.optString("label", "配额窗口"),
                        usedPercent = w.optInt("usedPercent", 0).coerceIn(0, 100),
                        remainingPercent = w.optInt("remainingPercent", 100).coerceIn(0, 100),
                        windowMinutes = if (w.has("windowMinutes")) w.optInt("windowMinutes") else null,
                        resetsAtMs = if (w.has("resetsAtMs") && w.optLong("resetsAtMs", 0L) > 0L) w.optLong("resetsAtMs") else null
                    )
                )
            }
            return RemoteAgentBackendQuotaUi(
                backend = b.optString("backend", bKey),
                available = b.optBoolean("available", false),
                planLabel = b.optString("planLabel", bKey.uppercase(Locale.US)),
                activeModel = b.optString("activeModel", ""),
                windows = winList,
                creditsSummary = b.optString("creditsSummary", ""),
                statusNote = b.optString("statusNote", ""),
                capturedAtMs = b.optLong("capturedAtMs", 0L)
            )
        }
        return RemoteAgentQuotasUi(
            codex = parseBackend("codex"),
            agy = parseBackend("agy"),
            workbuddy = if (qObj.has("workbuddy")) parseBackend("workbuddy") else null,
            opencode = if (qObj.has("opencode")) parseBackend("opencode") else null,
            fetchedAtMs = qObj.optLong("fetchedAtMs", System.currentTimeMillis())
        )
    }

    // =========================================================================
    // v3.6 Standalone Memory Center & Remote Mac System Control
    // =========================================================================

    private fun memoryCenterCacheFile(): File = File(appContext.filesDir, "memory_center_cache.json")

    private fun parseLivingEntryJson(o: JSONObject, defaultCat: String): LivingMemoryEntryUi {
        val text = o.optString("text", "").trim()
        val dimRaw = o.optString("dimension", "").trim()
        val resolvedDim = MemoryDimensionUi.fromKey(dimRaw, text).key
        val confRaw = o.optDouble("confidence", Double.NaN)
        val resolvedConf = if (!confRaw.isNaN() && confRaw in 0.1..1.0) confRaw else 0.8
        return LivingMemoryEntryUi(
            id = o.optString("id", "mem_${text.hashCode()}"),
            text = text,
            source = o.optString("source", "manual"),
            category = o.optString("category", defaultCat),
            dimension = resolvedDim,
            confidence = resolvedConf,
            pinned = o.optBoolean("pinned", false),
            supersededFromId = o.optString("supersededFromId", ""),
            originDetail = o.optString("originDetail", ""),
            observations = o.optInt("observations", 1).coerceAtLeast(1),
            createdAtMs = o.optLong("createdAtMs", 0L),
            lastSeenAtMs = o.optLong("lastSeenAtMs", 0L)
        )
    }

    private fun parseMemoryCenterSnapshotJson(o: JSONObject): MemoryCenterSnapshotUi {
        fun parseList(key: String, defCat: String): List<LivingMemoryEntryUi> {
            val arr = o.optJSONArray(key) ?: return emptyList()
            val out = ArrayList<LivingMemoryEntryUi>(arr.length())
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val parsed = parseLivingEntryJson(item, defCat)
                if (parsed.text.isNotBlank()) out.add(parsed)
            }
            return out
        }
        val remoteWm = parseList("workingEntries", "working")
        val localWmTexts = (edgeStore.loadContextCapsule().recentWorkingMemory + chatRepo.getLocalWorkingMemory()).distinct()
        val mergedWorking = if (remoteWm.isNotEmpty()) {
            val existingTexts = remoteWm.map { it.text }.toSet()
            val extras = localWmTexts.filterNot { existingTexts.contains(it) }.map { txt ->
                LivingMemoryEntryUi(
                    id = "wm_local_${txt.hashCode()}",
                    text = txt,
                    source = "auto",
                    category = "working",
                    originDetail = "手机端近期对话自动提炼 (L1)"
                )
            }
            remoteWm + extras
        } else {
            localWmTexts.map { txt ->
                LivingMemoryEntryUi(
                    id = "wm_local_${txt.hashCode()}",
                    text = txt,
                    source = "auto",
                    category = "working",
                    originDetail = "手机端近期对话自动提炼 (L1)"
                )
            }
        }
        val entities = ArrayList<EntityMemoryUi>()
        val entArr = o.optJSONArray("entities")
        if (entArr != null) {
            for (i in 0 until entArr.length()) {
                val e = entArr.optJSONObject(i) ?: continue
                val eid = e.optString("entityId", "").trim()
                val name = e.optString("canonicalName", "").trim()
                if (eid.isBlank() || name.isBlank()) continue
                val aliases = ArrayList<String>()
                e.optJSONArray("aliases")?.let { arr ->
                    for (j in 0 until arr.length()) {
                        val a = arr.optString(j, "").trim()
                        if (a.isNotBlank()) aliases.add(a)
                    }
                }
                val edges = ArrayList<EntityEdgeUi>()
                e.optJSONArray("topEdges")?.let { arr ->
                    for (j in 0 until arr.length()) {
                        val ed = arr.optJSONObject(j) ?: continue
                        edges.add(
                            EntityEdgeUi(
                                relation = ed.optString("relation", ""),
                                targetName = ed.optString("targetName", ""),
                                evidenceRef = ed.optString("evidenceRef", ""),
                                snippet = ed.optString("snippet", ""),
                                updatedAtMs = ed.optLong("updatedAtMs", 0L)
                            )
                        )
                    }
                }
                entities.add(
                    EntityMemoryUi(
                        entityId = eid,
                        type = e.optString("type", "topic"),
                        canonicalName = name,
                        aliases = aliases,
                        summary = e.optString("summary", ""),
                        lastSeenMs = e.optLong("lastSeenMs", 0L),
                        edgeCount = e.optInt("edgeCount", edges.size),
                        topEdges = edges
                    )
                )
            }
        }
        val attentionSnapshot = o.optJSONObject("attentionSnapshot")?.let { a ->
            val muted = ArrayList<AttentionMutedMeetingUi>()
            a.optJSONArray("mutedMeetings")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val m = arr.optJSONObject(i) ?: continue
                    muted.add(
                        AttentionMutedMeetingUi(
                            pattern = m.optString("pattern", ""),
                            titleSample = m.optString("titleSample", ""),
                            mutedAtMs = m.optLong("mutedAtMs", 0L),
                            reason = m.optString("reason", "")
                        )
                    )
                }
            }
            val throttled = ArrayList<AttentionThrottledKindUi>()
            a.optJSONArray("throttledKinds")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val t = arr.optJSONObject(i) ?: continue
                    throttled.add(
                        AttentionThrottledKindUi(
                            kind = t.optString("kind", ""),
                            throttledAtMs = t.optLong("throttledAtMs", 0L),
                            consecutiveIgnores = t.optInt("consecutiveIgnores", 0),
                            reason = t.optString("reason", "")
                        )
                    )
                }
            }
            AttentionSnapshotUi(
                dateKey = a.optString("dateKey", ""),
                todayNonUrgentUsed = a.optInt("todayNonUrgentUsed", 0),
                dailyNonUrgentBudget = a.optInt("dailyNonUrgentBudget", 8),
                foldedCount = a.optInt("foldedCount", 0),
                mutedMeetings = muted,
                throttledKinds = throttled
            )
        }
        return MemoryCenterSnapshotUi(
            profileEntries = parseList("profileEntries", "profile"),
            workingEntries = mergedWorking,
            vaultAnchors = parseList("vaultAnchors", "vault"),
            entities = entities,
            attentionSnapshot = attentionSnapshot,
            forgottenCount = o.optInt("forgottenCount", 0),
            updatedAtMs = o.optLong("updatedAtMs", System.currentTimeMillis())
        )
    }

    fun unmuteAttentionMeeting(pattern: String) {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch(Dispatchers.IO) {
            runCatching {
                transportClient.callHostRpc(
                    "chief.attention.unmute",
                    JSONObject().put("meetingPattern", pattern),
                    8_000L
                )
            }
            refreshMemoryCenter()
        }
    }

    fun unthrottleAttentionKind(kind: String) {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch(Dispatchers.IO) {
            runCatching {
                transportClient.callHostRpc(
                    "chief.attention.unmute",
                    JSONObject().put("kind", kind),
                    8_000L
                )
            }
            refreshMemoryCenter()
        }
    }

    fun addMemoryEntityAlias(entityId: String, alias: String) {
        val clean = alias.trim()
        if (clean.isEmpty() || transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch(Dispatchers.IO) {
            runCatching {
                transportClient.callHostRpc(
                    "memory.entity.upsert_alias",
                    JSONObject().put("entityId", entityId).put("alias", clean),
                    8_000L
                )
            }
            refreshMemoryCenter()
        }
    }

    fun deleteMemoryEntity(entityId: String) {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch(Dispatchers.IO) {
            runCatching {
                transportClient.callHostRpc(
                    "memory.entity.delete",
                    JSONObject().put("entityId", entityId),
                    8_000L
                )
            }
            refreshMemoryCenter()
        }
    }

    private fun loadCachedMemoryCenter(): MemoryCenterSnapshotUi? = runCatching {
        val f = memoryCenterCacheFile()
        if (!f.exists()) return null
        parseMemoryCenterSnapshotJson(JSONObject(f.readText(Charsets.UTF_8)))
    }.getOrNull()

    private fun syncLocalFallbackMemoryCenter() {
        val brief = _secretaryBriefFlow.value
        val profile = brief?.profileItems.orEmpty().map { txt ->
            LivingMemoryEntryUi(
                id = "prof_local_${txt.hashCode()}",
                text = txt,
                source = "manual",
                category = "profile",
                originDetail = "本地缓存长期画像"
            )
        }
        val wm = (edgeStore.loadContextCapsule().recentWorkingMemory + chatRepo.getLocalWorkingMemory())
            .distinct()
            .map { txt ->
                LivingMemoryEntryUi(
                    id = "wm_local_${txt.hashCode()}",
                    text = txt,
                    source = "auto",
                    category = "working",
                    originDetail = "手机端近期对话自动提炼 (L1)"
                )
            }
        val vault = brief?.vaultFocusTitles.orEmpty().map { title ->
            LivingMemoryEntryUi(
                id = "vault_local_${title.hashCode()}",
                text = title,
                source = "auto",
                category = "vault",
                originDetail = "个人知识库近期主题"
            )
        }
        _memoryCenterFlow.value = MemoryCenterSnapshotUi(
            profileEntries = profile,
            workingEntries = wm,
            vaultAnchors = vault,
            updatedAtMs = System.currentTimeMillis()
        )
    }

    fun refreshMemoryCenter() {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            if (_memoryCenterFlow.value.profileEntries.isEmpty() && _memoryCenterFlow.value.workingEntries.isEmpty()) {
                syncLocalFallbackMemoryCenter()
            }
            return
        }
        scope.launch {
            _isRefreshingMemoryCenterFlow.value = true
            try {
                val resp = transportClient.callHostRpc("memory.center.get", JSONObject(), 8_000L)
                val snapObj = resp?.takeIf { it.optBoolean("ok", false) }?.optJSONObject("snapshot")
                if (snapObj != null) {
                    runCatching { memoryCenterCacheFile().writeText(snapObj.toString(), Charsets.UTF_8) }
                    _memoryCenterFlow.value = parseMemoryCenterSnapshotJson(snapObj)
                }
            } catch (_: Throwable) {
            } finally {
                _isRefreshingMemoryCenterFlow.value = false
            }
        }
    }

    fun upsertMemoryCenterEntry(
        id: String? = null,
        text: String,
        source: String = "manual",
        originDetail: String = "手动添加",
        dimension: String? = null,
        pinned: Boolean? = null
    ) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        val now = System.currentTimeMillis()
        val cur = _memoryCenterFlow.value
        val existing = if (id != null) cur.profileEntries.firstOrNull { it.id == id } else null
        val resolvedDim = MemoryDimensionUi.fromKey(dimension ?: existing?.dimension, clean).key
        val resolvedPinned = pinned ?: existing?.pinned ?: false
        val localEntry = LivingMemoryEntryUi(
            id = id ?: "mem_${clean.hashCode()}_$now",
            text = clean,
            source = source,
            category = "profile",
            dimension = resolvedDim,
            confidence = if (source == "manual" || source == "explicit_tool") 0.95 else (existing?.confidence ?: 0.7),
            pinned = resolvedPinned,
            originDetail = originDetail,
            observations = existing?.observations ?: 1,
            createdAtMs = existing?.createdAtMs ?: now,
            lastSeenAtMs = now
        )
        val updatedProfile = if (id != null && cur.profileEntries.any { it.id == id }) {
            cur.profileEntries.map { if (it.id == id) localEntry else it }
        } else {
            listOf(localEntry) + cur.profileEntries.filterNot { it.text == clean }
        }
        _memoryCenterFlow.value = cur.copy(profileEntries = updatedProfile, updatedAtMs = now)
        _secretaryBriefFlow.value?.let { b ->
            _secretaryBriefFlow.value = b.copy(profileItems = updatedProfile.map { it.text }, profileEntries = updatedProfile)
        }

        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            val opId = "upsert_${OmsFrameProtocol.generateUuidV7().takeLast(10)}"
            val delta = JSONObject()
                .put("op", if (existing != null) "update" else "add")
                .put("id", existing?.id.orEmpty())
                .put("text", clean)
                .put("dimension", resolvedDim)
                .put("pinned", resolvedPinned)
                .put("source", source)
                .put("originDetail", originDetail)
            submitOrQueueMemoryDeltas(opId, listOf(delta), emptyList())
            return
        }
        scope.launch {
            runCatching {
                val req = JSONObject()
                    .put("text", clean)
                    .put("source", source)
                    .put("dimension", resolvedDim)
                    .put("pinned", resolvedPinned)
                    .put("originDetail", originDetail)
                if (!id.isNullOrBlank()) req.put("id", id)
                transportClient.callHostRpc("memory.entry.upsert", req, 6_000L)
                refreshMemoryCenter()
                refreshSecretaryBrief()
            }
        }
    }

    fun togglePinMemoryCenterEntry(entry: LivingMemoryEntryUi) {
        if (entry.category != "profile") return
        upsertMemoryCenterEntry(
            id = entry.id,
            text = entry.text,
            source = entry.source,
            originDetail = entry.originDetail.ifBlank { "手动置顶" },
            dimension = entry.dimension,
            pinned = !entry.pinned
        )
    }

    fun deleteMemoryCenterEntry(entry: LivingMemoryEntryUi) {
        val cur = _memoryCenterFlow.value
        when (entry.category) {
            "working" -> {
                val keptWm = cur.workingEntries.filterNot { it.id == entry.id || it.text == entry.text }
                _memoryCenterFlow.value = cur.copy(workingEntries = keptWm)
                val localWm = chatRepo.getLocalWorkingMemory().filterNot { it == entry.text }
                chatRepo.saveLocalWorkingMemory(localWm)
            }
            "vault" -> {
                val keptVault = cur.vaultAnchors.filterNot { it.id == entry.id || it.text == entry.text }
                _memoryCenterFlow.value = cur.copy(
                    vaultAnchors = keptVault,
                    forgottenCount = cur.forgottenCount + 1
                )
            }
            else -> {
                val keptProf = cur.profileEntries.filterNot { it.id == entry.id || it.text == entry.text }
                _memoryCenterFlow.value = cur.copy(
                    profileEntries = keptProf,
                    forgottenCount = cur.forgottenCount + 1
                )
                _secretaryBriefFlow.value?.let { b ->
                    _secretaryBriefFlow.value = b.copy(profileItems = keptProf.map { it.text }, profileEntries = keptProf)
                }
            }
        }

        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            if (entry.category == "profile") {
                val opId = "forget_${OmsFrameProtocol.generateUuidV7().takeLast(10)}"
                val delta = JSONObject()
                    .put("op", "forget")
                    .put("id", entry.id)
                    .put("text", entry.text)
                    .put("source", "manual")
                submitOrQueueMemoryDeltas(opId, listOf(delta), emptyList())
            }
            return
        }
        scope.launch {
            runCatching {
                transportClient.callHostRpc(
                    "memory.entry.delete",
                    JSONObject()
                        .put("id", entry.id)
                        .put("text", entry.text)
                        .put("category", entry.category),
                    6_000L
                )
                refreshMemoryCenter()
                refreshSecretaryBrief()
            }
        }
    }

    private fun parseMacControlStatusJson(o: JSONObject): MacControlStatusUi {
        val appsArr = o.optJSONArray("installedApps") ?: JSONArray()
        val apps = ArrayList<MacInstalledAppUi>(appsArr.length())
        for (i in 0 until appsArr.length()) {
            val a = appsArr.optJSONObject(i) ?: continue
            val name = a.optString("name", "").trim()
            if (name.isEmpty()) continue
            apps.add(
                MacInstalledAppUi(
                    name = name,
                    bundlePath = a.optString("bundlePath", ""),
                    running = a.optBoolean("running", false)
                )
            )
        }
        return MacControlStatusUi(
            macId = o.optString("macId", ""),
            macName = o.optString("macName", "Mac"),
            screenLocked = o.optBoolean("screenLocked", false),
            stayAwakeEnabled = o.optBoolean("stayAwakeEnabled", false),
            unlockPasswordConfigured = o.optBoolean("unlockPasswordConfigured", false),
            accessibilityTrusted = o.optBoolean("accessibilityTrusted", false),
            volumePct = o.optInt("volumePct", 50),
            muted = o.optBoolean("muted", false),
            frontmostApp = o.optString("frontmostApp", ""),
            installedApps = apps,
            updatedAtMs = o.optLong("updatedAtMs", System.currentTimeMillis())
        )
    }

    fun refreshMacControlStatus(refreshApps: Boolean = false) {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            runCatching {
                val resp = transportClient.callHostRpc(
                    "mac.control.status",
                    JSONObject().put("refreshApps", refreshApps),
                    6_000L
                )
                val stObj = resp?.takeIf { it.optBoolean("ok", false) }?.optJSONObject("status")
                if (stObj != null) {
                    _macControlStatusFlow.value = parseMacControlStatusJson(stObj)
                }
            }
        }
    }

    suspend fun saveMacUnlockPassword(password: String): Pair<Boolean, String> = withContext(Dispatchers.IO) {
        val clean = password.trim()
        if (clean.isEmpty()) return@withContext false to "密码不能为空"
        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            return@withContext false to "请先连接目标 Mac 后再保存钥匙串解锁密码"
        }
        val resp = transportClient.callHostRpc(
            "mac.control.set_unlock_password",
            JSONObject().put("password", clean),
            8_000L
        ) ?: return@withContext false to "Mac 响应超时"
        resp.optJSONObject("status")?.let { _macControlStatusFlow.value = parseMacControlStatusJson(it) }
        val ok = resp.optBoolean("ok", false)
        ok to (if (ok) "已安全加密保存至 Mac 系统钥匙串（不明文落盘）" else "钥匙串写入失败")
    }

    suspend fun clearMacUnlockPassword(): Boolean = withContext(Dispatchers.IO) {
        val resp = transportClient.callHostRpc("mac.control.clear_unlock_password", JSONObject(), 6_000L)
        resp?.optJSONObject("status")?.let { _macControlStatusFlow.value = parseMacControlStatusJson(it) }
        resp?.optBoolean("ok", false) == true
    }

    // =========================================================================
    // v3.7 Mac Multi-Modal Remote Wand (0x08 Binary HID Dispatcher & Type-Text)
    // =========================================================================

    val trackpadMomentumScroller: MomentumFlingScroller = MomentumFlingScroller()
    private val hidCoalescer = MacHidCoalescingBuffer()
    private val hidSeq = AtomicInteger(0)
    private val hidWorkerRunning = AtomicBoolean(false)
    private val hidFlushImmediate = AtomicBoolean(false)
    private val hidIdleWakeSignal = Channel<Unit>(Channel.CONFLATED)
    private val hidUrgentWakeSignal = Channel<Unit>(Channel.CONFLATED)
    private val lastLightTickElapsedMs = AtomicLong(0L)

    fun sendMacHid(packet: MacHidPacket, flushImmediate: Boolean = false) {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            hidCoalescer.clear()
            return
        }
        hidCoalescer.offer(packet)
        if (flushImmediate || packet.isBarrier) {
            hidFlushImmediate.set(true)
            hidUrgentWakeSignal.trySend(Unit)
        }
        hidIdleWakeSignal.trySend(Unit)
        ensureHidFlushWorker()
    }

    fun flushMacHidNow() {
        if (hidCoalescer.isEmpty()) return
        hidFlushImmediate.set(true)
        hidUrgentWakeSignal.trySend(Unit)
        hidIdleWakeSignal.trySend(Unit)
        ensureHidFlushWorker()
    }

    fun resetMacHidState() {
        trackpadMomentumScroller.stopImmediate()
        hidCoalescer.clear()
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        sendMacHid(MacHidPacket.resetAll(), flushImmediate = true)
    }

    suspend fun typeTextToMac(
        text: String,
        submitReturn: Boolean = false
    ): Pair<Boolean, String> = withContext(Dispatchers.IO) {
        if (text.isEmpty()) {
            return@withContext false to "请输入要发送到 Mac 的文字"
        }
        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            return@withContext false to "当前未连通 Mac，请确认电脑在线"
        }
        val params = JSONObject()
            .put("text", text)
            .put("submitReturn", submitReturn)
        val resp = transportClient.callHostRpc("mac.hid.type_text", params, 8_000L)
            ?: return@withContext false to "Mac 响应超时，请检查连接状态"
        val ok = resp.optBoolean("ok", false)
        val typedChars = resp.optInt("typedChars", text.codePointCount(0, text.length))
        val msg = resp.optString("message", "").ifBlank {
            if (ok) {
                if (submitReturn) "已注入 $typedChars 字并触发回车" else "已无损注入 $typedChars 字至 Mac"
            } else {
                "文字注入未完成，请确认 Mac 已解锁并开启辅助功能权限"
            }
        }
        if (ok) vibrateConfirm()
        ok to msg
    }

    private fun ensureHidFlushWorker() {
        if (!hidWorkerRunning.compareAndSet(false, true)) return
        scope.launch(Dispatchers.Default) {
            var lastFlushAtMs = 0L
            try {
                while (true) {
                    if (hidCoalescer.isEmpty()) {
                        val woke = withTimeoutOrNull(2_000L) {
                            hidIdleWakeSignal.receive()
                        }
                        if (woke == null && hidCoalescer.isEmpty()) {
                            break
                        }
                        if (hidCoalescer.isEmpty()) {
                            continue
                        }
                    }
                    val tier = transportClient.activeTierFlow.value
                    if (tier == "DISCONNECTED") {
                        hidCoalescer.clear()
                        hidFlushImmediate.set(false)
                        continue
                    }

                    val immediate = hidFlushImmediate.getAndSet(false) || hidCoalescer.hasBarrier()
                    if (immediate) {
                        hidUrgentWakeSignal.tryReceive()
                    } else {
                        val intervalMs = MacHidCoalescingBuffer.flushIntervalMsForTier(tier)
                        val remainMs = intervalMs - (SystemClock.elapsedRealtime() - lastFlushAtMs)
                        if (remainMs > 1L) {
                            withTimeoutOrNull(remainMs) {
                                hidUrgentWakeSignal.receive()
                            }
                            hidFlushImmediate.set(false)
                        }
                        // Plaintext BLE backpressure coalescing (never mutates/drops already-sealed AEAD frames!)
                        if (tier == "BT_RFCOMM" && !hidCoalescer.hasBarrier()) {
                            val waitStart = SystemClock.elapsedRealtime()
                            while (
                                transportClient.isBlePipelineBusy() &&
                                !hidCoalescer.hasBarrier() &&
                                !hidFlushImmediate.get() &&
                                SystemClock.elapsedRealtime() - waitStart < 60L
                            ) {
                                withTimeoutOrNull(6L) {
                                    hidUrgentWakeSignal.receive()
                                }
                            }
                            hidFlushImmediate.set(false)
                        }
                    }

                    val batch = hidCoalescer.drainAll()
                    if (batch.isNotEmpty()) {
                        for (pkt in batch) {
                            val seq = hidSeq.incrementAndGet() and 0xFFFF
                            transportClient.sendRawFrame(pkt.toWireFrame(seq))
                        }
                        lastFlushAtMs = SystemClock.elapsedRealtime()
                    }
                }
            } finally {
                hidWorkerRunning.set(false)
                if (!hidCoalescer.isEmpty()) {
                    ensureHidFlushWorker()
                }
            }
        }
    }

    private fun parseStepJson(o: JSONObject) = RemoteAgentStepUi(
        stepIndex = o.optInt("stepIndex", 1),
        kind = o.optString("kind", "assistant"),
        title = o.optString("title", ""),
        detail = o.optString("detail", ""),
        timestampMs = o.optLong("timestampMs", System.currentTimeMillis())
    )

    fun vibrateLightTick(minIntervalMs: Long = 28L) {
        val now = SystemClock.elapsedRealtime()
        val minGap = minIntervalMs.coerceAtLeast(1L)
        val prev = lastLightTickElapsedMs.get()
        if (now - prev < minGap) return
        if (!lastLightTickElapsedMs.compareAndSet(prev, now)) return
        runCatching {
            val vib = getVibrator() ?: return
            vib.vibrate(VibrationEffect.createPredefined(VibrationEffect.EFFECT_TICK))
        }
    }

    fun vibrateTick() {
        runCatching {
            val vib = getVibrator() ?: return
            vib.vibrate(VibrationEffect.createPredefined(VibrationEffect.EFFECT_TICK))
        }
    }

    fun vibrateConfirm() {
        runCatching {
            val vib = getVibrator() ?: return
            vib.vibrate(VibrationEffect.createPredefined(VibrationEffect.EFFECT_CLICK))
        }
    }

    private fun getVibrator(): Vibrator? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val vm = appContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
            vm?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            appContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
    }

    // =========================================================================
    // v3.6.1 Browser Companion Auto-Curate -> Vault + Unified Cross-AI Context
    // =========================================================================

    fun canonicalizeBrowserUrl(rawUrl: String): String {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return ""
        return runCatching {
            val u = android.net.Uri.parse(trimmed)
            val host = (u.host ?: "").lowercase()
            if (host == "youtu.be") {
                val vid = u.pathSegments.firstOrNull()?.trim().orEmpty()
                if (vid.length in 6..20) return@runCatching "https://www.youtube.com/watch?v=$vid"
            }
            if (host == "youtube.com" || host.endsWith(".youtube.com")) {
                if (u.path == "/watch") {
                    val vid = u.getQueryParameter("v")?.trim().orEmpty()
                    if (vid.length in 6..20) return@runCatching "https://www.youtube.com/watch?v=$vid"
                }
                val segs = u.pathSegments
                if (segs.size >= 2 && (segs[0] == "shorts" || segs[0] == "live")) {
                    return@runCatching "https://www.youtube.com/${segs[0]}/${segs[1]}"
                }
            }
            u.buildUpon().fragment(null).build().toString()
        }.getOrDefault(trimmed)
    }

    fun curateBrowserContentToKnowledgeBase(
        url: String,
        title: String,
        author: String = "",
        extractedText: String = "",
        userNote: String = "",
        captureMode: String = "manual",
        onComplete: ((Boolean, String) -> Unit)? = null
    ) {
        val canonicalUrl = canonicalizeBrowserUrl(url)
        if (canonicalUrl.isBlank() || !canonicalUrl.startsWith("http")) {
            onComplete?.invoke(false, "当前页面不是可归档的网页或视频链接")
            return
        }
        val cleanTitle = title.replace(Regex("""\s*-\s*YouTube\s*$""", RegexOption.IGNORE_CASE), "").trim().ifBlank { canonicalUrl }
        val isVideo = canonicalUrl.contains("youtube.com/") || canonicalUrl.contains("bilibili.com/video") || canonicalUrl.contains("douyin.com/")
        val kindLabel = if (isVideo) "视频" else "网页"

        scope.launch {
            val reqJson = JSONObject().apply {
                put("url", canonicalUrl)
                put("title", cleanTitle)
                if (author.isNotBlank()) put("author", author.trim())
                if (extractedText.isNotBlank()) put("extractedText", extractedText.take(18000))
                if (userNote.isNotBlank()) put("userNote", userNote.trim())
                put("captureMode", captureMode)
            }

            if (transportClient.activeTierFlow.value != "DISCONNECTED") {
                val resp = transportClient.callHostRpc("chisu.curate_url", reqJson, 125_000L)
                if (resp != null && resp.optBoolean("ok", false)) {
                    val resolvedTitle = resp.optString("title", cleanTitle).ifBlank { cleanTitle }
                    val shortSummary = resp.optString("shortSummary", "").replace(Regex("\\s+"), " ").trim().take(130)
                    val relNote = resp.optString("relNotePath", "").trim()
                    val wmLine = buildString {
                        append("[伴读沉淀·$kindLabel] 《${resolvedTitle.take(48)}》")
                        if (shortSummary.isNotBlank()) append("：$shortSummary")
                        if (relNote.isNotBlank()) append(" (知识库: $relNote)")
                    }
                    prependPhoneWorkingMemory(wmLine, resolvedTitle.take(20))
                    edgeStore.markBrowserUrlCurated(canonicalUrl)
                    refreshChisuArticles()
                    refreshMemoryCenter()
                    onComplete?.invoke(true, "已提炼《${resolvedTitle.take(24)}》存入知识库，全端 AI 上下文已同步")
                    return@launch
                }
            }

            // Offline fallback: summarize locally on phone so phone AI knows immediately, and queue for Mac Vault sync!
            val localSummary = withContext(Dispatchers.IO) {
                runCatching {
                    val resp = llmEngine.completeSync(
                        intent = RouteIntent.AUTO,
                        developerPrompt = "请用不超过90字提炼用户刚刚查看的视频或文章核心价值点（纯中文一句话，不要标题或列表符号）。",
                        turns = listOf(
                            LlmTurnMessage(
                                "user",
                                "标题：$cleanTitle\n链接：$canonicalUrl\n作者：$author\n内容片段：\n${extractedText.take(3500)}"
                            )
                        )
                    )
                    resp.fullText.replace(Regex("\\s+"), " ").trim().take(110)
                }.getOrDefault(extractedText.replace(Regex("\\s+"), " ").trim().take(90))
            }

            val wmOffline = buildString {
                append("[伴读沉淀·$kindLabel] 《${cleanTitle.take(48)}》")
                if (localSummary.isNotBlank()) append("：$localSummary")
            }
            prependPhoneWorkingMemory(wmOffline, cleanTitle.take(20))
            edgeStore.markBrowserUrlCurated(canonicalUrl)
            edgeStore.enqueuePendingBrowserCurate(reqJson)
            syncLocalFallbackMemoryCenter()
            onComplete?.invoke(true, "随行助理已记住核心要点，连上电脑后将自动归入知识库")
        }
    }

    private fun prependPhoneWorkingMemory(entry: String, titleHint: String) {
        val existing = chatRepo.getLocalWorkingMemory()
        val hintLower = titleHint.trim().lowercase()
        val next = listOf(entry) + existing.filterNot { item ->
            item == entry || (hintLower.length >= 5 && item.lowercase().contains(hintLower))
        }
        chatRepo.saveLocalWorkingMemory(next.take(12))
    }

    private fun flushPendingBrowserCurates() {
        val pending = edgeStore.drainPendingBrowserCurates()
        if (pending.isEmpty()) return
        scope.launch {
            for (item in pending) {
                val resp = transportClient.callHostRpc("chisu.curate_url", item, 125_000L)
                if (resp == null || !resp.optBoolean("ok", false)) {
                    edgeStore.enqueuePendingBrowserCurate(item)
                }
            }
            refreshChisuArticles()
            refreshMemoryCenter()
        }
    }

    // =========================================================================
    // Configurable Multi-Agent Routing Policy & OMS Self-Heal Handoff
    // =========================================================================

    private fun routingPolicyCacheFile(): File = File(appContext.filesDir, "routing_policy_cache.json")

    private fun loadCachedRoutingPolicy(): AgentRoutingPolicy? = runCatching {
        val f = routingPolicyCacheFile()
        if (!f.exists()) return@runCatching null
        AgentRoutingPolicyJson.fromJsonString(f.readText(Charsets.UTF_8))
    }.getOrNull()

    private fun persistRoutingPolicyCache(policy: AgentRoutingPolicy) {
        runCatching {
            routingPolicyCacheFile().writeText(policy.toJsonString(), Charsets.UTF_8)
        }
    }

    fun refreshRoutingPolicy() {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") return
        scope.launch {
            runCatching {
                val resp = transportClient.callHostRpc("agent.routing.get", JSONObject(), 6_000L)
                val pObj = resp?.optJSONObject("policy") ?: return@runCatching
                val remote = AgentRoutingPolicyJson.fromJsonString(pObj.toString())
                val local = _routingPolicyFlow.value
                if (remote.updatedAtMs >= local.updatedAtMs || local.updatedAtMs == 0L) {
                    _routingPolicyFlow.value = remote
                    persistRoutingPolicyCache(remote)
                } else {
                    transportClient.callHostRpc(
                        "agent.routing.save",
                        JSONObject().put("policy", JSONObject(local.toJsonString())),
                        6_000L
                    )
                }
            }
        }
    }

    fun saveRoutingPolicy(policy: AgentRoutingPolicy) {
        val stamped = policy.copy(updatedAtMs = System.currentTimeMillis())
        _routingPolicyFlow.value = stamped
        persistRoutingPolicyCache(stamped)
        if (transportClient.activeTierFlow.value != "DISCONNECTED") {
            scope.launch {
                runCatching {
                    val resp = transportClient.callHostRpc(
                        "agent.routing.save",
                        JSONObject().put("policy", JSONObject(stamped.toJsonString())),
                        6_000L
                    )
                    val savedObj = resp?.optJSONObject("policy")
                    if (savedObj != null) {
                        val synced = AgentRoutingPolicyJson.fromJsonString(savedObj.toString())
                        _routingPolicyFlow.value = synced
                        persistRoutingPolicyCache(synced)
                    }
                }
            }
        }
    }

    fun dismissPendingCrashDiagnostic() {
        _pendingCrashDiagnosticFlow.value = null
    }

    fun dispatchDiagnosticToAntigravity(
        snapshot: OmsDiagnosticSnapshot,
        userNote: String = "",
        onDone: ((Boolean, String) -> Unit)? = null
    ) {
        scope.launch {
            val tid = chatRepo.activeThreadIdFlow.value.ifBlank {
                chatRepo.createNewThread(incognito = false).threadId
            }
            val prompt = OmsDiagnosticRecorder.buildAntigravityRepairPrompt(snapshot, userNote)
            val titleHint = "OMS 异常诊断：${snapshot.errorType.take(14)}"
            val routed = AgentRoutingResolver.resolve(
                input = RoutingResolutionInput(
                    taskCategory = AgentTaskCategory.OMS_SELF_HEAL.key,
                    projectQuery = "one_more_step",
                    prompt = prompt
                ),
                policy = _routingPolicyFlow.value,
                projects = _agentProjectsFlow.value,
                sessions = _agentSessionsFlow.value,
                quotas = _agentQuotasFlow.value
            )
            val targetBackend = routed.backend
            val targetWs = routed.workspacePath
            val cardMeta = MiniJson.stringify(
                linkedMapOf(
                    "routingReason" to routed.reason,
                    "taskCategory" to AgentTaskCategory.OMS_SELF_HEAL.key,
                    "prompt" to prompt.take(1200)
                )
            )
            var liveCreated: RemoteAgentSessionUi? = null
            if (transportClient.activeTierFlow.value != "DISCONNECTED") {
                liveCreated = runCatching {
                    startRemoteAgentSession(targetBackend, prompt, targetWs, titleHint)
                }.getOrNull()
            }
            val now = System.currentTimeMillis()
            if (liveCreated != null) {
                assistantWatchdog.registerAgentWatch(
                    threadId = tid,
                    backend = liveCreated.backend,
                    sessionId = liveCreated.sessionId,
                    taskTitle = liveCreated.title,
                    workspacePath = liveCreated.workspacePath,
                    speakOnHeadset = false
                )
                chatRepo.upsertMessage(
                    ChatMessageModel(
                        messageId = "msg_${OmsFrameProtocol.generateUuidV7().takeLast(12)}",
                        threadId = tid,
                        role = "assistant",
                        content = "已打包本次诊断快照并转交 **${AgentRoutingPolicy.backendDisplayLabel(liveCreated.backend)} · one_more_step** 定位根因与修复，完成后会主动汇报并附带 Diff 供验收。",
                        richCards = listOf(
                            AssistantRichCardModel(
                                cardId = "rc_${OmsFrameProtocol.generateUuidV7().takeLast(8)}",
                                kind = "remote_agent",
                                title = liveCreated.title,
                                subtitle = "${routed.reason} · 完工主动通知",
                                backend = liveCreated.backend,
                                sessionId = liveCreated.sessionId,
                                workspacePath = liveCreated.workspacePath,
                                status = liveCreated.status,
                                extra = cardMeta
                            )
                        ),
                        toolBadges = listOf("🩺 已转交 ${AgentRoutingPolicy.backendDisplayLabel(liveCreated.backend)} (one_more_step)"),
                        createdAtMs = now
                    ),
                    autoTitleFromFirstUserTurn = false
                )
                _pendingCrashDiagnosticFlow.value = null
                onDone?.invoke(true, "已转交 ${AgentRoutingPolicy.backendDisplayLabel(liveCreated.backend)} 诊断修复")
            } else {
                val reqId = "mbx_${OmsFrameProtocol.generateUuidV7().takeLast(10)}"
                val cmdPayload = JSONObject()
                    .put("action", "start")
                    .put("clientRequestId", reqId)
                    .put("backend", targetBackend)
                    .put("prompt", prompt)
                    .put("workspacePath", targetWs)
                    .put("titleHint", titleHint)
                val queued = transportClient.postWanMailboxCommand("agent_cmd", "urgent", cmdPayload, reqId)
                if (queued) {
                    chatRepo.upsertMessage(
                        ChatMessageModel(
                            messageId = "msg_${OmsFrameProtocol.generateUuidV7().takeLast(12)}",
                            threadId = tid,
                            role = "assistant",
                            content = "当前 Mac 离线，已将本次诊断包加密投递至云端信箱，家里 Mac 连线后会自动交由 **${AgentRoutingPolicy.backendDisplayLabel(targetBackend)} · one_more_step** 排查修复。",
                            richCards = listOf(
                                AssistantRichCardModel(
                                    cardId = "rc_${OmsFrameProtocol.generateUuidV7().takeLast(8)}",
                                    kind = "remote_agent",
                                    title = titleHint,
                                    subtitle = "${routed.reason} · 已投递云端密文信箱",
                                    backend = targetBackend,
                                    sessionId = "mailbox_$reqId",
                                    workspacePath = targetWs,
                                    status = "queued_mailbox",
                                    extra = cardMeta
                                )
                            ),
                            toolBadges = listOf("🩺 已投递云端信箱 → ${AgentRoutingPolicy.backendDisplayLabel(targetBackend)}"),
                            createdAtMs = now
                        ),
                        autoTitleFromFirstUserTurn = false
                    )
                    _pendingCrashDiagnosticFlow.value = null
                    onDone?.invoke(true, "已加密投递云端信箱，Mac 在线后自动交 Antigravity 修复")
                } else {
                    onDone?.invoke(false, "Mac 未连通且云端信箱未配置，暂无法转交")
                }
            }
        }
    }

    fun reassignAgentCard(
        card: AssistantRichCardModel,
        newBackendRaw: String,
        onDone: ((Boolean, String) -> Unit)? = null
    ) {
        val newBackend = AgentRoutingPolicy.normalizeBackend(newBackendRaw, "agy")
        if (newBackend == AgentRoutingPolicy.normalizeBackend(card.backend, "agy")) {
            onDone?.invoke(false, "当前已在该智能体运行")
            return
        }
        scope.launch {
            val tid = chatRepo.activeThreadIdFlow.value.ifBlank {
                chatRepo.createNewThread(incognito = false).threadId
            }
            val meta = runCatching { MiniJson.parseObject(card.extra) }.getOrDefault(emptyMap())
            val originalPrompt = meta["prompt"]?.toString()?.takeIf { it.isNotBlank() } ?: card.title
            val repoName = card.workspacePath.substringAfterLast('/').ifBlank { "Mac" }
            val newLabel = AgentRoutingPolicy.backendDisplayLabel(newBackend)
            val cardMeta = MiniJson.stringify(
                linkedMapOf(
                    "routingReason" to "手动改派 → $newLabel",
                    "prompt" to originalPrompt.take(1200)
                )
            )
            var liveCreated: RemoteAgentSessionUi? = null
            if (transportClient.activeTierFlow.value != "DISCONNECTED") {
                liveCreated = runCatching {
                    startRemoteAgentSession(newBackend, originalPrompt, card.workspacePath, card.title)
                }.getOrNull()
            }
            if (liveCreated != null) {
                val behaviorText = "在 $repoName 项目任务中倾向使用 $newLabel 执行"
                val opId = "beh_${OmsFrameProtocol.generateUuidV7().takeLast(10)}"
                submitOrQueueMemoryDeltas(
                    opId = opId,
                    deltas = listOf(
                        JSONObject()
                            .put("op", "add")
                            .put("text", behaviorText)
                            .put("dimension", MemoryDimensionUi.WORKFLOW.key)
                            .put("source", "behavior")
                            .put("originDetail", "卡片手动改派行为沉淀")
                    ),
                    implicitCommitments = emptyList()
                )
                assistantWatchdog.registerAgentWatch(
                    threadId = tid,
                    backend = liveCreated.backend,
                    sessionId = liveCreated.sessionId,
                    taskTitle = liveCreated.title,
                    workspacePath = liveCreated.workspacePath,
                    speakOnHeadset = false
                )
                chatRepo.upsertMessage(
                    ChatMessageModel(
                        messageId = "msg_${OmsFrameProtocol.generateUuidV7().takeLast(12)}",
                        threadId = tid,
                        role = "assistant",
                        content = "已将该任务改派给 **$newLabel ($repoName)** 执行并挂载盯办。",
                        richCards = listOf(
                            AssistantRichCardModel(
                                cardId = "rc_${OmsFrameProtocol.generateUuidV7().takeLast(8)}",
                                kind = "remote_agent",
                                title = liveCreated.title,
                                subtitle = "手动改派 → $newLabel · 完工主动通知",
                                backend = liveCreated.backend,
                                sessionId = liveCreated.sessionId,
                                workspacePath = liveCreated.workspacePath,
                                status = liveCreated.status,
                                extra = cardMeta
                            )
                        ),
                        toolBadges = listOf("已改派 $newLabel ($repoName)"),
                        createdAtMs = System.currentTimeMillis()
                    ),
                    autoTitleFromFirstUserTurn = false
                )
                onDone?.invoke(true, "已改派给 $newLabel")
            } else {
                onDone?.invoke(false, "Mac 未在线，改派失败")
            }
        }
    }

    fun isMacOnlineForFlow(): Boolean = transportClient.activeTierFlow.value != "DISCONNECTED"

    fun sendToMacGoogleFlow(
        prompt: String,
        title: String,
        aspectRatio: String = "16:9",
        mode: String = "video",
        onResult: (Boolean, String) -> Unit
    ) {
        if (transportClient.activeTierFlow.value == "DISCONNECTED") {
            onResult(false, "Mac 未在线，已改为在手机打开")
            return
        }
        scope.launch {
            val payload = JSONObject().apply {
                put("prompt", prompt)
                put("title", title)
                put("aspectRatio", if (aspectRatio == "9:16") "9:16" else "16:9")
                put("mode", if (mode == "image") "image" else "video")
                put("windowMode", "app")
                put("autoWatchMinutes", 30)
            }
            val res = runCatching { transportClient.callHostRpc("flow.open", payload, 8_000L) }.getOrNull()
            val ok = res?.optBoolean("ok", false) == true
            val msg = res?.optString("message")?.takeIf { it.isNotBlank() }
                ?: if (ok) "已在 Mac 独立窗口打开 Google Flow 并复制提示词" else "Mac 打开 Google Flow 失败"
            withContext(Dispatchers.Main) {
                onResult(ok, msg)
            }
        }
    }
}
