package com.oms.client.edge

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.oms.core.ai.AiModelCatalog
import com.oms.core.ai.ContextCapsule
import com.oms.core.ai.EdgeAiRuntimeConfig
import com.oms.core.ai.MiniJson
import com.oms.core.ai.ModelCatalogItem
import com.oms.core.ai.ModelCatalogRegistry
import com.oms.core.ai.ModelRoleCategory
import com.oms.core.ai.ModelRoleRoute
import com.oms.core.ai.ProviderEndpointConfig
import com.oms.core.ai.ProviderQuotaHealthTracker
import com.oms.core.ai.ProviderQuotaSnapshot
import com.oms.core.ai.ProxyNodeCodec
import com.oms.core.ai.VaultCandidateNote
import com.oms.core.proxy.DEFAULT_MAX_PREFER_LATENCY_MS
import com.oms.core.proxy.DEFAULT_PREFER_REGIONS
import com.oms.core.proxy.LEGACY_DEFAULT_PREFER_REGIONS
import com.oms.core.proxy.ProxyNode
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class ClawBotAuthConfig(
    val botToken: String,
    val baseUrl: String,
    val botId: String,
    val userId: String
)

data class WanRelayStoredConfig(
    val enabled: Boolean,
    val wssUrl: String,
    val authToken: String,
    val caCertPem: String = ""
)

data class WeChatCursorState(
    val updatesBuf: String = "",
    val recipientUserId: String = "",
    val contextToken: String = "",
    val contextSourceTimeMs: Long = 0L,
    val macSleepingConfirmed: Boolean = false,
    val cursorAdvancedByPhone: Boolean = false,
    val updatedAtMs: Long = 0L
)

data class PendingProcessedArticle(
    val messageKey: String,
    val senderId: String,
    val url: String,
    val title: String,
    val author: String,
    val publishDate: String,
    val digest: String,
    val userNotes: String,
    val englishSlug: String,
    val triage: String,
    val extractionQualityStatus: String,
    val rawMarkdownBody: String,
    val wechatReplyText: String,
    val companionNoteMarkdown: String,
    val replyDeliveredToWeChat: Boolean,
    val modelUsed: String,
    val createdAtMs: Long
)

data class PendingDeferredMessage(
    val messageKey: String,
    val rawPayloadJson: String
)

/**
 * Hardware-backed AndroidKeyStore AES-GCM encrypted store for Edge Proxy subscriptions,
 * OpenAI/Gemini API keys, WeChat ClawBot credentials, cursor state, Context Capsule, and offline handoff queue.
 */
class EdgeSecureStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("oms_edge_secure_v2", Context.MODE_PRIVATE)
    private val lock = Any()
    @Volatile
    private var cachedSecretKey: SecretKey? = null
    // Keyed by prefKey -> (rawCipherText to parsedMap) so repeated reads avoid AndroidKeyStore Binder IPC & JSON re-parse.
    private val decryptedObjCache = HashMap<String, Pair<String, Map<String, Any?>>>()
    @Volatile
    private var cachedHasClawBotAuth: Boolean? = null

    companion object {
        private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        private const val KEY_ALIAS = "oms_edge_secure_aes256_v2"
    }

    private fun getOrCreateKey(): SecretKey? {
        cachedSecretKey?.let { return it }
        return try {
            val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
            val existing = (ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
            if (existing != null) {
                cachedSecretKey = existing
                return existing
            }
            val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
            kg.init(
                KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
            )
            kg.generateKey().also { cachedSecretKey = it }
        } catch (_: Throwable) {
            null
        }
    }

    @Suppress("UNCHECKED_CAST")
    private fun writeEncryptedJson(prefKey: String, data: Any?) {
        val plain = MiniJson.stringify(data)
        val key = getOrCreateKey() ?: return
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val ivB64 = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
            val ctB64 = Base64.encodeToString(cipher.doFinal(plain.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
            val encoded = "v2:$ivB64:$ctB64"
            prefs.edit().putString(prefKey, encoded).apply()
            val mapData = (data as? Map<String, Any?>) ?: runCatching { MiniJson.parseObject(plain) }.getOrNull()
            if (mapData != null) {
                decryptedObjCache[prefKey] = encoded to mapData
            } else {
                decryptedObjCache.remove(prefKey)
            }
        } catch (_: Throwable) {
            decryptedObjCache.remove(prefKey)
        }
    }

    private fun readEncryptedJsonObj(prefKey: String): Map<String, Any?>? {
        val raw = prefs.getString(prefKey, null) ?: run {
            decryptedObjCache.remove(prefKey)
            return null
        }
        decryptedObjCache[prefKey]?.let { (cachedRaw, cachedMap) ->
            if (cachedRaw == raw) return cachedMap
        }
        if (!raw.startsWith("v2:")) return null
        val parts = raw.split(':', limit = 3)
        if (parts.size != 3) return null
        val key = getOrCreateKey() ?: return null
        return try {
            val iv = Base64.decode(parts[1], Base64.NO_WRAP)
            val ct = Base64.decode(parts[2], Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            val plain = String(cipher.doFinal(ct), Charsets.UTF_8)
            MiniJson.parseObject(plain).also { parsed ->
                decryptedObjCache[prefKey] = raw to parsed
            }
        } catch (_: Throwable) {
            null
        }
    }

    /**
     * Lock-free, IPC-free check safe to call on Android Main Thread (e.g. ForegroundService notifications).
     */
    fun hasClawBotAuthFast(): Boolean = cachedHasClawBotAuth ?: false

    @Suppress("UNCHECKED_CAST")
    fun saveSyncedEdgeConfig(rawParamsJson: String) = synchronized(lock) {
        val m = MiniJson.parseObject(rawParamsJson)
        writeEncryptedJson("edge_config", m)
        val cm = m["clawbotAuth"] as? Map<String, Any?>
        cachedHasClawBotAuth = !cm?.get("botToken")?.toString()?.trim().isNullOrEmpty()
        val ssidHint = m["pairedLanSsidHint"]?.toString()?.trim().orEmpty()
        if (ssidHint.isNotEmpty()) {
            prefs.edit().putString("paired_lan_ssid_hint", ssidHint).apply()
        }
    }

    @Suppress("UNCHECKED_CAST")
    fun loadProxyBootstrapConfig(): Triple<List<ProxyNode>, List<String>, Pair<String, Double>> = synchronized(lock) {
        val m = readEncryptedJsonObj("edge_config")
            ?: return Triple(emptyList(), emptyList(), DEFAULT_PREFER_REGIONS to DEFAULT_MAX_PREFER_LATENCY_MS)
        val nodes = (m["bootstrapNodes"] as? List<*>)?.let { ProxyNodeCodec.fromJsonList(it) } ?: emptyList()
        val urls = (m["subscriptionUrls"] as? List<*>)?.mapNotNull { it?.toString()?.trim()?.takeIf(String::isNotEmpty) } ?: emptyList()
        val rawPrefer = m["preferRegions"]?.toString()?.trim().orEmpty()
        val prefer = if (rawPrefer.isEmpty() || rawPrefer == LEGACY_DEFAULT_PREFER_REGIONS) {
            DEFAULT_PREFER_REGIONS
        } else {
            rawPrefer
        }
        val maxLat = (m["maxPreferredLatencyMs"] as? Number)?.toDouble() ?: DEFAULT_MAX_PREFER_LATENCY_MS
        Triple(nodes, urls, prefer to maxLat)
    }

    @Suppress("UNCHECKED_CAST")
    fun loadAiRuntimeConfig(): EdgeAiRuntimeConfig = synchronized(lock) {
        val m = readEncryptedJsonObj("edge_config") ?: return EdgeAiRuntimeConfig()
        fun parseProv(key: String, defFast: String, defPro: String, defReason: String): ProviderEndpointConfig? {
            val pm = m[key] as? Map<String, Any?> ?: return null
            val apiKey = pm["apiKey"]?.toString()?.trim().orEmpty()
            if (apiKey.isEmpty()) return null
            return ProviderEndpointConfig(
                providerId = pm["providerId"]?.toString() ?: key,
                baseUrl = pm["baseUrl"]?.toString().orEmpty(),
                apiKey = apiKey,
                fastModel = pm["fastModel"]?.toString()?.ifBlank { defFast } ?: defFast,
                flagshipModel = pm["flagshipModel"]?.toString()?.ifBlank { defPro } ?: defPro,
                reasoningModel = pm["reasoningModel"]?.toString()?.ifBlank { defReason } ?: defReason,
                liveModel = pm["liveModel"]?.toString().orEmpty(),
                transcribeModel = pm["transcribeModel"]?.toString().orEmpty()
            )
        }
        EdgeAiRuntimeConfig(
            openai = parseProv("openai", AiModelCatalog.OPENAI_SOL, AiModelCatalog.OPENAI_SOL, AiModelCatalog.OPENAI_ASTRA),
            gemini = parseProv("gemini", AiModelCatalog.GEMINI_FLASH, AiModelCatalog.GEMINI_ARGON, AiModelCatalog.GEMINI_ARGON),
            domesticFallback = parseProv("domesticFallback", "deepseek-chat", "deepseek-chat", "deepseek-reasoner")
        )
    }

    @Suppress("UNCHECKED_CAST")
    fun loadClawBotAuth(): ClawBotAuthConfig? = synchronized(lock) {
        val m = readEncryptedJsonObj("edge_config") ?: run {
            cachedHasClawBotAuth = false
            return null
        }
        val cm = m["clawbotAuth"] as? Map<String, Any?> ?: run {
            cachedHasClawBotAuth = false
            return null
        }
        val tok = cm["botToken"]?.toString()?.trim().orEmpty()
        if (tok.isEmpty()) {
            cachedHasClawBotAuth = false
            return null
        }
        cachedHasClawBotAuth = true
        ClawBotAuthConfig(
            botToken = tok,
            baseUrl = cm["baseUrl"]?.toString()?.ifBlank { "https://ilinkai.weixin.qq.com" } ?: "https://ilinkai.weixin.qq.com",
            botId = cm["botId"]?.toString().orEmpty(),
            userId = cm["userId"]?.toString().orEmpty()
        )
    }

    @Suppress("UNCHECKED_CAST")
    fun loadWanRelayConfig(): WanRelayStoredConfig? = synchronized(lock) {
        val m = readEncryptedJsonObj("edge_config") ?: return null
        val wm = m["wanRelay"] as? Map<String, Any?> ?: return null
        val wssUrl = wm["wssUrl"]?.toString()?.trim().orEmpty()
        val authToken = wm["authToken"]?.toString()?.trim().orEmpty()
        if (wssUrl.isEmpty() || authToken.isEmpty()) return null
        val enabled = wm["enabled"] as? Boolean ?: true
        WanRelayStoredConfig(
            enabled = enabled,
            wssUrl = wssUrl,
            authToken = authToken,
            caCertPem = wm["caCertPem"]?.toString()?.trim().orEmpty()
        )
    }

    fun getPairedLanSsidHint(): String = prefs.getString("paired_lan_ssid_hint", "") ?: ""

    fun updatePairedLanSsidHint(ssid: String) {
        val clean = ssid.trim().removeSurrounding("\"")
        if (clean.isNotEmpty() && clean != "<unknown ssid>") {
            prefs.edit().putString("paired_lan_ssid_hint", clean).apply()
        }
    }

    fun isForceAwayStandbyEnabled(): Boolean = prefs.getBoolean("force_away_standby", false)

    fun setForceAwayStandbyEnabled(enabled: Boolean) {
        prefs.edit().putBoolean("force_away_standby", enabled).apply()
    }

    fun isStandbyFeatureEnabled(): Boolean = prefs.getBoolean("edge_wechat_standby_enabled", true)

    fun setStandbyFeatureEnabled(enabled: Boolean) {
        prefs.edit().putBoolean("edge_wechat_standby_enabled", enabled).apply()
    }

    fun saveContextCapsule(rawJson: String) = synchronized(lock) {
        writeEncryptedJson("context_capsule", MiniJson.parseObject(rawJson))
    }

    @Suppress("UNCHECKED_CAST")
    fun loadContextCapsule(): ContextCapsule = synchronized(lock) {
        val m = readEncryptedJsonObj("context_capsule") ?: return ContextCapsule()
        val warnings = (m["analysisWarnings"] as? List<*>)?.mapNotNull { it?.toString() } ?: emptyList()
        val candidates = (m["matchedCandidates"] as? List<*>)?.mapNotNull { item ->
            val cm = item as? Map<String, Any?> ?: return@mapNotNull null
            VaultCandidateNote(
                title = cm["title"]?.toString().orEmpty(),
                wikiLink = cm["wikiLink"]?.toString().orEmpty(),
                excerpt = cm["excerpt"]?.toString().orEmpty()
            )
        } ?: emptyList()
        val mem = (m["recentWorkingMemory"] as? List<*>)?.mapNotNull { it?.toString() } ?: emptyList()
        ContextCapsule(
            revision = m["revision"]?.toString().orEmpty(),
            generatedAtIso = m["generatedAtIso"]?.toString().orEmpty(),
            nowSummary = m["nowSummary"]?.toString().orEmpty(),
            queueSummary = m["queueSummary"]?.toString().orEmpty(),
            topicsOverview = m["topicsOverview"]?.toString().orEmpty(),
            analysisBackgroundFormatted = m["analysisBackgroundFormatted"]?.toString().orEmpty(),
            analysisWarnings = warnings,
            matchedCandidates = candidates,
            recentWorkingMemory = mem
        )
    }

    fun loadCursorState(): WeChatCursorState = synchronized(lock) {
        val m = readEncryptedJsonObj("wechat_cursor") ?: return WeChatCursorState()
        WeChatCursorState(
            updatesBuf = m["updatesBuf"]?.toString().orEmpty(),
            recipientUserId = m["recipientUserId"]?.toString().orEmpty(),
            contextToken = m["contextToken"]?.toString().orEmpty(),
            contextSourceTimeMs = (m["contextSourceTimeMs"] as? Number)?.toLong() ?: 0L,
            macSleepingConfirmed = m["macSleepingConfirmed"] == true,
            cursorAdvancedByPhone = m["cursorAdvancedByPhone"] == true,
            updatedAtMs = (m["updatedAtMs"] as? Number)?.toLong() ?: 0L
        )
    }

    fun saveCursorState(state: WeChatCursorState) = synchronized(lock) {
        writeEncryptedJson(
            "wechat_cursor",
            linkedMapOf(
                "updatesBuf" to state.updatesBuf,
                "recipientUserId" to state.recipientUserId,
                "contextToken" to state.contextToken,
                "contextSourceTimeMs" to state.contextSourceTimeMs,
                "macSleepingConfirmed" to state.macSleepingConfirmed,
                "cursorAdvancedByPhone" to state.cursorAdvancedByPhone,
                "updatedAtMs" to state.updatedAtMs
            )
        )
    }

    fun updateCursorFromMacCheckpoint(rawJson: String) = synchronized(lock) {
        val m = MiniJson.parseObject(rawJson)
        val cur = loadCursorState()
        // Do not overwrite un-handed-off phone cursor progress before reconnect handoff finishes
        if (cur.cursorAdvancedByPhone || hasPendingHandoffItems()) {
            if (m["macSleeping"] == true) {
                saveCursorState(cur.copy(macSleepingConfirmed = true))
            }
            return@synchronized
        }
        val incomingTime = (m["contextSourceTimeMs"] as? Number)?.toLong() ?: 0L
        val keepNewerCtx = incomingTime >= cur.contextSourceTimeMs || !m["contextToken"]?.toString().isNullOrBlank()
        saveCursorState(
            WeChatCursorState(
                updatesBuf = m["updatesBuf"]?.toString() ?: cur.updatesBuf,
                recipientUserId = m["recipientUserId"]?.toString()?.ifBlank { cur.recipientUserId } ?: cur.recipientUserId,
                contextToken = if (keepNewerCtx) (m["contextToken"]?.toString() ?: cur.contextToken) else cur.contextToken,
                contextSourceTimeMs = maxOf(cur.contextSourceTimeMs, incomingTime),
                macSleepingConfirmed = m["macSleeping"] == true,
                cursorAdvancedByPhone = false,
                updatedAtMs = System.currentTimeMillis()
            )
        )
    }

    @Suppress("UNCHECKED_CAST")
    fun loadPendingStandbyQueue(): Pair<List<PendingProcessedArticle>, List<PendingDeferredMessage>> = synchronized(lock) {
        val m = readEncryptedJsonObj("pending_standby_handoff") ?: return emptyList<PendingProcessedArticle>() to emptyList()
        val articles = (m["articles"] as? List<*>)?.mapNotNull { raw ->
            val am = raw as? Map<String, Any?> ?: return@mapNotNull null
            PendingProcessedArticle(
                messageKey = am["messageKey"]?.toString().orEmpty(),
                senderId = am["senderId"]?.toString().orEmpty(),
                url = am["url"]?.toString().orEmpty(),
                title = am["title"]?.toString().orEmpty(),
                author = am["author"]?.toString().orEmpty(),
                publishDate = am["publishDate"]?.toString().orEmpty(),
                digest = am["digest"]?.toString().orEmpty(),
                userNotes = am["userNotes"]?.toString().orEmpty(),
                englishSlug = am["englishSlug"]?.toString().orEmpty(),
                triage = am["triage"]?.toString() ?: "process_later",
                extractionQualityStatus = am["extractionQualityStatus"]?.toString() ?: "complete",
                rawMarkdownBody = am["rawMarkdownBody"]?.toString().orEmpty(),
                wechatReplyText = am["wechatReplyText"]?.toString().orEmpty(),
                companionNoteMarkdown = am["companionNoteMarkdown"]?.toString().orEmpty(),
                replyDeliveredToWeChat = am["replyDeliveredToWeChat"] == true,
                modelUsed = am["modelUsed"]?.toString().orEmpty(),
                createdAtMs = (am["createdAtMs"] as? Number)?.toLong() ?: 0L
            )
        } ?: emptyList()

        val deferred = (m["deferred"] as? List<*>)?.mapNotNull { raw ->
            val dm = raw as? Map<String, Any?> ?: return@mapNotNull null
            PendingDeferredMessage(
                messageKey = dm["messageKey"]?.toString().orEmpty(),
                rawPayloadJson = dm["rawPayloadJson"]?.toString().orEmpty()
            )
        } ?: emptyList()

        articles to deferred
    }

    fun hasPendingHandoffItems(): Boolean = synchronized(lock) {
        val (a, d) = loadPendingStandbyQueue()
        a.isNotEmpty() || d.isNotEmpty()
    }

    fun appendPendingProcessedArticle(article: PendingProcessedArticle) = synchronized(lock) {
        val (curA, curD) = loadPendingStandbyQueue()
        if (curA.any { it.messageKey == article.messageKey }) return@synchronized
        savePendingQueueInternal(curA + article, curD)
    }

    fun appendPendingDeferredMessage(msg: PendingDeferredMessage) = synchronized(lock) {
        val (curA, curD) = loadPendingStandbyQueue()
        if (curD.any { it.messageKey == msg.messageKey }) return@synchronized
        savePendingQueueInternal(curA, curD + msg)
    }

    fun clearPendingStandbyQueue() = synchronized(lock) {
        savePendingQueueInternal(emptyList(), emptyList())
        val cur = loadCursorState()
        saveCursorState(cur.copy(cursorAdvancedByPhone = false, macSleepingConfirmed = false))
    }

    private fun savePendingQueueInternal(
        articles: List<PendingProcessedArticle>,
        deferred: List<PendingDeferredMessage>
    ) {
        writeEncryptedJson(
            "pending_standby_handoff",
            linkedMapOf(
                "articles" to articles.map { a ->
                    linkedMapOf(
                        "messageKey" to a.messageKey,
                        "senderId" to a.senderId,
                        "url" to a.url,
                        "title" to a.title,
                        "author" to a.author,
                        "publishDate" to a.publishDate,
                        "digest" to a.digest,
                        "userNotes" to a.userNotes,
                        "englishSlug" to a.englishSlug,
                        "triage" to a.triage,
                        "extractionQualityStatus" to a.extractionQualityStatus,
                        "rawMarkdownBody" to a.rawMarkdownBody,
                        "wechatReplyText" to a.wechatReplyText,
                        "companionNoteMarkdown" to a.companionNoteMarkdown,
                        "replyDeliveredToWeChat" to a.replyDeliveredToWeChat,
                        "modelUsed" to a.modelUsed,
                        "createdAtMs" to a.createdAtMs
                    )
                },
                "deferred" to deferred.map { d ->
                    linkedMapOf(
                        "messageKey" to d.messageKey,
                        "rawPayloadJson" to d.rawPayloadJson
                    )
                }
            )
        )
    }

    // =========================================================================
    // v2.1: Proxy Routing Policy, Categorized Model Overrides & Workspace Cache
    // =========================================================================

    fun loadProxyUserPolicy(): Pair<String, String?> {
        val mode = prefs.getString("proxy_user_routing_mode", "rule") ?: "rule"
        val pinned = prefs.getString("proxy_user_pinned_key", null)?.takeIf { it.isNotBlank() }
        return mode to pinned
    }

    fun saveProxyUserPolicy(mode: String, pinnedKey: String?) {
        prefs.edit()
            .putString("proxy_user_routing_mode", mode.lowercase())
            .putString("proxy_user_pinned_key", pinnedKey ?: "")
            .apply()
    }

    private fun isValidSelectionKey(raw: String): Boolean {
        val v = raw.trim()
        if (v.isEmpty()) return false
        val prov = v.substringBefore(':', "")
        val mod = v.substringAfter(':', v)
        return !ModelCatalogRegistry.shouldHideLegacyOrDatedModel(prov, mod)
    }

    @Suppress("UNCHECKED_CAST")
    fun loadModelRoleRoutes(): Map<ModelRoleCategory, ModelRoleRoute> {
        val defaults = ModelCatalogRegistry.defaultRoleRoutes().toMutableMap()
        val rawV2 = prefs.getString("model_role_routes_v2", null)
        if (!rawV2.isNullOrBlank()) {
            runCatching {
                val map = MiniJson.parseObject(rawV2)
                for (cat in ModelRoleCategory.values()) {
                    val entry = map[cat.name]
                    when (entry) {
                        is Map<*, *> -> {
                            val prim = entry["primary"]?.toString()?.trim().orEmpty()
                            val hasFallbackKey = entry.containsKey("fallback")
                            val rawFb = entry["fallback"]?.toString()?.trim().orEmpty()
                            val resolvedPrim = if (isValidSelectionKey(prim)) prim else cat.defaultSelection
                            val resolvedFb = when {
                                !hasFallbackKey -> cat.defaultFallback?.takeIf { it != resolvedPrim }
                                rawFb.isEmpty() -> null
                                isValidSelectionKey(rawFb) && rawFb != resolvedPrim -> rawFb
                                else -> cat.defaultFallback?.takeIf { it != resolvedPrim }
                            }
                            defaults[cat] = ModelRoleRoute(primary = resolvedPrim, fallback = resolvedFb)
                        }
                        is String -> {
                            if (isValidSelectionKey(entry)) {
                                defaults[cat] = ModelRoleRoute(
                                    primary = entry.trim(),
                                    fallback = cat.defaultFallback?.takeIf { it != entry.trim() }
                                )
                            }
                        }
                    }
                }
            }
            return defaults
        }

        // Seamless migration from legacy v1 single-string role selections
        val rawV1 = prefs.getString("model_role_selections_v1", null) ?: return defaults
        runCatching {
            val map = MiniJson.parseObject(rawV1)
            for (cat in ModelRoleCategory.values()) {
                val v = map[cat.name]?.toString()?.trim().orEmpty()
                if (isValidSelectionKey(v)) {
                    defaults[cat] = ModelRoleRoute(
                        primary = v,
                        fallback = cat.defaultFallback?.takeIf { it != v }
                    )
                }
            }
        }
        return defaults
    }

    fun saveModelRoleRoutes(routes: Map<ModelRoleCategory, ModelRoleRoute>) {
        val outV2 = LinkedHashMap<String, Any?>()
        val outV1 = LinkedHashMap<String, Any?>()
        for ((k, route) in routes) {
            outV2[k.name] = linkedMapOf(
                "primary" to route.primary,
                "fallback" to (route.fallback ?: "")
            )
            outV1[k.name] = route.primary
        }
        prefs.edit()
            .putString("model_role_routes_v2", MiniJson.stringify(outV2))
            .putString("model_role_selections_v1", MiniJson.stringify(outV1))
            .apply()
    }

    fun loadModelRoleSelections(): Map<ModelRoleCategory, String> =
        loadModelRoleRoutes().mapValues { it.value.primary }

    fun saveModelRoleSelections(selections: Map<ModelRoleCategory, String>) {
        val current = loadModelRoleRoutes().toMutableMap()
        for ((k, prim) in selections) {
            val existingFb = current[k]?.fallback?.takeIf { it != prim }
            current[k] = ModelRoleRoute(primary = prim, fallback = existingFb)
        }
        saveModelRoleRoutes(current)
    }

    fun loadProviderQuotaSnapshot(): ProviderQuotaSnapshot {
        val raw = prefs.getString("provider_quota_health_v1", null) ?: return ProviderQuotaSnapshot()
        return runCatching {
            ProviderQuotaHealthTracker.snapshotFromJsonMap(MiniJson.parseObject(raw))
        }.getOrDefault(ProviderQuotaSnapshot())
    }

    fun saveProviderQuotaSnapshot(snapshot: ProviderQuotaSnapshot) {
        val json = MiniJson.stringify(ProviderQuotaHealthTracker.snapshotToJsonMap(snapshot))
        prefs.edit().putString("provider_quota_health_v1", json).apply()
    }

    @Suppress("UNCHECKED_CAST")
    fun loadCachedModelCatalog(): Pair<List<ModelCatalogItem>, Long> {
        val refreshedAt = prefs.getLong("model_catalog_refreshed_at", 0L)
        val raw = prefs.getString("model_catalog_cache_v1", null)
            ?: return ModelCatalogRegistry.BUILTIN_PRESETS to refreshedAt
        return runCatching {
            val obj = MiniJson.parseObject(raw)
            val list = obj["items"] as? List<*> ?: return ModelCatalogRegistry.BUILTIN_PRESETS to refreshedAt
            val parsed = list.mapNotNull { entry ->
                val m = entry as? Map<String, Any?> ?: return@mapNotNull null
                val prov = m["providerId"]?.toString().orEmpty()
                val id = m["modelId"]?.toString().orEmpty()
                if (prov.isEmpty() || id.isEmpty()) return@mapNotNull null
                val cats = (m["categories"] as? List<*>)?.mapNotNull { cName ->
                    runCatching { ModelRoleCategory.valueOf(cName.toString()) }.getOrNull()
                }?.toSet() ?: emptySet()
                if (cats.isEmpty()) return@mapNotNull null
                ModelCatalogItem(
                    providerId = prov,
                    modelId = id,
                    label = m["label"]?.toString()?.ifBlank { id } ?: id,
                    description = m["description"]?.toString().orEmpty(),
                    categories = cats,
                    isLiveDiscovered = m["isLiveDiscovered"] == true
                )
            }
            val cleaned = ModelCatalogRegistry.filterCleanCatalog(parsed)
            (if (cleaned.isNotEmpty()) cleaned else ModelCatalogRegistry.BUILTIN_PRESETS) to refreshedAt
        }.getOrDefault(ModelCatalogRegistry.BUILTIN_PRESETS to refreshedAt)
    }

    fun saveCachedModelCatalog(items: List<ModelCatalogItem>, refreshedAtMs: Long) {
        val serialized = linkedMapOf(
            "items" to items.map { item ->
                linkedMapOf(
                    "providerId" to item.providerId,
                    "modelId" to item.modelId,
                    "label" to item.label,
                    "description" to item.description,
                    "categories" to item.categories.map { it.name },
                    "isLiveDiscovered" to item.isLiveDiscovered
                )
            }
        )
        prefs.edit()
            .putString("model_catalog_cache_v1", MiniJson.stringify(serialized))
            .putLong("model_catalog_refreshed_at", refreshedAtMs)
            .apply()
    }

    fun saveCachedWorkspaceCatalogJson(rawJson: String) {
        prefs.edit().putString("agent_workspace_catalog_cache", rawJson).apply()
    }

    fun loadCachedWorkspaceCatalogJson(): String? =
        prefs.getString("agent_workspace_catalog_cache", null)

    fun saveCachedChisuCatalogJson(rawJson: String) {
        prefs.edit().putString("chisu_articles_catalog_cache_v1", rawJson).apply()
    }

    fun loadCachedChisuCatalogJson(): String? =
        prefs.getString("chisu_articles_catalog_cache_v1", null)

    fun saveLiveVoiceName(mode: com.oms.core.ai.RealtimeBackendMode, voiceId: String) {
        val key = if (mode == com.oms.core.ai.RealtimeBackendMode.OPENAI_WALK_TALK) {
            "live_voice_openai_v1"
        } else {
            "live_voice_gemini_v1"
        }
        val valid = com.oms.core.ai.RealtimeVoiceCatalog.resolveVoice(mode, voiceId).id
        prefs.edit().putString(key, valid).apply()
    }

    fun loadLiveVoiceName(mode: com.oms.core.ai.RealtimeBackendMode): String {
        val key = if (mode == com.oms.core.ai.RealtimeBackendMode.OPENAI_WALK_TALK) {
            "live_voice_openai_v1"
        } else {
            "live_voice_gemini_v1"
        }
        return com.oms.core.ai.RealtimeVoiceCatalog.resolveVoice(mode, prefs.getString(key, null)).id
    }

    private fun loadAllAgentDraftsMap(): LinkedHashMap<String, String> {
        val raw = prefs.getString("agent_session_drafts_v1", null) ?: return LinkedHashMap()
        val out = LinkedHashMap<String, String>()
        runCatching {
            val parsed = MiniJson.parseObject(raw)
            for ((k, v) in parsed) {
                val s = v?.toString().orEmpty()
                if (k.isNotBlank() && s.isNotEmpty()) {
                    out[k] = s
                }
            }
        }
        return out
    }

    fun loadAgentDraft(draftKey: String): String {
        val k = draftKey.trim()
        if (k.isEmpty()) return ""
        return loadAllAgentDraftsMap()[k].orEmpty()
    }

    fun hasAgentDraft(draftKey: String): Boolean = loadAgentDraft(draftKey).isNotBlank()

    fun saveAgentDraft(draftKey: String, text: String) {
        val k = draftKey.trim()
        if (k.isEmpty()) return
        val map = loadAllAgentDraftsMap()
        if (text.isEmpty()) {
            map.remove(k)
        } else {
            // Re-insert so most recently edited draft stays at the end; cap at 40 entries
            map.remove(k)
            map[k] = text.take(8000)
            while (map.size > 40) {
                val oldestKey = map.keys.firstOrNull() ?: break
                map.remove(oldestKey)
            }
        }
        prefs.edit().putString("agent_session_drafts_v1", MiniJson.stringify(map)).apply()
    }

    /**
     * Resolves a synced contact name (e.g. "老婆") or raw number from the synced Mac `edge.config.sync` snapshot.
     * Returns Pair(phoneNumber, preferredSimSlot) if matched.
     */
    fun resolveContact(nameOrNumber: String): Pair<String, String>? {
        val raw = nameOrNumber.trim()
        if (raw.isEmpty()) return null
        val cfgRaw = prefs.getString("synced_edge_config_v1", null)
        if (!cfgRaw.isNullOrBlank()) {
            runCatching {
                val root = MiniJson.parseObject(cfgRaw)
                val contacts = root["contacts"] as? Map<*, *>
                if (contacts != null) {
                    for ((k, v) in contacts) {
                        val name = k?.toString()?.trim().orEmpty()
                        val entry = v as? Map<*, *> ?: continue
                        val num = entry["number"]?.toString()?.trim().orEmpty()
                        val sim = entry["sim"]?.toString()?.trim().orEmpty()
                        if (num.isNotEmpty() && (name.equals(raw, ignoreCase = true) || raw.contains(name))) {
                            return num to sim
                        }
                    }
                }
            }
        }
        val digits = raw.replace(Regex("""[^\d+*#]"""), "")
        return if (digits.length >= 3) digits to "" else null
    }

    fun loadPinnedWebApps(): List<com.oms.client.ui.cockpit.PinnedWebAppItem> {
        val raw = prefs.getString("pinned_web_apps_v1", null) ?: return emptyList()
        return runCatching {
            val arr = org.json.JSONArray(raw)
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                val url = o.optString("url", "").trim()
                if (url.isBlank()) return@mapNotNull null
                com.oms.client.ui.cockpit.PinnedWebAppItem(
                    id = o.optString("id", "web_$i"),
                    name = o.optString("name", url),
                    url = url,
                    tag = o.optString("tag", "自定义应用"),
                    isBuiltin = false
                )
            }
        }.getOrDefault(emptyList())
    }

    fun savePinnedWebApps(items: List<com.oms.client.ui.cockpit.PinnedWebAppItem>) {
        val arr = org.json.JSONArray()
        items.filterNot { it.isBuiltin }.take(30).forEach { item ->
            arr.put(
                org.json.JSONObject()
                    .put("id", item.id)
                    .put("name", item.name)
                    .put("url", item.url)
                    .put("tag", item.tag)
            )
        }
        prefs.edit().putString("pinned_web_apps_v1", arr.toString()).apply()
    }

    // =========================================================================
    // v3.5 Layout Preferences (Workbench Matrix, Project Tree Fold, Mission Grouping)
    // =========================================================================

    fun isWorkbenchMatrixExpanded(): Boolean =
        prefs.getBoolean("ui_workbench_matrix_expanded_v1", true)

    fun setWorkbenchMatrixExpanded(expanded: Boolean) {
        prefs.edit().putBoolean("ui_workbench_matrix_expanded_v1", expanded).apply()
    }

    fun isMissionGroupedByProject(): Boolean =
        prefs.getBoolean("ui_mission_grouped_by_project_v1", true)

    fun setMissionGroupedByProject(grouped: Boolean) {
        prefs.edit().putBoolean("ui_mission_grouped_by_project_v1", grouped).apply()
    }

    fun loadExpandedProjectPaths(scopeKey: String): Set<String>? {
        val raw = prefs.getString("ui_expanded_projects_${scopeKey}_v1", null) ?: return null
        return runCatching {
            val arr = org.json.JSONArray(raw)
            buildSet {
                for (i in 0 until arr.length()) {
                    val v = arr.optString(i, "").trim()
                    if (v.isNotEmpty()) add(v)
                }
            }
        }.getOrNull()
    }

    fun saveExpandedProjectPaths(scopeKey: String, paths: Set<String>) {
        val arr = org.json.JSONArray()
        paths.forEach { arr.put(it) }
        prefs.edit().putString("ui_expanded_projects_${scopeKey}_v1", arr.toString()).apply()
    }

    // =========================================================================
    // v3.6 Web App Hub Proxy Mode, Automation Playbooks & Multi-Agent Selection
    // =========================================================================

    fun getWebAppProxyMode(): String =
        prefs.getString("web_app_proxy_mode_v1", "SMART") ?: "SMART"

    fun setWebAppProxyMode(mode: String) {
        prefs.edit().putString("web_app_proxy_mode_v1", mode).apply()
    }

    fun getSelectedMissionAgent(): String =
        prefs.getString("ui_mission_selected_agent_v1", "codex") ?: "codex"

    fun setSelectedMissionAgent(backend: String) {
        prefs.edit().putString("ui_mission_selected_agent_v1", backend).apply()
    }

    fun loadAutomationPlaybooksJson(): String? =
        prefs.getString("web_app_automation_playbooks_v1", null)

    fun saveAutomationPlaybooksJson(json: String) {
        prefs.edit().putString("web_app_automation_playbooks_v1", json).apply()
    }

    // =========================================================================
    // v3.6.1 Browser Auto-Curate Toggle, Deduplication Set & Offline Queue
    // =========================================================================

    fun isBrowserAutoCurateEnabled(): Boolean =
        prefs.getBoolean("web_app_auto_curate_enabled_v1", false)

    fun setBrowserAutoCurateEnabled(enabled: Boolean) {
        prefs.edit().putBoolean("web_app_auto_curate_enabled_v1", enabled).apply()
    }

    fun getBrowserAutoCurateDwellSec(): Int =
        prefs.getInt("web_app_auto_curate_dwell_sec_v1", 15).coerceIn(8, 60)

    fun setBrowserAutoCurateDwellSec(seconds: Int) {
        prefs.edit().putInt("web_app_auto_curate_dwell_sec_v1", seconds.coerceIn(8, 60)).apply()
    }

    fun loadCuratedBrowserUrls(): Set<String> = synchronized(lock) {
        val raw = prefs.getString("web_app_curated_urls_v1", null) ?: return emptySet()
        return runCatching {
            val arr = org.json.JSONArray(raw)
            buildSet {
                for (i in 0 until arr.length()) {
                    val u = arr.optString(i, "").trim()
                    if (u.isNotEmpty()) add(u)
                }
            }
        }.getOrDefault(emptySet())
    }

    fun markBrowserUrlCurated(canonicalUrl: String) = synchronized(lock) {
        val clean = canonicalUrl.trim()
        if (clean.isEmpty()) return@synchronized
        val next = (listOf(clean) + loadCuratedBrowserUrls().filterNot { it == clean }).take(300)
        val arr = org.json.JSONArray()
        next.forEach { arr.put(it) }
        prefs.edit().putString("web_app_curated_urls_v1", arr.toString()).apply()
    }

    fun enqueuePendingBrowserCurate(payload: org.json.JSONObject) = synchronized(lock) {
        val url = payload.optString("url", "").trim()
        if (url.isEmpty()) return@synchronized
        val existingRaw = prefs.getString("web_app_pending_curates_v1", null)
        val nextList = mutableListOf<org.json.JSONObject>()
        nextList.add(payload)
        if (!existingRaw.isNullOrBlank()) {
            runCatching {
                val arr = org.json.JSONArray(existingRaw)
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    if (o.optString("url", "") != url) nextList.add(o)
                }
            }
        }
        val out = org.json.JSONArray()
        nextList.take(30).forEach { out.put(it) }
        prefs.edit().putString("web_app_pending_curates_v1", out.toString()).apply()
    }

    fun drainPendingBrowserCurates(): List<org.json.JSONObject> = synchronized(lock) {
        val raw = prefs.getString("web_app_pending_curates_v1", null) ?: return emptyList()
        prefs.edit().remove("web_app_pending_curates_v1").apply()
        return runCatching {
            val arr = org.json.JSONArray(raw)
            (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
        }.getOrDefault(emptyList())
    }

    fun loadOpenBrowserTabsJson(): String? =
        prefs.getString("web_app_open_tabs_v1", null)

    fun saveOpenBrowserTabsJson(json: String) {
        prefs.edit().putString("web_app_open_tabs_v1", json).apply()
    }
}
