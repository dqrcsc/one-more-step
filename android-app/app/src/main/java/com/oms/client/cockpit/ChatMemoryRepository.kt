package com.oms.client.cockpit

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.oms.client.data.StreamItemModel
import com.oms.client.transport.OmsFrameProtocol
import com.oms.core.ai.ContextCapsule
import com.oms.core.ai.FieldGuideSpecimenCard
import com.oms.core.ai.GroundingSource
import com.oms.core.ai.ProposedAlarmAction
import com.oms.core.ai.ProposedCalendarAction
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

data class ChatThreadModel(
    val threadId: String,
    val title: String,
    val pinned: Boolean,
    val incognito: Boolean,
    val syncedToMac: Boolean,
    val createdAtMs: Long,
    val updatedAtMs: Long
)

data class AssistantRichCardModel(
    val cardId: String,
    val kind: String, // "remote_agent" | "todo_commitment" | "watch_registered" | "vault_hit"
    val title: String,
    val subtitle: String = "",
    val backend: String = "",
    val sessionId: String = "",
    val workspacePath: String = "",
    val status: String = "",
    val extra: String = ""
)

data class ChatMessageModel(
    val messageId: String,
    val threadId: String,
    val role: String, // "user" | "assistant" | "system"
    val content: String,
    val reasoning: String = "",
    val modelUsed: String = "",
    val sources: List<GroundingSource> = emptyList(),
    val calendarActions: List<ProposedCalendarAction> = emptyList(),
    val alarmActions: List<ProposedAlarmAction> = emptyList(),
    val phoneToolActions: List<com.oms.core.ai.ProposedPhoneToolAction> = emptyList(),
    val richCards: List<AssistantRichCardModel> = emptyList(),
    val toolBadges: List<String> = emptyList(),
    val specimenCard: FieldGuideSpecimenCard? = null,
    val imageLocalPath: String? = null,
    val status: String = "DONE", // "STREAMING" | "DONE" | "ERROR"
    val syncedToMac: Boolean = false,
    val createdAtMs: Long
)

data class ChatFtsHit(
    val messageId: String,
    val threadId: String,
    val threadTitle: String,
    val snippet: String,
    val createdAtMs: Long
)

/**
 * Milestone 2 (v2.0): SQLite + FTS4 Full-Text Store for Silky Mobile Chat & 3-Tier Memory Funnel.
 */
data class ChatSyncBatch(val payload: JSONObject, val macId: String,
    val threads: Map<String, String>, val messages: Map<String, String>)

data class PendingMemoryEvolutionRow(
    val opId: String,
    val macId: String,
    val payloadJson: String,
    val createdAtMs: Long
)

