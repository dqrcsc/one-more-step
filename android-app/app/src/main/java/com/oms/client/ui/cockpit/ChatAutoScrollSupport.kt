package com.oms.client.ui.cockpit

import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalDensity
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged

internal enum class ChatViewportScrollAction {
    NONE,
    SCROLL_TO_BOTTOM,
    SHIFT_BY_DELTA
}

internal data class ChatViewportScrollDecision(
    val action: ChatViewportScrollAction,
    val deltaPx: Int = 0
)

/**
 * Pure decision function for chat viewport resize / IME opening.
 *
 * When a bottom virtual keyboard (IME) rises or a multi-line composer expands,
 * a top-anchored `LazyColumn` shrinks from the bottom and covers the newest messages.
 * - If the user was pinned to the bottom (`autoFollowPinned`), we keep the true bottom
 *   of the last item flush above the composer on every animation frame.
 * - If the user had scrolled up to read earlier messages, we shift the list upward by
 *   the exact viewport shrink delta (`deltaPx`) so the messages at the bottom edge of
 *   the screen remain visible above the keyboard instead of getting obscured.
 */
internal fun computeChatViewportShrinkScroll(
    previousViewportHeightPx: Int,
    currentViewportHeightPx: Int,
    itemCount: Int,
    autoFollowPinned: Boolean
): ChatViewportScrollDecision {
    if (itemCount <= 0) return ChatViewportScrollDecision(ChatViewportScrollAction.NONE)
    if (previousViewportHeightPx <= 0 || currentViewportHeightPx <= 0) {
        return ChatViewportScrollDecision(ChatViewportScrollAction.NONE)
    }
    val shrinkPx = previousViewportHeightPx - currentViewportHeightPx
    if (shrinkPx <= 0) {
        return ChatViewportScrollDecision(ChatViewportScrollAction.NONE)
    }
    return if (autoFollowPinned) {
        ChatViewportScrollDecision(ChatViewportScrollAction.SCROLL_TO_BOTTOM, shrinkPx)
    } else {
        ChatViewportScrollDecision(ChatViewportScrollAction.SHIFT_BY_DELTA, shrinkPx)
    }
}

/**
 * Tracks whether the chat list should stay auto-pinned to the latest message.
 * Unlike observing raw `isScrollInProgress`, this only unpins when the *user*
 * initiates a drag/fling away from the bottom — preventing IME viewport shrinks
 * or programmatic scroll adjustments from accidentally breaking auto-follow.
 */
@Composable
internal fun rememberChatAutoFollowPinned(
    listState: LazyListState,
    isAtBottom: Boolean,
    resetKey: Any? = Unit
): MutableState<Boolean> {
    val autoFollowPinned = remember(resetKey) { mutableStateOf(true) }
    val isUserDragging by listState.interactionSource.collectIsDraggedAsState()
    var userInitiatedScroll by remember(resetKey) { mutableStateOf(false) }

    LaunchedEffect(isUserDragging) {
        if (isUserDragging) {
            userInitiatedScroll = true
        }
    }

    LaunchedEffect(isAtBottom, isUserDragging, listState.isScrollInProgress) {
        if (isAtBottom) {
            autoFollowPinned.value = true
            if (!isUserDragging && !listState.isScrollInProgress) {
                userInitiatedScroll = false
            }
        } else if (userInitiatedScroll) {
            autoFollowPinned.value = false
            if (!isUserDragging && !listState.isScrollInProgress) {
                userInitiatedScroll = false
            }
        }
    }

    return autoFollowPinned
}

/**
 * Scrolls a chat `LazyColumn` to the *true* bottom of its last item (not merely the top
 * of the last item), ensuring long AI responses are never truncated above the keyboard.
 */
