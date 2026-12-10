package com.oms.client.ui.cockpit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserCompanionUrlJudgeTest {

    @Test
    fun canonicalizesMobileAndShortYouTubeUrls() {
        assertEquals(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            BrowserCompanionUrlJudge.canonicalize("https://m.youtube.com/watch?v=dQw4w9WgXcQ&pp=ygUIAQ%3D%3D")
        )
        assertEquals(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            BrowserCompanionUrlJudge.canonicalize("https://youtu.be/dQw4w9WgXcQ?si=abc")
        )
        assertEquals(
            "https://www.youtube.com/shorts/xyz987654",
            BrowserCompanionUrlJudge.canonicalize("https://m.youtube.com/shorts/xyz987654#bottom")
        )
    }

    @Test
    fun identifiesHttpUrlsVsSystemSchemes() {
        assertTrue(BrowserCompanionUrlJudge.isHttpUrl("https://github.com/anthropics/claude-code"))
        assertTrue(BrowserCompanionUrlJudge.isHttpUrl("http://192.168.1.8:19527/inbox"))
        assertFalse(BrowserCompanionUrlJudge.isHttpUrl("tel:13800138000"))
        assertFalse(BrowserCompanionUrlJudge.isHttpUrl("mailto:test@example.com"))
        assertFalse(BrowserCompanionUrlJudge.isHttpUrl("geo:0,0?q=Beijing"))
    }

    @Test
    fun detectsDirectUrlFromOmniSearchQueriesWithoutFalsePositives() {
        assertEquals(
            "https://github.com/openai/codex",
            BrowserCompanionUrlJudge.detectDirectUrlFromQuery("https://github.com/openai/codex")
        )
        assertEquals(
            "https://arxiv.org/abs/2501.00001",
            BrowserCompanionUrlJudge.detectDirectUrlFromQuery("arxiv.org/abs/2501.00001")
        )
        assertEquals(
            "https://news.ycombinator.com",
            BrowserCompanionUrlJudge.detectDirectUrlFromQuery("news.ycombinator.com")
        )

        // Regular search keywords (Chinese, multi-word English, single tokens) must NOT trigger direct URL card
        assertNull(BrowserCompanionUrlJudge.detectDirectUrlFromQuery("随行助理"))
        assertNull(BrowserCompanionUrlJudge.detectDirectUrlFromQuery("claude mcp guide"))
        assertNull(BrowserCompanionUrlJudge.detectDirectUrlFromQuery("kotlin"))
        assertNull(BrowserCompanionUrlJudge.detectDirectUrlFromQuery(""))
    }

    @Test
    fun normalizesAddressBarInputToDirectUrlOrGoogleSearch() {
        assertEquals(
            "https://github.com/dqrcsc/one_more_step",
            BrowserCompanionUrlJudge.normalizeAddressOrSearch("github.com/dqrcsc/one_more_step")
        )
        assertEquals(
            "http://127.0.0.1:19527/inbox",
            BrowserCompanionUrlJudge.normalizeAddressOrSearch("http://127.0.0.1:19527/inbox")
        )
    }
}
