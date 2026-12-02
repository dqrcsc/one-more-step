package com.oms.client.creative

import com.oms.core.ai.VideoProjectSpec
import com.oms.core.ai.VideoShotSpec
import org.junit.Assert.*
import org.junit.Test

class GoogleFlowHandoffTest {
    @Test fun buildFlowShotPromptIncludesStyleCharacterCameraAndRatio() {
        val shot = VideoShotSpec(
            shotIndex = 2,
            durationSec = 6,
            cameraMovement = "slow dolly-in",
            actionPrompt = "A cyclist glides past glowing lanterns in warm drizzle",
            subtitleLine = "雨夜的街角"
        )
        val spec = VideoProjectSpec(
            projectId = "p1",
            title = "雨夜骑行",
            aspectRatio = "9:16",
            visualStylePrompt = "35mm Kodak film look, moody neon reflections",
            characterBible = "young woman in yellow raincoat",
            shots = listOf(shot)
        )
        val prompt = GoogleFlowHandoff.buildFlowShotPrompt(spec, shot)
        assertTrue(prompt.contains("A cyclist glides past glowing lanterns"))
        assertTrue(prompt.contains("slow dolly-in"))
        assertTrue(prompt.contains("young woman in yellow raincoat"))
        assertTrue(prompt.contains("35mm Kodak film look"))
        assertTrue(prompt.contains("9:16 vertical"))
        assertTrue(prompt.contains("~6s"))
    }

    @Test fun buildFlowProjectPromptFormatsMultiShotStoryboard() {
        val spec = VideoProjectSpec(
            projectId = "p2",
            title = "晨光咖啡",
            aspectRatio = "16:9",
            visualStylePrompt = "warm morning sunlight",
            characterBible = "ceramic pour-over dripper on oak table",
            shots = listOf(
                VideoShotSpec(1, 5, "close-up", "Hot water spirals over freshly ground coffee"),
                VideoShotSpec(2, 5, "wide pull-back", "Steam rises in sunbeams across a quiet studio")
            )
        )
        val prompt = GoogleFlowHandoff.buildFlowProjectPrompt(spec)
        assertTrue(prompt.contains("Title: 晨光咖啡"))
        assertTrue(prompt.contains("Shot 1 (5s) [close-up]"))
        assertTrue(prompt.contains("Shot 2 (5s) [wide pull-back]"))
        assertTrue(prompt.contains("16:9 widescreen"))
    }
}