class ChatMemoryRepository(context: Context) :
    SQLiteOpenHelper(context.applicationContext, "oms_cockpit_v2.db", null, DB_VERSION) {

    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("oms_cockpit_prefs", Context.MODE_PRIVATE)

    private val _threadsFlow = MutableStateFlow<List<ChatThreadModel>>(emptyList())
    val threadsFlow: StateFlow<List<ChatThreadModel>> = _threadsFlow

    private val _activeThreadIdFlow = MutableStateFlow<String>("")
    val activeThreadIdFlow: StateFlow<String> = _activeThreadIdFlow

    private val _activeMessagesFlow = MutableStateFlow<List<ChatMessageModel>>(emptyList())
    val activeMessagesFlow: StateFlow<List<ChatMessageModel>> = _activeMessagesFlow

    init {
        migrateLegacyProactiveThreadTitle()
        refreshThreads()
        val existingFirst = _threadsFlow.value.firstOrNull { !it.incognito }?.threadId
        if (existingFirst != null) {
            selectThread(existingFirst)
        } else {
            createNewThread(incognito = false)
        }
    }

    @Synchronized
    private fun migrateLegacyProactiveThreadTitle(): Boolean {
        return runCatching {
            val cv = ContentValues().apply {
                put("title", PROACTIVE_ASSISTANT_TITLE)
                put("revision", UUID.randomUUID().toString())
                put("synced_to_mac", 0)
            }
            val updated = writableDatabase.update(
                "chat_threads",
                cv,
                "thread_id = ? AND title IN (?, ?)",
                arrayOf(PROACTIVE_SECRETARY_THREAD_ID, "随身秘书", "随行秘书")
            )
            updated > 0
        }.getOrDefault(false)
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS chat_threads (
                thread_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                pinned INTEGER NOT NULL DEFAULT 0,
                incognito INTEGER NOT NULL DEFAULT 0,
                synced_to_mac INTEGER NOT NULL DEFAULT 0,
                revision TEXT NOT NULL DEFAULT '',
                created_at_ms INTEGER NOT NULL,
                updated_at_ms INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS chat_messages (
                message_id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                reasoning TEXT NOT NULL DEFAULT '',
                model_used TEXT NOT NULL DEFAULT '',
                sources_json TEXT NOT NULL DEFAULT '[]',
                actions_json TEXT NOT NULL DEFAULT '{}',
                specimen_json TEXT NOT NULL DEFAULT '',
                image_local_path TEXT,
                status TEXT NOT NULL DEFAULT 'DONE',
                synced_to_mac INTEGER NOT NULL DEFAULT 0,
                revision TEXT NOT NULL DEFAULT '',
                created_at_ms INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL("CREATE TABLE IF NOT EXISTS chat_sync_receipts (mac_id TEXT NOT NULL, kind TEXT NOT NULL, item_id TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY(mac_id, kind, item_id))")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_threads_upd ON chat_threads(pinned DESC, updated_at_ms DESC)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_messages_tid ON chat_messages(thread_id, created_at_ms ASC)")
        db.execSQL(
            """
            CREATE VIRTUAL TABLE IF NOT EXISTS chat_messages_fts USING fts4(
                message_id,
                thread_id,
                content,
                tokenize=unicode61
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS pending_vault_promotions (
                item_id TEXT PRIMARY KEY,
                mac_id TEXT NOT NULL DEFAULT '',
                payload_json TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS pending_memory_evolutions (
                op_id TEXT PRIMARY KEY,
                mac_id TEXT NOT NULL DEFAULT '',
                payload_json TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL
            )
            """.trimIndent()
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            db.execSQL("ALTER TABLE chat_threads ADD COLUMN revision TEXT NOT NULL DEFAULT ''")
            db.execSQL("ALTER TABLE chat_messages ADD COLUMN revision TEXT NOT NULL DEFAULT ''")
            db.execSQL("ALTER TABLE pending_vault_promotions ADD COLUMN mac_id TEXT NOT NULL DEFAULT ''")
        }
        onCreate(db)
    }

    @Synchronized
    fun enqueueMemoryEvolution(opId: String, macId: String, payloadJson: String) {
        if (opId.isBlank() || payloadJson.isBlank()) return
        val cv = ContentValues().apply {
            put("op_id", opId)
            put("mac_id", macId)
            put("payload_json", payloadJson)
            put("created_at_ms", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict("pending_memory_evolutions", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun listPendingMemoryEvolutions(macId: String = "", limit: Int = 32): List<PendingMemoryEvolutionRow> {
        val out = ArrayList<PendingMemoryEvolutionRow>()
        val sql = if (macId.isBlank()) {
            "SELECT op_id, mac_id, payload_json, created_at_ms FROM pending_memory_evolutions ORDER BY created_at_ms ASC LIMIT ?"
        } else {
            "SELECT op_id, mac_id, payload_json, created_at_ms FROM pending_memory_evolutions WHERE mac_id = '' OR mac_id = ? ORDER BY created_at_ms ASC LIMIT ?"
        }
        val args = if (macId.isBlank()) arrayOf(limit.toString()) else arrayOf(macId, limit.toString())
        readableDatabase.rawQuery(sql, args).use { c ->
            while (c.moveToNext()) {
                out.add(
                    PendingMemoryEvolutionRow(
                        opId = c.getString(0),
                        macId = c.getString(1).orEmpty(),
                        payloadJson = c.getString(2),
                        createdAtMs = c.getLong(3)
                    )
                )
            }
        }
        return out
    }

    @Synchronized
    fun ackMemoryEvolution(opId: String) {
        if (opId.isBlank()) return
        writableDatabase.delete("pending_memory_evolutions", "op_id = ?", arrayOf(opId))
    }

    @Synchronized
    fun bindLegacyPromotions(macId: String) {
        if (macId.isBlank()) return
        writableDatabase.execSQL("UPDATE pending_vault_promotions SET mac_id = ? WHERE mac_id = ''", arrayOf(macId))
    }

    @Synchronized
    fun ensureProactiveSecretaryThread(): ChatThreadModel {
        if (migrateLegacyProactiveThreadTitle()) {
            refreshThreads()
        }
        val existing = getThreadById(PROACTIVE_SECRETARY_THREAD_ID)
        if (existing != null) return existing
        val now = System.currentTimeMillis()
        val model = ChatThreadModel(
            threadId = PROACTIVE_SECRETARY_THREAD_ID,
            title = PROACTIVE_ASSISTANT_TITLE,
            pinned = true,
            incognito = false,
            syncedToMac = false,
            createdAtMs = now,
            updatedAtMs = now
        )
        val cv = ContentValues().apply {
            put("thread_id", model.threadId)
            put("title", model.title)
            put("pinned", 1)
            put("incognito", 0)
            put("revision", UUID.randomUUID().toString())
            put("synced_to_mac", 0)
            put("created_at_ms", now)
            put("updated_at_ms", now)
        }
        writableDatabase.insertWithOnConflict("chat_threads", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
        refreshThreads()
        return getThreadById(PROACTIVE_SECRETARY_THREAD_ID) ?: model
    }

    @Synchronized
    fun updateRichCardInMessage(
        threadId: String,
        messageId: String,
        cardId: String,
        newStatus: String,
        newExtra: String? = null
    ) {
        val msgs = loadMessagesForThread(threadId)
        val target = msgs.firstOrNull { it.messageId == messageId } ?: return
        val updatedCards = target.richCards.map { rc ->
            if (rc.cardId == cardId) {
                rc.copy(status = newStatus, extra = newExtra ?: rc.extra)
            } else {
                rc
            }
        }
        upsertMessage(target.copy(richCards = updatedCards), autoTitleFromFirstUserTurn = false)
    }

    @Synchronized
    fun createNewThread(incognito: Boolean = false, initialTitle: String = "新对话"): ChatThreadModel {
        val now = System.currentTimeMillis()
        val id = "thr_${OmsFrameProtocol.generateUuidV7().takeLast(12)}"
        val model = ChatThreadModel(
            threadId = id,
            title = if (incognito && initialTitle == "新对话") "🕵️ 无痕对话" else initialTitle,
            pinned = false,
            incognito = incognito,
            syncedToMac = incognito,
            createdAtMs = now,
            updatedAtMs = now
        )
        val cv = ContentValues().apply {
            put("thread_id", model.threadId)
            put("title", model.title)
            put("pinned", 0)
            put("incognito", if (incognito) 1 else 0)
            put("revision", UUID.randomUUID().toString())
            put("synced_to_mac", if (incognito) 1 else 0)
            put("created_at_ms", now)
            put("updated_at_ms", now)
        }
        writableDatabase.insertWithOnConflict("chat_threads", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        refreshThreads()
        selectThread(id)
        return model
    }

    fun selectThread(threadId: String) {
        _activeThreadIdFlow.value = threadId
        refreshActiveMessages()
    }

    @Synchronized
    fun togglePinThread(threadId: String) {
        val cur = _threadsFlow.value.firstOrNull { it.threadId == threadId } ?: return
        val cv = ContentValues().apply {
            put("pinned", if (cur.pinned) 0 else 1)
            put("revision", UUID.randomUUID().toString())
            put("synced_to_mac", if (cur.incognito) 1 else 0)
        }
        writableDatabase.update("chat_threads", cv, "thread_id = ?", arrayOf(threadId))
        refreshThreads()
    }

    @Synchronized
    fun renameThread(threadId: String, newTitle: String) {
        val cleaned = newTitle.trim().take(48)
        if (cleaned.isEmpty()) return
        val cur = _threadsFlow.value.firstOrNull { it.threadId == threadId } ?: return
        val cv = ContentValues().apply {
            put("title", cleaned)
            put("revision", UUID.randomUUID().toString())
            put("synced_to_mac", if (cur.incognito) 1 else 0)
        }
        writableDatabase.update("chat_threads", cv, "thread_id = ?", arrayOf(threadId))
        refreshThreads()
    }

    @Synchronized
    fun deleteThread(threadId: String) {
        val db = writableDatabase
        db.delete("chat_messages_fts", "thread_id = ?", arrayOf(threadId))
        db.delete("chat_messages", "thread_id = ?", arrayOf(threadId))
        db.delete("chat_threads", "thread_id = ?", arrayOf(threadId))
        refreshThreads()
        if (_activeThreadIdFlow.value == threadId) {
            val next = _threadsFlow.value.firstOrNull()?.threadId
            if (next != null) selectThread(next) else createNewThread(incognito = false)
        }
    }

    fun loadRecentSpecimens(limit: Int = 60): List<Pair<FieldGuideSpecimenCard, String?>> {
        val list = ArrayList<Pair<FieldGuideSpecimenCard, String?>>()
        readableDatabase.rawQuery(
            """
            SELECT specimen_json, image_local_path
            FROM chat_messages
            WHERE specimen_json != ''
            ORDER BY created_at_ms DESC
            LIMIT ?
            """.trimIndent(),
            arrayOf(limit.toString())
        ).use { c ->
            while (c.moveToNext()) {
                val card = decodeSpecimen(c.getString(0).orEmpty()) ?: continue
                list.add(card to c.getString(1))
            }
        }
        return list
    }

    @Synchronized
    fun upsertMessage(msg: ChatMessageModel, autoTitleFromFirstUserTurn: Boolean = true) {
        val db = writableDatabase
        val thread = getThreadById(msg.threadId)
        val isIncognito = thread?.incognito == true

        val cv = ContentValues().apply {
            put("message_id", msg.messageId)
            put("thread_id", msg.threadId)
            put("role", msg.role)
            put("content", msg.content)
            put("reasoning", msg.reasoning)
            put("model_used", msg.modelUsed)
            put("sources_json", encodeSources(msg.sources))
            put(
                "actions_json",
                encodeActions(
                    msg.calendarActions,
                    msg.alarmActions,
                    msg.phoneToolActions,
                    msg.richCards,
                    msg.toolBadges
                )
            )
            put("specimen_json", msg.specimenCard?.let(::encodeSpecimen).orEmpty())
            put("image_local_path", msg.imageLocalPath)
            put("status", msg.status)
            put("revision", UUID.randomUUID().toString())
            put("synced_to_mac", if (isIncognito || msg.syncedToMac) 1 else 0)
            put("created_at_ms", msg.createdAtMs)
        }
        db.insertWithOnConflict("chat_messages", null, cv, SQLiteDatabase.CONFLICT_REPLACE)

        if (!isIncognito && msg.status == "DONE" && msg.content.isNotBlank()) {
            db.delete("chat_messages_fts", "message_id = ?", arrayOf(msg.messageId))
            val ftsCv = ContentValues().apply {
                put("message_id", msg.messageId)
                put("thread_id", msg.threadId)
                put("content", msg.content)
            }
            runCatching { db.insert("chat_messages_fts", null, ftsCv) }
        }

        val threadCv = ContentValues().apply {
            put("updated_at_ms", maxOf(System.currentTimeMillis(), msg.createdAtMs))
            put("revision", UUID.randomUUID().toString())
            if (!isIncognito) put("synced_to_mac", 0)
            if (autoTitleFromFirstUserTurn && msg.role == "user" && msg.content.isNotBlank() &&
                (thread?.title == "新对话" || thread?.title == "🕵️ 无痕对话")
            ) {
                val cleanTitle = msg.content.replace(Regex("\\s+"), " ").trim().take(26)
                put("title", if (isIncognito) "🕵️ $cleanTitle" else cleanTitle)
            }
        }
        db.update("chat_threads", threadCv, "thread_id = ?", arrayOf(msg.threadId))

        refreshThreads()
        if (_activeThreadIdFlow.value == msg.threadId) {
            refreshActiveMessages()
        }
    }

    fun getThreadById(threadId: String): ChatThreadModel? =
        _threadsFlow.value.firstOrNull { it.threadId == threadId }

    fun loadMessagesForThread(threadId: String): List<ChatMessageModel> {
        val list = ArrayList<ChatMessageModel>()
        readableDatabase.rawQuery(
            """
            SELECT message_id, thread_id, role, content, reasoning, model_used,
                   sources_json, actions_json, specimen_json, image_local_path, status, synced_to_mac, created_at_ms
            FROM chat_messages
            WHERE thread_id = ?
            ORDER BY created_at_ms ASC
            """.trimIndent(),
            arrayOf(threadId)
        ).use { c ->
            while (c.moveToNext()) {
                val decoded = decodeActions(c.getString(7).orEmpty())
                list.add(
                    ChatMessageModel(
                        messageId = c.getString(0),
                        threadId = c.getString(1),
                        role = c.getString(2),
                        content = c.getString(3).orEmpty(),
                        reasoning = c.getString(4).orEmpty(),
                        modelUsed = c.getString(5).orEmpty(),
                        sources = decodeSources(c.getString(6).orEmpty()),
                        calendarActions = decoded.calendars,
                        alarmActions = decoded.alarms,
                        phoneToolActions = decoded.phoneTools,
                        richCards = decoded.richCards,
                        toolBadges = decoded.toolBadges,
                        specimenCard = decodeSpecimen(c.getString(8).orEmpty()),
                        imageLocalPath = c.getString(9),
                        status = c.getString(10).orEmpty().ifBlank { "DONE" },
                        syncedToMac = c.getInt(11) == 1,
                        createdAtMs = c.getLong(12)
                    )
                )
            }
        }
        return list
    }

    fun searchGlobalMessages(query: String, limit: Int = 20): List<ChatFtsHit> {
        val q = query.trim()
        if (q.isEmpty()) return emptyList()
        val hits = ArrayList<ChatFtsHit>()
        val seenIds = HashSet<String>()

        // 1. Try SQLite FTS4 fast token match
        val tokens = q.split(Regex("\\s+")).filter { it.isNotBlank() }.take(4)
        if (tokens.isNotEmpty()) {
            val ftsQuery = tokens.joinToString(" ") { "${it.replace("\"", "")}*" }
            runCatching {
                readableDatabase.rawQuery(
                    """
                    SELECT m.message_id, m.thread_id, COALESCE(t.title, '对话'), m.content, m.created_at_ms
                    FROM chat_messages_fts f
                    JOIN chat_messages m ON m.message_id = f.message_id
                    LEFT JOIN chat_threads t ON t.thread_id = m.thread_id
                    WHERE chat_messages_fts MATCH ?
                    ORDER BY m.created_at_ms DESC
                    LIMIT ?
                    """.trimIndent(),
                    arrayOf(ftsQuery, limit.toString())
                ).use { c ->
                    while (c.moveToNext()) {
                        val mid = c.getString(0)
                        if (seenIds.add(mid)) {
                            hits.add(
                                ChatFtsHit(
                                    messageId = mid,
                                    threadId = c.getString(1),
                                    threadTitle = c.getString(2),
                                    snippet = buildSnippet(c.getString(3).orEmpty(), q),
                                    createdAtMs = c.getLong(4)
                                )
                            )
                        }
                    }
                }
            }
        }

        // 2. CJK substring LIKE supplement so Chinese 2-char phrases always hit accurately
        if (hits.size < limit) {
            readableDatabase.rawQuery(
                """
                SELECT m.message_id, m.thread_id, COALESCE(t.title, '对话'), m.content, m.created_at_ms
                FROM chat_messages m
                LEFT JOIN chat_threads t ON t.thread_id = m.thread_id
                WHERE COALESCE(t.incognito, 0) = 0 AND (m.content LIKE ? OR t.title LIKE ?)
                ORDER BY m.created_at_ms DESC
                LIMIT ?
                """.trimIndent(),
                arrayOf("%$q%", "%$q%", limit.toString())
            ).use { c ->
                while (c.moveToNext() && hits.size < limit) {
                    val mid = c.getString(0)
                    if (seenIds.add(mid)) {
                        hits.add(
                            ChatFtsHit(
                                messageId = mid,
                                threadId = c.getString(1),
                                threadTitle = c.getString(2),
                                snippet = buildSnippet(c.getString(3).orEmpty(), q),
                                createdAtMs = c.getLong(4)
                            )
                        )
                    }
                }
            }
        }
        return hits
    }

    /**
     * Local millisecond recall for the `search_my_context` tool:
     * searches Mac-synced `ContextCapsule` + recent WeChat `尺素` articles + mobile FTS history!
     */
    fun buildPersonalContextRecall(
        query: String,
        capsule: ContextCapsule,
        streamItems: List<StreamItemModel>
    ): String {
        val terms = query.lowercase().split(Regex("[\\s,，、]+")).filter { it.isNotBlank() }
        return buildString {
            appendLine("【个人上下文按需检索结果 (query=\"$query\")】")
            if (capsule.nowSummary.isNotBlank()) {
                appendLine("- 当前近期主线 (now.md)：${capsule.nowSummary.take(400)}")
            }
            if (capsule.recentWorkingMemory.isNotEmpty()) {
                appendLine("- 近期工作记忆焦点：${capsule.recentWorkingMemory.joinToString("；")}")
            }
            val matchedVault = capsule.matchedCandidates.filter { cand ->
                terms.isEmpty() || terms.any {
                    cand.title.lowercase().contains(it) || cand.excerpt.lowercase().contains(it)
                }
            }.ifEmpty { capsule.matchedCandidates.take(3) }
            if (matchedVault.isNotEmpty()) {
                appendLine("- 知识库关联笔记：")
                matchedVault.take(4).forEach { n ->
                    appendLine("  * ${n.wikiLink} ${n.title}：${n.excerpt.take(180)}")
                }
            }

            val matchedChisu = streamItems.filter { item ->
                val hay = "${item.title.orEmpty()} ${item.textContent.orEmpty()}".lowercase()
                terms.any { hay.contains(it) }
            }.take(3)
            if (matchedChisu.isNotEmpty()) {
                appendLine("- 尺素近期文章与记录：")
                matchedChisu.forEach { it ->
                    appendLine("  * 《${it.title ?: "尺素条目"}》：${it.textContent.orEmpty().replace(Regex("\\s+"), " ").take(200)}")
                }
            }

            val chatHits = searchGlobalMessages(query, limit = 4)
            if (chatHits.isNotEmpty()) {
                appendLine("- 手机历史对话片段：")
                chatHits.forEach { h ->
                    appendLine("  * [${h.threadTitle}] ${h.snippet}")
                }
            }
        }
    }

    fun getLocalWorkingMemory(): List<String> {
        val raw = prefs.getString("local_working_memory_json", null) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            (0 until arr.length()).mapNotNull { arr.optString(it)?.trim()?.takeIf(String::isNotEmpty) }
        }.getOrDefault(emptyList())
    }

    fun saveLocalWorkingMemory(items: List<String>) {
        val arr = JSONArray(items.distinct().take(10))
        prefs.edit().putString("local_working_memory_json", arr.toString()).apply()
    }

    @Synchronized
    fun exportUnsyncedBatch(macId: String, maxMessages: Int = 40): ChatSyncBatch? {
        require(macId.isNotBlank())
        val db = readableDatabase
        val threads = linkedMapOf<String, String>()
        val messages = linkedMapOf<String, String>()
        val threadsJson = JSONArray()
        val messagesJson = JSONArray()
        fun appendThread(id: String) {
            if (threads.containsKey(id)) return
            db.rawQuery("SELECT thread_id,title,pinned,created_at_ms,updated_at_ms,revision FROM chat_threads WHERE thread_id=? AND incognito=0", arrayOf(id)).use { c ->
                if (c.moveToFirst()) {
                    threads[id] = c.getString(5)
                    threadsJson.put(JSONObject().put("threadId", id).put("title", c.getString(1))
                        .put("pinned", c.getInt(2) == 1).put("incognito", false)
                        .put("createdAtMs", c.getLong(3)).put("updatedAtMs", c.getLong(4)))
                }
            }
        }
        db.rawQuery("""
            SELECT t.thread_id FROM chat_threads t WHERE t.incognito=0 AND NOT EXISTS
            (SELECT 1 FROM chat_sync_receipts r WHERE r.mac_id=? AND r.kind='thread' AND r.item_id=t.thread_id AND r.revision=t.revision)
            ORDER BY t.created_at_ms LIMIT 25
        """.trimIndent(), arrayOf(macId)).use { c -> while (c.moveToNext()) appendThread(c.getString(0)) }
        db.rawQuery("""
            SELECT m.message_id,m.thread_id,m.role,m.content,m.reasoning,m.model_used,m.sources_json,m.created_at_ms,m.revision
            FROM chat_messages m JOIN chat_threads t ON t.thread_id=m.thread_id
            WHERE t.incognito=0 AND m.status='DONE' AND NOT EXISTS
            (SELECT 1 FROM chat_sync_receipts r WHERE r.mac_id=? AND r.kind='message' AND r.item_id=m.message_id AND r.revision=m.revision)
            ORDER BY m.created_at_ms LIMIT ?
        """.trimIndent(), arrayOf(macId, maxMessages.coerceIn(1, 100).toString())).use { c ->
            while (c.moveToNext()) {
                val id = c.getString(0)
                messages[id] = c.getString(8)
                appendThread(c.getString(1))
                messagesJson.put(JSONObject().put("messageId", id).put("threadId", c.getString(1))
                    .put("role", c.getString(2)).put("content", c.getString(3)).put("reasoning", c.getString(4))
                    .put("modelUsed", c.getString(5)).put("sourcesJson", c.getString(6)).put("createdAtMs", c.getLong(7)))
            }
        }
        if (threads.isEmpty() && messages.isEmpty()) return null
        val payload = JSONObject().put("threads", threadsJson).put("messages", messagesJson)
            .put("syncedAtMs", System.currentTimeMillis())
        val wm = getLocalWorkingMemory()
        if (wm.isNotEmpty()) payload.put("workingMemoryItems", JSONArray(wm))
        return ChatSyncBatch(payload, macId, threads, messages)
    }

    @Synchronized
    fun markBatchSynced(batch: ChatSyncBatch) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            for ((kind, records) in listOf("thread" to batch.threads, "message" to batch.messages)) {
                val table = if (kind == "thread") "chat_threads" else "chat_messages"
                val column = if (kind == "thread") "thread_id" else "message_id"
                for ((id, revision) in records) {
                    // Check the exported revision before recording a receipt: an old ACK cannot acknowledge a new edit.
                    db.execSQL("INSERT OR REPLACE INTO chat_sync_receipts(mac_id,kind,item_id,revision) SELECT ?,?,?,revision FROM $table WHERE $column=? AND revision=?",
                        arrayOf(batch.macId, kind, id, id, revision))
                    db.execSQL("UPDATE $table SET synced_to_mac=1 WHERE $column=? AND revision=?", arrayOf(id, revision))
                }
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    @Synchronized
    fun enqueuePendingVaultPromotion(itemId: String, payload: JSONObject, macId: String) {
        val cv = ContentValues().apply {
            put("item_id", itemId)
            put("mac_id", macId)
            put("payload_json", payload.toString())
            put("created_at_ms", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict("pending_vault_promotions", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun listPendingVaultPromotions(macId: String): List<Pair<String, JSONObject>> {
        val out = ArrayList<Pair<String, JSONObject>>()
        readableDatabase.rawQuery(
            "SELECT item_id, payload_json FROM pending_vault_promotions WHERE mac_id=? ORDER BY created_at_ms ASC LIMIT 20",
            arrayOf(macId)
        ).use { c ->
            while (c.moveToNext()) {
                val id = c.getString(0)
                val obj = runCatching { JSONObject(c.getString(1)) }.getOrNull() ?: continue
                out.add(id to obj)
            }
        }
        return out
    }

    @Synchronized
    fun removePendingVaultPromotion(itemId: String, payload: JSONObject, macId: String) {
        writableDatabase.delete("pending_vault_promotions", "item_id = ? AND payload_json = ? AND mac_id = ?", arrayOf(itemId, payload.toString(), macId))
    }

    private fun refreshThreads() {
        val list = ArrayList<ChatThreadModel>()
        readableDatabase.rawQuery(
            """
            SELECT thread_id, title, pinned, incognito, synced_to_mac, created_at_ms, updated_at_ms
            FROM chat_threads
            ORDER BY pinned DESC, updated_at_ms DESC
            LIMIT 120
            """.trimIndent(),
            null
        ).use { c ->
            while (c.moveToNext()) {
                list.add(
                    ChatThreadModel(
                        threadId = c.getString(0),
                        title = c.getString(1),
                        pinned = c.getInt(2) == 1,
                        incognito = c.getInt(3) == 1,
                        syncedToMac = c.getInt(4) == 1,
                        createdAtMs = c.getLong(5),
                        updatedAtMs = c.getLong(6)
                    )
                )
            }
        }
        _threadsFlow.value = list
    }

    private fun refreshActiveMessages() {
        val tid = _activeThreadIdFlow.value
        if (tid.isBlank()) {
            _activeMessagesFlow.value = emptyList()
            return
        }
        _activeMessagesFlow.value = loadMessagesForThread(tid)
    }

    private fun buildSnippet(content: String, query: String): String {
        val clean = content.replace(Regex("\\s+"), " ").trim()
        val idx = clean.indexOf(query, ignoreCase = true)
        if (idx < 0) return clean.take(90)
        val start = (idx - 24).coerceAtLeast(0)
        val end = (idx + query.length + 52).coerceAtMost(clean.length)
        return (if (start > 0) "…" else "") + clean.substring(start, end) + (if (end < clean.length) "…" else "")
    }

    private fun encodeSources(sources: List<GroundingSource>): String {
        val arr = JSONArray()
        for (s in sources) {
            arr.put(JSONObject().put("title", s.title).put("uri", s.uri))
        }
        return arr.toString()
    }

    private fun decodeSources(raw: String): List<GroundingSource> = runCatching {
        if (raw.isBlank()) return emptyList()
        val arr = JSONArray(raw)
        (0 until arr.length()).mapNotNull { idx ->
            val o = arr.optJSONObject(idx) ?: return@mapNotNull null
            val uri = o.optString("uri").trim()
            if (uri.isEmpty()) null else GroundingSource(o.optString("title", uri), uri)
        }
    }.getOrDefault(emptyList())

    private data class DecodedMessageActions(
        val calendars: List<ProposedCalendarAction> = emptyList(),
        val alarms: List<ProposedAlarmAction> = emptyList(),
        val phoneTools: List<com.oms.core.ai.ProposedPhoneToolAction> = emptyList(),
        val richCards: List<AssistantRichCardModel> = emptyList(),
        val toolBadges: List<String> = emptyList()
    )

    private fun encodeActions(
        cals: List<ProposedCalendarAction>,
        alarms: List<ProposedAlarmAction>,
        phoneTools: List<com.oms.core.ai.ProposedPhoneToolAction> = emptyList(),
        richCards: List<AssistantRichCardModel> = emptyList(),
        toolBadges: List<String> = emptyList()
    ): String {
        val calArr = JSONArray()
        for (c in cals) {
            calArr.put(
                JSONObject()
                    .put("title", c.title)
                    .put("startEpochMs", c.startEpochMs)
                    .put("durationMinutes", c.durationMinutes)
                    .put("location", c.location)
                    .put("description", c.description)
            )
        }
        val alArr = JSONArray()
        for (a in alarms) {
            alArr.put(
                JSONObject()
                    .put("hour", a.hour)
                    .put("minute", a.minute)
                    .put("label", a.label)
                    .put("days", JSONArray(a.daysOfWeek))
            )
        }
        val toolArr = JSONArray()
        for (t in phoneTools) {
            toolArr.put(
                JSONObject()
                    .put("tool", t.tool)
                    .put("title", t.title)
                    .put("target", t.target)
                    .put("extra", t.extra)
                    .put("detail", t.detail)
                    .put("requiresConfirm", t.requiresConfirm)
            )
        }
        val cardArr = JSONArray()
        for (rc in richCards) {
            cardArr.put(
                JSONObject()
                    .put("cardId", rc.cardId)
                    .put("kind", rc.kind)
                    .put("title", rc.title)
                    .put("subtitle", rc.subtitle)
                    .put("backend", rc.backend)
                    .put("sessionId", rc.sessionId)
                    .put("workspacePath", rc.workspacePath)
                    .put("status", rc.status)
                    .put("extra", rc.extra)
            )
        }
        return JSONObject()
            .put("calendars", calArr)
            .put("alarms", alArr)
            .put("phoneTools", toolArr)
            .put("richCards", cardArr)
            .put("toolBadges", JSONArray(toolBadges))
            .toString()
    }

    private fun decodeActions(raw: String): DecodedMessageActions = runCatching {
        if (raw.isBlank()) return DecodedMessageActions()
        val root = JSONObject(raw)
        val cals = ArrayList<ProposedCalendarAction>()
        root.optJSONArray("calendars")?.let { arr ->
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                cals.add(
                    ProposedCalendarAction(
                        title = o.optString("title", "AI 日程"),
                        startEpochMs = o.optLong("startEpochMs"),
                        durationMinutes = o.optInt("durationMinutes", 60),
                        location = o.optString("location", ""),
                        description = o.optString("description", "")
                    )
                )
            }
        }
        val alarms = ArrayList<ProposedAlarmAction>()
        root.optJSONArray("alarms")?.let { arr ->
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val daysArr = o.optJSONArray("days")
                val days = if (daysArr != null) {
                    (0 until daysArr.length()).map { daysArr.optInt(it) }.filter { it in 1..7 }
                } else emptyList()
                alarms.add(
                    ProposedAlarmAction(
                        hour = o.optInt("hour", 8),
                        minute = o.optInt("minute", 0),
                        label = o.optString("label", "咫尺提醒"),
                        daysOfWeek = days
                    )
                )
            }
        }
        val phoneTools = ArrayList<com.oms.core.ai.ProposedPhoneToolAction>()
        root.optJSONArray("phoneTools")?.let { arr ->
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val tool = o.optString("tool", "").trim()
                if (tool.isNotEmpty()) {
                    phoneTools.add(
                        com.oms.core.ai.ProposedPhoneToolAction(
                            tool = tool,
                            title = o.optString("title", tool),
                            target = o.optString("target", ""),
                            extra = o.optString("extra", ""),
                            detail = o.optString("detail", ""),
                            requiresConfirm = o.optBoolean("requiresConfirm", false)
                        )
                    )
                }
            }
        }
        val richCards = ArrayList<AssistantRichCardModel>()
        root.optJSONArray("richCards")?.let { arr ->
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val kind = o.optString("kind", "").trim()
                if (kind.isNotEmpty()) {
                    richCards.add(
                        AssistantRichCardModel(
                            cardId = o.optString("cardId", "rc_$i"),
                            kind = kind,
                            title = o.optString("title", ""),
                            subtitle = o.optString("subtitle", ""),
                            backend = o.optString("backend", ""),
                            sessionId = o.optString("sessionId", ""),
                            workspacePath = o.optString("workspacePath", ""),
                            status = o.optString("status", ""),
                            extra = o.optString("extra", "")
                        )
                    )
                }
            }
        }
        val toolBadges = ArrayList<String>()
        root.optJSONArray("toolBadges")?.let { arr ->
            for (i in 0 until arr.length()) {
                val b = arr.optString(i, "").trim()
                if (b.isNotEmpty()) toolBadges.add(b)
            }
        }
        DecodedMessageActions(cals, alarms, phoneTools, richCards, toolBadges)
    }.getOrDefault(DecodedMessageActions())

    private fun encodeSpecimen(card: FieldGuideSpecimenCard): String = JSONObject().apply {
        put("specimenId", card.specimenId)
        put("chineseName", card.chineseName)
        put("commonAliases", card.commonAliases)
        put("latinName", card.latinName)
        put("familyGenus", card.familyGenus)
        put("category", card.category)
        put("confidencePercent", card.confidencePercent)
        put("oneLineSummary", card.oneLineSummary)
        put("keyMorphology", JSONArray(card.keyMorphology))
        put("lookalikeComparison", card.lookalikeComparison)
        put("bloomAndHabitat", card.bloomAndHabitat)
        put("safetyOrCareNote", card.safetyOrCareNote)
        put("modelUsed", card.modelUsed)
        put("capturedAtIso", card.capturedAtIso)
    }.toString()

    private fun decodeSpecimen(raw: String): FieldGuideSpecimenCard? = runCatching {
        if (raw.isBlank()) return null
        val o = JSONObject(raw)
        val morphArr = o.optJSONArray("keyMorphology")
        val morph = if (morphArr != null) {
            (0 until morphArr.length()).mapNotNull { morphArr.optString(it)?.takeIf(String::isNotBlank) }
        } else emptyList()
        FieldGuideSpecimenCard(
            specimenId = o.optString("specimenId"),
            chineseName = o.optString("chineseName"),
            commonAliases = o.optString("commonAliases"),
            latinName = o.optString("latinName"),
            familyGenus = o.optString("familyGenus"),
            category = o.optString("category", "植物"),
            confidencePercent = o.optInt("confidencePercent", 90),
            oneLineSummary = o.optString("oneLineSummary"),
            keyMorphology = morph,
            lookalikeComparison = o.optString("lookalikeComparison"),
            bloomAndHabitat = o.optString("bloomAndHabitat"),
            safetyOrCareNote = o.optString("safetyOrCareNote"),
            modelUsed = o.optString("modelUsed"),
            capturedAtIso = o.optString("capturedAtIso")
        )
    }.getOrNull()

    companion object {
        private const val DB_VERSION = 3
        const val PROACTIVE_SECRETARY_THREAD_ID = "chief_proactive_desk"
        const val PROACTIVE_ASSISTANT_TITLE = "随行助理"
    }
}