internal suspend fun scrollLazyListToBottom(
    listState: LazyListState,
    itemCount: Int,
    animate: Boolean = false
) {
    val total = maxOf(itemCount, listState.layoutInfo.totalItemsCount)
    if (total <= 0) return
    val lastIndex = total - 1
    val bottomScrollOffset = Int.MAX_VALUE / 4
    if (!animate) {
        runCatching { listState.scrollToItem(lastIndex, scrollOffset = bottomScrollOffset) }
        return
    }
    val layoutInfo = listState.layoutInfo
    val lastVisible = layoutInfo.visibleItemsInfo.lastOrNull { it.index == lastIndex }
    if (lastVisible != null) {
        val remaining = (lastVisible.offset + lastVisible.size + layoutInfo.afterContentPadding) -
            layoutInfo.viewportEndOffset
        if (remaining > 0) {
            runCatching { listState.animateScrollBy(remaining.toFloat()) }
        }
    } else {
        runCatching { listState.animateScrollToItem(lastIndex) }
        val after = listState.layoutInfo
        val lastNow = after.visibleItemsInfo.lastOrNull { it.index == lastIndex }
        if (lastNow != null) {
            val remaining = (lastNow.offset + lastNow.size + after.afterContentPadding) -
                after.viewportEndOffset
            if (remaining > 0) {
                runCatching { listState.animateScrollBy(remaining.toFloat()) }
            }
        }
    }
}

/**
 * Synchronizes a chat `LazyColumn` with virtual keyboard (IME) animations, composer focus,
 * and multi-line input height growth so the latest messages slide smoothly upward instead
 * of being covered by the rising keyboard.
 */
@Composable
internal fun ChatImeAutoScrollEffect(
    listState: LazyListState,
    itemCount: Int,
    isComposerFocused: Boolean,
    autoFollowPinned: Boolean,
    enabled: Boolean = true
) {
    val density = LocalDensity.current
    val imeBottomPx = WindowInsets.ime.getBottom(density)
    val latestItemCount by rememberUpdatedState(itemCount)
    val latestPinned by rememberUpdatedState(autoFollowPinned)
    val latestEnabled by rememberUpdatedState(enabled)

    // 1. Frame-locked viewport height shrink compensation (covers 120Hz IME animation
    //    AND multi-line composer expansion in a single unified signal).
    val hasItems = itemCount > 0
    LaunchedEffect(listState, enabled, hasItems) {
        if (!enabled || !hasItems) return@LaunchedEffect
        var prevViewportHeight = 0
        snapshotFlow { listState.layoutInfo.viewportSize.height }
            .distinctUntilChanged()
            .collect { currentHeight ->
                val decision = computeChatViewportShrinkScroll(
                    previousViewportHeightPx = prevViewportHeight,
                    currentViewportHeightPx = currentHeight,
                    itemCount = latestItemCount,
                    autoFollowPinned = latestPinned
                )
                prevViewportHeight = currentHeight
                if (!latestEnabled) return@collect
                when (decision.action) {
                    ChatViewportScrollAction.SCROLL_TO_BOTTOM -> {
                        scrollLazyListToBottom(listState, latestItemCount, animate = false)
                    }
                    ChatViewportScrollAction.SHIFT_BY_DELTA -> {
                        runCatching { listState.scrollBy(decision.deltaPx.toFloat()) }
                    }
                    ChatViewportScrollAction.NONE -> Unit
                }
            }
    }

    // 2. Composer focus & IME inset settle safeguard: ensures even instantaneous IME shows
    //    or already-open keyboards keep the true bottom visible when entering the input box.
    var prevImeBottom by remember { mutableIntStateOf(imeBottomPx) }
    LaunchedEffect(imeBottomPx, isComposerFocused, enabled) {
        val imeGrew = imeBottomPx > prevImeBottom
        prevImeBottom = imeBottomPx
        if (!enabled || latestItemCount <= 0) return@LaunchedEffect
        if ((isComposerFocused && latestPinned) || (imeGrew && latestPinned)) {
            scrollLazyListToBottom(listState, latestItemCount, animate = false)
            if (isComposerFocused && imeBottomPx == 0) {
                // Re-check once after soft keyboard starts/finishes rising on OEM IMEs.
                delay(180L)
                if (latestEnabled && latestPinned && latestItemCount > 0) {
                    scrollLazyListToBottom(listState, latestItemCount, animate = false)
                }
            }
        }
    }
}
