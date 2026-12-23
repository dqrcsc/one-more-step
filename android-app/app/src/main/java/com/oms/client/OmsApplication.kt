package com.oms.client

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import com.oms.client.capability.NotificationExecutor
import com.oms.client.cockpit.ChatMemoryRepository
import com.oms.client.cockpit.CockpitRuntimeCoordinator
import com.oms.client.cockpit.OmsDiagnosticRecorder
import com.oms.client.data.StreamRepository
import com.oms.client.edge.EdgeSecureStore
import com.oms.client.edge.EdgeWeChatStandbyEngine
import com.oms.client.share.ShareReceiverActivity
import com.oms.client.transport.OmsTransportClient
import com.oms.client.transport.WanMailboxWakeJobService
import com.oms.core.ai.DualLlmEngine
import com.oms.core.ai.ProviderQuotaHealthTracker
import com.oms.core.proxy.OmsProxyManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class OmsApplication : Application() {

    companion object {
        @Volatile
        var instance: OmsApplication? = null
            private set
    }

    lateinit var repository: StreamRepository
        private set

    lateinit var edgeStore: EdgeSecureStore
        private set

    lateinit var proxyManager: OmsProxyManager
        private set

    lateinit var llmEngine: DualLlmEngine
        private set

    lateinit var wechatStandby: EdgeWeChatStandbyEngine
        private set

    lateinit var transportClient: OmsTransportClient
        private set

    lateinit var chatRepository: ChatMemoryRepository
        private set

    lateinit var cockpitCoordinator: CockpitRuntimeCoordinator
        private set

    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile
    private var lastDefaultNetworkHandle: Long = -1L

    private fun isDeviceInternetAvailable(): Boolean {
        return runCatching {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
            val net = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(net) ?: return false
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        }.getOrDefault(true)
    }

    private fun registerProxyNetworkMonitor() {
        runCatching {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            lastDefaultNetworkHandle = cm.activeNetwork?.networkHandle ?: -1L
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    val handle = network.networkHandle
                    val changed = lastDefaultNetworkHandle != -1L && lastDefaultNetworkHandle != handle
                    val recoveredFromOutage = lastDefaultNetworkHandle == -1L
                    lastDefaultNetworkHandle = handle
                    if (changed || recoveredFromOutage) {
                        proxyManager.onHostNetworkChanged(hasInternet = true)
                    }
                }

                override fun onLost(network: Network) {
                    if (network.networkHandle == lastDefaultNetworkHandle) {
                        val stillOnline = isDeviceInternetAvailable()
                        if (!stillOnline) {
                            lastDefaultNetworkHandle = -1L
                            proxyManager.onHostNetworkChanged(hasInternet = false)
                        }
                    }
                }
            })
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        val appVer = runCatching {
            packageManager.getPackageInfo(packageName, 0).versionName ?: "4.0.0"
        }.getOrDefault("4.0.0")
        OmsDiagnosticRecorder.installUncaughtCrashHook(filesDir, appVer)
        repository = StreamRepository(this)
        edgeStore = EdgeSecureStore(this)

        val (bootNodes, subUrls, regionPrefs) = edgeStore.loadProxyBootstrapConfig()
        proxyManager = OmsProxyManager(
            preferRegions = regionPrefs.first,
            maxPreferredLatencyMs = regionPrefs.second,
            isNetworkAvailableProvider = { isDeviceInternetAvailable() },
            subscriptionUrlsProvider = { edgeStore.loadProxyBootstrapConfig().second }
        )
        val (userProxyMode, userPinnedNode) = edgeStore.loadProxyUserPolicy()
        proxyManager.router.setRoutingPolicy(userProxyMode, userPinnedNode)
        if (bootNodes.isNotEmpty() || subUrls.isNotEmpty()) {
            proxyManager.applySyncedConfig(bootNodes, subUrls, refreshSubscriptionsInBackground = true)
        }
        registerProxyNetworkMonitor()

        val quotaTracker = ProviderQuotaHealthTracker(
            onStateChanged = { snapshot ->
                edgeStore.saveProviderQuotaSnapshot(snapshot)
                if (::cockpitCoordinator.isInitialized) {
                    cockpitCoordinator.onProviderQuotaChanged(snapshot)
                }
            }
        ).apply {
            restore(edgeStore.loadProviderQuotaSnapshot())
        }

        val initialRoutes = edgeStore.loadModelRoleRoutes()
        llmEngine = DualLlmEngine(
            httpClientProvider = { proxyManager.getOrCreateOkHttpClient() },
            runtimeConfig = edgeStore.loadAiRuntimeConfig(),
            roleOverrides = initialRoutes.mapValues { it.value.primary },
            roleRoutes = initialRoutes,
            quotaTracker = quotaTracker
        )

        transportClient = OmsTransportClient(this, repository)
        chatRepository = ChatMemoryRepository(this)
        cockpitCoordinator = CockpitRuntimeCoordinator(
            appContext = this,
            chatRepo = chatRepository,
            streamRepo = repository,
            edgeStore = edgeStore,
            proxyManager = proxyManager,
            llmEngine = llmEngine,
            transportClient = transportClient
        )
        cockpitCoordinator.start()
        wechatStandby = EdgeWeChatStandbyEngine(
            context = this,
            store = edgeStore,
            streamRepo = repository,
            llmEngine = llmEngine,
            sendHostRpc = { method, params, timeoutMs ->
                transportClient.callHostRpc(method, params, timeoutMs)
            },
            isRelayConfirmedMacOffline = {
                transportClient.isWanRelayConfirmedHostOffline()
            }
        )

        appScope.launch {
            transportClient.activeTierFlow.collect { tier ->
                wechatStandby.onTransportTierChanged(tier)
            }
        }
        wechatStandby.start()

        NotificationExecutor.ensureChannelsAndTts(this)
        appScope.launch {
            // Warm EdgeSecureStore cache & publish shortcuts off Main Thread so cold background restarts never ANR
            runCatching { edgeStore.loadClawBotAuth() }
            runCatching { ShareReceiverActivity.publishDirectShareShortcuts(this@OmsApplication) }
        }
        transportClient.startAutoConnect()
        WanMailboxWakeJobService.schedulePeriodicWake(this)
    }

    fun reloadEdgeRuntimeFromStore() {
        val (bootNodes, subUrls, regionPrefs) = edgeStore.loadProxyBootstrapConfig()
        val (userProxyMode, userPinnedNode) = edgeStore.loadProxyUserPolicy()
        proxyManager.router.updatePreferRegions(regionPrefs.first)
        proxyManager.setRoutingPolicyAndEvict(userProxyMode, userPinnedNode)
        if (bootNodes.isNotEmpty() || subUrls.isNotEmpty()) {
            proxyManager.applySyncedConfig(bootNodes, subUrls, refreshSubscriptionsInBackground = true)
        }
        llmEngine.runtimeConfig = edgeStore.loadAiRuntimeConfig()
        cockpitCoordinator.reloadModelRoleSelectionsFromStore()
        transportClient.onWanRelayConfigUpdated()
        cockpitCoordinator.refreshProxyUiState()
        wechatStandby.refreshState()
    }
}
