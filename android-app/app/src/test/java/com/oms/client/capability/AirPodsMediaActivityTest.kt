package com.oms.client.capability

import org.junit.Assert.*
import org.junit.Test

class AirPodsMediaActivityTest {
    @Test fun douyinPausePlayPauseProducesANewEdgeWithoutAMediaSession() {
        // Real-device contrast: playback configurations stayed STARTED in all
        // three states; only isMusicActive followed the user's pause/play action.
        val samples = listOf(false, true, false, true).map {
            AirPodsMediaActivity.isActive(
                speaking = false,
                inCall = false,
                sessionPlaying = false,
                musicActive = it,
                playbackConfigActive = true,
                mediaAudible = true
            )
        }
        assertEquals(listOf(false, true, false, true), samples)
    }

    @Test fun mutedPhoneStreamWithoutMediaSessionNeverClaimsAirpods() {
        // Reproduces WeChat Subscription Feed inline preview with phone media volume at 0%.
        assertFalse(
            AirPodsMediaActivity.isActive(
                speaking = false,
                inCall = false,
                sessionPlaying = false,
                musicActive = true,
                playbackConfigActive = true,
                mediaAudible = false
            )
        )
    }

    @Test fun audioFlingerStandbyTailWithoutActiveMediaPlayerNeverClaimsAirpods() {
        // AudioManager.isMusicActive stays true for ~1.5s after brief sounds stop.
        assertFalse(
            AirPodsMediaActivity.isActive(
                speaking = false,
                inCall = false,
                sessionPlaying = false,
                musicActive = true,
                playbackConfigActive = false,
                mediaAudible = true
            )
        )
    }

    @Test fun mediaSessionAndCallRemainValidEvenWhenSpeakerVolumeIsMuted() {
        assertTrue(
            AirPodsMediaActivity.isActive(
                speaking = false,
                inCall = false,
                sessionPlaying = true,
                musicActive = false,
                playbackConfigActive = false,
                mediaAudible = false
            )
        )
        assertTrue(
            AirPodsMediaActivity.isActive(
                speaking = false,
                inCall = true,
                sessionPlaying = false,
                musicActive = false,
                playbackConfigActive = false,
                mediaAudible = false
            )
        )
    }

    @Test fun ownSpeechNeverClaimsEvenWhenSystemMusicFlagIsSet() {
        assertFalse(AirPodsMediaActivity.isActive(true, false, true, true))
        assertFalse(AirPodsMediaActivity.isActive(true, true, false, false))
    }

    @Test fun rawMusicActiveUsesLongerConfirmationWindowThanExplicitSignals() {
        assertTrue(
            AirPodsMediaActivity.confirmationDelayMs(inCall = false, sessionPlaying = false) >
                AirPodsMediaActivity.confirmationDelayMs(inCall = false, sessionPlaying = true)
        )
        assertEquals(350L, AirPodsMediaActivity.confirmationDelayMs(inCall = true, sessionPlaying = false))
    }
}
