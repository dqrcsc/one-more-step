package com.oms.client.cockpit

import org.json.JSONArray
import org.json.JSONObject

data class MailAccountUi(
    val id: String,
    val label: String,
    val email: String,
    val provider: String,
    val enabled: Boolean,
    val lastSyncAtMs: Long = 0L,
    val lastError: String = ""
)

data class MailActionItemUi(
    val title: String,
    val dueHint: String = ""
)

data class MailSummaryUi(
    val id: String,
    val accountEmail: String,
    val fromName: String,
    val fromEmail: String,
    val subject: String,
    val dateMs: Long,
    val category: String, // urgent | action | digest | noise
    val score: Int,
    val oneLineSummary: String,
    val actionItems: List<MailActionItemUi> = emptyList(),
    val needsReply: Boolean = false,
    val isReadRemote: Boolean = false,
    val archivedRemote: Boolean = false,
    val attachmentCount: Int = 0
)

data class MailAttachmentUi(
    val filename: String,
    val contentType: String,
    val size: Long
)

data class MailDetailUi(
    val id: String,
    val accountEmail: String,
    val fromName: String,
    val fromEmail: String,
    val subject: String,
    val dateMs: Long,
    val category: String,
    val score: Int,
    val oneLineSummary: String,
    val keyPoints: List<String> = emptyList(),
    val actionItems: List<MailActionItemUi> = emptyList(),
    val needsReply: Boolean = false,
    val suggestedReply: String = "",
    val textBody: String = "",
    val attachments: List<MailAttachmentUi> = emptyList(),
    val isReadRemote: Boolean = false,
    val archivedRemote: Boolean = false
)

data class MailDraftUi(
    val draftId: String,
    val accountId: String,
    val replyToMailId: String = "",
    val to: List<String> = emptyList(),
    val subject: String,
    val bodyText: String,
    val status: String = "draft",
    val updatedAtMs: Long = 0L
)

data class MailBriefUi(
    val briefId: String,
    val slotKey: String,
    val generatedAtMs: Long,
    val markdown: String,
    val ttsScript: String,
    val total: Int,
    val urgent: Int,
    val action: Int,
    val digest: Int,
    val noise: Int
)

data class MailOverviewSnapshotUi(
    val loaded: Boolean = false,
    val accountCount: Int = 0,
    val accounts: List<MailAccountUi> = emptyList(),
    val totalActive: Int = 0,
    val urgentCount: Int = 0,
    val actionCount: Int = 0,
    val digestCount: Int = 0,
    val noiseCount: Int = 0,
    val pendingDraftsCount: Int = 0,
    val messages: List<MailSummaryUi> = emptyList(),
    val drafts: List<MailDraftUi> = emptyList(),
    val latestBrief: MailBriefUi? = null
)

object MailSecretaryJsonParser {
    private fun parseActionItems(arr: JSONArray?): List<MailActionItemUi> {
        if (arr == null) return emptyList()
        return List(arr.length()) { i ->
            val o = arr.optJSONObject(i)
            MailActionItemUi(
                title = o?.optString("title", "").orEmpty().trim(),
                dueHint = o?.optString("dueHint", "").orEmpty().trim()
            )
        }.filter { it.title.isNotEmpty() }
    }

