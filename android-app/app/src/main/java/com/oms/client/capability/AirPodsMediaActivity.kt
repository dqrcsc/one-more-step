package com.oms.client.capability

internal object AirPodsMediaActivity {
    // Playback configurations can remain STARTED while Douyin is paused, so they are
    // never an independent trigger. Conversely, AudioManager.isMusicActive alone stays
    // true during AudioFlinger's ~1.5s standby tail and for muted inline feed previews
    // (e.g. WeChat Subscription Feed at 0% media volume), so raw isMusicActive without
    // a MediaSession must also be backed by an active media/game/voice player AND an
    // audible phone media stream.
    fun isActive(
        speaking: Boolean,
        inCall: Boolean,
        sessionPlaying: Boolean,
        musicActive: Boolean,
        playbackConfigActive: Boolean = true,
        mediaAudible: Boolean = true
    ): Boolean {
        if (speaking) return false
        if (inCall || sessionPlaying) return true
        return musicActive && playbackConfigActive && mediaAudible
    }

    // Calls and explicit MediaSession playback are high-confidence triggers; raw
    // isMusicActive without a MediaSession requires a longer sustained window to
    // reject brief scroll-past feed previews and transient sound effects.
    fun confirmationDelayMs(inCall: Boolean, sessionPlaying: Boolean): Long =
        if (inCall || sessionPlaying) 350L else 900L
}
