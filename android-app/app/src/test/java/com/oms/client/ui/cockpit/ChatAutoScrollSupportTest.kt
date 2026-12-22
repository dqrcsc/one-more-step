package com.oms.client.ui.cockpit

import org.junit.Assert.assertEquals
import org.junit.Test

class ChatAutoScrollSupportTest {

    @Test
    fun `pinned chat scrolls to bottom whenever IME shrinks viewport`() {
        val decision = computeChatViewportShrinkScroll(
            previousViewportHeightPx = 1800,
            currentViewportHeightPx = 1120,
            itemCount = 12,
            autoFollowPinned = true
        )
        assertEquals(ChatViewportScrollAction.SCROLL_TO_BOTTOM, decision.action)
        assertEquals(680, decision.deltaPx)
    }

    @Test
    fun `scrolled-up chat shifts upward by exact viewport shrink delta when IME rises`() {
        val decision = computeChatViewportShrinkScroll(
            previousViewportHeightPx = 1800,
            currentViewportHeightPx = 1180,
            itemCount = 24,
            autoFollowPinned = false
        )
        assertEquals(ChatViewportScrollAction.SHIFT_BY_DELTA, decision.action)
        assertEquals(620, decision.deltaPx)
    }

    @Test
    fun `multi-line composer height growth triggers incremental scroll compensation`() {
        val decision = computeChatViewportShrinkScroll(
            previousViewportHeightPx = 1120,
            currentViewportHeightPx = 1054,
            itemCount = 5,
            autoFollowPinned = false
        )
        assertEquals(ChatViewportScrollAction.SHIFT_BY_DELTA, decision.action)
        assertEquals(66, decision.deltaPx)
    }

    @Test
    fun `keyboard dismissal or initial measurement does not jump scroll position`() {
        val expanded = computeChatViewportShrinkScroll(
            previousViewportHeightPx = 1120,
            currentViewportHeightPx = 1800,
            itemCount = 12,
            autoFollowPinned = true
        )
        assertEquals(ChatViewportScrollAction.NONE, expanded.action)

        val firstMeasure = computeChatViewportShrinkScroll(
            previousViewportHeightPx = 0,
            currentViewportHeightPx = 1800,
            itemCount = 12,
            autoFollowPinned = true
        )
        assertEquals(ChatViewportScrollAction.NONE, firstMeasure.action)

        val emptyList = computeChatViewportShrinkScroll(
            previousViewportHeightPx = 1800,
            currentViewportHeightPx = 1120,
            itemCount = 0,
            autoFollowPinned = true
        )
        assertEquals(ChatViewportScrollAction.NONE, emptyList.action)
    }
}