    fun parseOverview(resp: JSONObject): MailOverviewSnapshotUi {
        val status = resp.optJSONObject("status")
        val counts = status?.optJSONObject("counts")
        val accArr = status?.optJSONArray("accounts")
        val accounts = if (accArr != null) {
            List(accArr.length()) { i ->
                val o = accArr.optJSONObject(i) ?: JSONObject()
                MailAccountUi(
                    id = o.optString("id", ""),
                    label = o.optString("label", ""),
                    email = o.optString("email", ""),
                    provider = o.optString("provider", ""),
                    enabled = o.optBoolean("enabled", true),
                    lastSyncAtMs = o.optLong("lastSyncAtMs", 0L),
                    lastError = o.optString("lastError", "")
                )
            }
        } else emptyList()

        val msgArr = resp.optJSONArray("messages")
        val messages = if (msgArr != null) {
            List(msgArr.length()) { i ->
                val o = msgArr.optJSONObject(i) ?: JSONObject()
                MailSummaryUi(
                    id = o.optString("id", ""),
                    accountEmail = o.optString("accountEmail", ""),
                    fromName = o.optString("fromName", ""),
                    fromEmail = o.optString("fromEmail", ""),
                    subject = o.optString("subject", "(无主题)"),
                    dateMs = o.optLong("dateMs", 0L),
                    category = o.optString("category", "digest"),
                    score = o.optInt("score", 0),
                    oneLineSummary = o.optString("oneLineSummary", ""),
                    actionItems = parseActionItems(o.optJSONArray("actionItems")),
                    needsReply = o.optBoolean("needsReply", false),
                    isReadRemote = o.optBoolean("isReadRemote", false),
                    archivedRemote = o.optBoolean("archivedRemote", false),
                    attachmentCount = o.optInt("attachmentCount", 0)
                )
            }
        } else emptyList()

        val draftArr = resp.optJSONArray("drafts")
        val drafts = if (draftArr != null) {
            List(draftArr.length()) { i -> parseDraft(draftArr.optJSONObject(i) ?: JSONObject()) }
        } else emptyList()

        val briefObj = resp.optJSONObject("latestBrief")
        val latestBrief = briefObj?.let { parseBrief(it) }

        return MailOverviewSnapshotUi(
            loaded = true,
            accountCount = status?.optInt("accountCount", accounts.size) ?: accounts.size,
            accounts = accounts,
            totalActive = counts?.optInt("totalActive", messages.size) ?: messages.size,
            urgentCount = counts?.optInt("urgent", 0) ?: 0,
            actionCount = counts?.optInt("action", 0) ?: 0,
            digestCount = counts?.optInt("digest", 0) ?: 0,
            noiseCount = counts?.optInt("noise", 0) ?: 0,
            pendingDraftsCount = counts?.optInt("pendingDrafts", drafts.count { it.status == "draft" }) ?: 0,
            messages = messages,
            drafts = drafts,
            latestBrief = latestBrief
        )
    }

    fun parseDetail(o: JSONObject): MailDetailUi {
        val kpArr = o.optJSONArray("keyPoints")
        val keyPoints = if (kpArr != null) {
            List(kpArr.length()) { i -> kpArr.optString(i, "").trim() }.filter { it.isNotEmpty() }
        } else emptyList()

        val attArr = o.optJSONArray("attachments")
        val attachments = if (attArr != null) {
            List(attArr.length()) { i ->
                val a = attArr.optJSONObject(i) ?: JSONObject()
                MailAttachmentUi(
                    filename = a.optString("filename", "attachment"),
                    contentType = a.optString("contentType", ""),
                    size = a.optLong("size", 0L)
                )
            }
        } else emptyList()

        return MailDetailUi(
            id = o.optString("id", ""),
            accountEmail = o.optString("accountEmail", ""),
            fromName = o.optString("fromName", ""),
            fromEmail = o.optString("fromEmail", ""),
            subject = o.optString("subject", "(无主题)"),
            dateMs = o.optLong("dateMs", 0L),
            category = o.optString("category", "digest"),
            score = o.optInt("score", 0),
            oneLineSummary = o.optString("oneLineSummary", ""),
            keyPoints = keyPoints,
            actionItems = parseActionItems(o.optJSONArray("actionItems")),
            needsReply = o.optBoolean("needsReply", false),
            suggestedReply = o.optString("suggestedReply", ""),
            textBody = o.optString("textBody", ""),
            attachments = attachments,
            isReadRemote = o.optBoolean("isReadRemote", false),
            archivedRemote = o.optBoolean("archivedRemote", false)
        )
    }

    fun parseDraft(o: JSONObject): MailDraftUi {
        val toArr = o.optJSONArray("to")
        val to = if (toArr != null) {
            List(toArr.length()) { i -> toArr.optString(i, "").trim() }.filter { it.isNotEmpty() }
        } else emptyList()
        return MailDraftUi(
            draftId = o.optString("draftId", ""),
            accountId = o.optString("accountId", ""),
            replyToMailId = o.optString("replyToMailId", ""),
            to = to,
            subject = o.optString("subject", ""),
            bodyText = o.optString("bodyText", ""),
            status = o.optString("status", "draft"),
            updatedAtMs = o.optLong("updatedAtMs", 0L)
        )
    }

    fun parseBrief(o: JSONObject): MailBriefUi {
        val c = o.optJSONObject("counts")
        return MailBriefUi(
            briefId = o.optString("briefId", ""),
            slotKey = o.optString("slotKey", ""),
            generatedAtMs = o.optLong("generatedAtMs", 0L),
            markdown = o.optString("markdown", ""),
            ttsScript = o.optString("ttsScript", ""),
            total = c?.optInt("total", 0) ?: 0,
            urgent = c?.optInt("urgent", 0) ?: 0,
            action = c?.optInt("action", 0) ?: 0,
            digest = c?.optInt("digest", 0) ?: 0,
            noise = c?.optInt("noise", 0) ?: 0
        )
    }
}
