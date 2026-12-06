package com.oms.client.cockpit

import android.app.Application
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [28], application = Application::class)
class MailSecretaryModelsTest {
    @Test
    fun parsesOverviewDetailDraftAndBriefCleanly() {
        val resp = JSONObject()
            .put("ok", true)
            .put(
                "status",
                JSONObject()
                    .put("accountCount", 1)
                    .put(
                        "accounts",
                        JSONArray().put(
                            JSONObject()
                                .put("id", "acc_1")
                                .put("label", "网易 163 邮箱")
                                .put("email", "demo@163.com")
                                .put("provider", "163")
                                .put("enabled", true)
                        )
                    )
                    .put(
                        "counts",
                        JSONObject()
                            .put("totalActive", 2)
                            .put("urgent", 1)
                            .put("action", 1)
                            .put("digest", 0)
                            .put("noise", 0)
                            .put("pendingDrafts", 1)
                    )
            )
            .put(
                "messages",
                JSONArray().put(
                    JSONObject()
                        .put("id", "mail_1")
                        .put("accountEmail", "demo@163.com")
                        .put("fromName", "张总")
                        .put("fromEmail", "boss@corp.com")
                        .put("subject", "Q4 预算确认")
                        .put("dateMs", 1765000000000L)
                        .put("category", "urgent")
                        .put("score", 95)
                        .put("oneLineSummary", "张总请今天确认 Q4 预算")
                        .put(
                            "actionItems",
                            JSONArray().put(JSONObject().put("title", "回复 Q4 预算").put("dueHint", "今天 17:00"))
                        )
                        .put("needsReply", true)
                        .put("isReadRemote", false)
                )
            )
            .put(
                "drafts",
                JSONArray().put(
                    JSONObject()
                        .put("draftId", "draft_1")
                        .put("accountId", "acc_1")
                        .put("to", JSONArray().put("boss@corp.com"))
                        .put("subject", "Re: Q4 预算确认")
                        .put("bodyText", "好的，下午五点前回复。")
                        .put("status", "draft")
                )
            )
            .put(
                "latestBrief",
                JSONObject()
                    .put("briefId", "brief_1")
                    .put("slotKey", "2026-12-06 08:30")
                    .put("generatedAtMs", 1765000000000L)
                    .put("markdown", "# 邮箱早间简报")
                    .put("ttsScript", "早上好，为你播报邮箱简报。")
                    .put("counts", JSONObject().put("total", 2).put("urgent", 1).put("action", 1))
            )

        val snap = MailSecretaryJsonParser.parseOverview(resp)
        assertTrue(snap.loaded)
        assertEquals(1, snap.accountCount)
        assertEquals("demo@163.com", snap.accounts.first().email)
        assertEquals(1, snap.urgentCount)
        assertEquals(1, snap.messages.size)
        assertEquals("回复 Q4 预算", snap.messages.first().actionItems.first().title)
        assertEquals(1, snap.drafts.size)
        assertEquals("draft_1", snap.drafts.first().draftId)
        assertNotNull(snap.latestBrief)
        assertEquals("2026-12-06 08:30", snap.latestBrief!!.slotKey)
    }
}
