package com.oms.core.ai

import java.util.UUID

data class VideoShotSpec(
    val shotIndex: Int,
    val durationSec: Int, // 3..15
    val cameraMovement: String,
    val actionPrompt: String,
    val subtitleLine: String = "",
    val continuityMode: String = "reference_anchored", // "reference_anchored" | "prev_last_frame"
    val status: String = "PLANNED", // PLANNED | GENERATING | READY | FAILED
    val clipLocalPath: String = "",
    val errorHint: String = ""
)

data class VideoProjectSpec(
    val projectId: String,
    val title: String,
    val aspectRatio: String = "9:16", // "9:16" | "16:9"
    val resolution: String = "720p",  // "720p" | "1080p"
    val visualStylePrompt: String,
    val characterBible: String,
    val transitionStyle: String = "crossfade", // "crossfade" | "fade_black" | "cut"
    val burnSubtitles: Boolean = true,
    val anchorImagePath: String = "",
    val bgmAudioPath: String = "",
    val shots: List<VideoShotSpec>,
    val overallStatus: String = "BLUEPRINT", // BLUEPRINT | SHOOTING | ASSEMBLING | COMPLETED | ERROR
    val progressLabel: String = "",
    val finalVideoPath: String = "",
    val assemblerUsed: String = ""
) {
    val totalPlannedDurationSec: Int
        get() = shots.sumOf { it.durationSec.coerceIn(3, 15) }

    fun toJson(): String {
        val shotMaps = shots.map { s ->
            linkedMapOf<String, Any?>(
                "shotIndex" to s.shotIndex,
                "durationSec" to s.durationSec.coerceIn(3, 15),
                "cameraMovement" to s.cameraMovement,
                "actionPrompt" to s.actionPrompt,
                "subtitleLine" to s.subtitleLine,
                "continuityMode" to s.continuityMode,
                "status" to s.status,
                "clipLocalPath" to s.clipLocalPath,
                "errorHint" to s.errorHint
            )
        }
        return MiniJson.stringify(
            linkedMapOf(
                "projectId" to projectId,
                "title" to title,
                "aspectRatio" to aspectRatio,
                "resolution" to resolution,
                "visualStylePrompt" to visualStylePrompt,
                "characterBible" to characterBible,
                "transitionStyle" to transitionStyle,
                "burnSubtitles" to burnSubtitles,
                "anchorImagePath" to anchorImagePath,
                "bgmAudioPath" to bgmAudioPath,
                "overallStatus" to overallStatus,
                "progressLabel" to progressLabel,
                "finalVideoPath" to finalVideoPath,
                "assemblerUsed" to assemblerUsed,
                "shots" to shotMaps
            )
        )
    }

    companion object {
        @Suppress("UNCHECKED_CAST")
        fun fromJson(raw: String): VideoProjectSpec? = runCatching {
            val m = MiniJson.parseObject(MiniJson.extractJsonObject(raw))
            val rawShots = m["shots"] as? List<*> ?: emptyList<Any?>()
            val parsedShots = rawShots.mapIndexedNotNull { idx, it ->
                val sm = it as? Map<String, Any?> ?: return@mapIndexedNotNull null
                val dur = ((sm["durationSec"] as? Number)?.toInt()
                    ?: sm["durationSec"]?.toString()?.filter(Char::isDigit)?.toIntOrNull()
                    ?: 6).coerceIn(3, 15)
                VideoShotSpec(
                    shotIndex = (sm["shotIndex"] as? Number)?.toInt() ?: (idx + 1),
                    durationSec = dur,
                    cameraMovement = sm["cameraMovement"]?.toString().orEmpty().ifBlank { "电影平推" },
                    actionPrompt = sm["actionPrompt"]?.toString().orEmpty(),
                    subtitleLine = sm["subtitleLine"]?.toString().orEmpty(),
                    continuityMode = sm["continuityMode"]?.toString().orEmpty().ifBlank { "reference_anchored" },
                    status = sm["status"]?.toString().orEmpty().ifBlank { "PLANNED" },
                    clipLocalPath = sm["clipLocalPath"]?.toString().orEmpty(),
                    errorHint = sm["errorHint"]?.toString().orEmpty()
                )
            }
            if (parsedShots.isEmpty()) return null
            VideoProjectSpec(
                projectId = m["projectId"]?.toString().orEmpty().ifBlank { "vid_${UUID.randomUUID().toString().take(8)}" },
                title = m["title"]?.toString().orEmpty().ifBlank { "AI 短片企划" },
                aspectRatio = m["aspectRatio"]?.toString().orEmpty().let { if (it == "16:9") "16:9" else "9:16" },
                resolution = m["resolution"]?.toString().orEmpty().ifBlank { "720p" },
                visualStylePrompt = m["visualStylePrompt"]?.toString().orEmpty().ifBlank { "Cinematic natural lighting, 35mm film look" },
                characterBible = m["characterBible"]?.toString().orEmpty(),
                transitionStyle = m["transitionStyle"]?.toString().orEmpty().ifBlank { "crossfade" },
                burnSubtitles = m["burnSubtitles"] != false,
                anchorImagePath = m["anchorImagePath"]?.toString().orEmpty(),
                bgmAudioPath = m["bgmAudioPath"]?.toString().orEmpty(),
                shots = parsedShots,
                overallStatus = m["overallStatus"]?.toString().orEmpty().ifBlank { "BLUEPRINT" },
                progressLabel = m["progressLabel"]?.toString().orEmpty(),
                finalVideoPath = m["finalVideoPath"]?.toString().orEmpty(),
                assemblerUsed = m["assemblerUsed"]?.toString().orEmpty()
            )
        }.getOrNull()
    }
}

data class SongLyricSection(
    val sectionTag: String, // e.g. "[Verse 1]", "[Chorus]"
    val lyrics: String
)

data class SongProjectSpec(
    val projectId: String,
    val title: String,
    val genreStyle: String, // e.g. "City Pop, Warm Synth, Groovy Bass"
    val bpm: Int = 108,
    val vocalProfile: String = "清澈松弛女声", // "清澈松弛女声" | "温暖磁性男声" | "纯音乐 Instrumental"
    val moodSummary: String = "",
    val coverPrompt: String = "",
    val sections: List<SongLyricSection>,
    val overallStatus: String = "BLUEPRINT", // BLUEPRINT | RECORDING | COMPLETED | ERROR
    val progressLabel: String = "",
    val coverImagePath: String = "",
    val takeAPath: String = "",
    val takeBPath: String = "",
    val selectedTake: String = "A"
) {
    fun formattedLyricsSheet(): String =
        sections.joinToString("\n\n") { "${it.sectionTag}\n${it.lyrics.trim()}" }.trim()

    fun buildProducerPrompt(variantB: Boolean = false): String = buildString {
        val isInstrumental = vocalProfile.lowercase().contains("instrumental") || vocalProfile.contains("纯音乐")
        appendLine("Title: $title")
        appendLine("Genre & Arrangement: $genreStyle" + if (variantB) ", richer acoustic texture, dynamic rhythmic variation" else ", radio-ready polished production, memorable hook")
        appendLine("Tempo: $bpm BPM")
        appendLine("Mood: $moodSummary")
        if (isInstrumental) {
            appendLine("Vocals: Purely instrumental track, no vocals.")
        } else {
            appendLine("Vocals: Expressive $vocalProfile, clear studio articulation.")
            appendLine()
            appendLine("Lyrics:")
            appendLine(formattedLyricsSheet())
        }
    }.trim()

    fun toJson(): String {
        val secMaps = sections.map { linkedMapOf("sectionTag" to it.sectionTag, "lyrics" to it.lyrics) }
        return MiniJson.stringify(
            linkedMapOf(
                "projectId" to projectId,
                "title" to title,
                "genreStyle" to genreStyle,
                "bpm" to bpm,
                "vocalProfile" to vocalProfile,
                "moodSummary" to moodSummary,
                "coverPrompt" to coverPrompt,
                "overallStatus" to overallStatus,
                "progressLabel" to progressLabel,
                "coverImagePath" to coverImagePath,
                "takeAPath" to takeAPath,
                "takeBPath" to takeBPath,
                "selectedTake" to selectedTake,
                "sections" to secMaps
            )
        )
    }

    companion object {
        @Suppress("UNCHECKED_CAST")
        fun fromJson(raw: String): SongProjectSpec? = runCatching {
            val m = MiniJson.parseObject(MiniJson.extractJsonObject(raw))
            val rawSecs = m["sections"] as? List<*> ?: emptyList<Any?>()
            val secs = rawSecs.mapNotNull { item ->
                val sm = item as? Map<String, Any?> ?: return@mapNotNull null
                val tag = sm["sectionTag"]?.toString().orEmpty().ifBlank { "[Verse]" }
                val lyr = sm["lyrics"]?.toString().orEmpty()
                SongLyricSection(tag, lyr)
            }
            if (secs.isEmpty()) return null
            SongProjectSpec(
                projectId = m["projectId"]?.toString().orEmpty().ifBlank { "song_${UUID.randomUUID().toString().take(8)}" },
                title = m["title"]?.toString().orEmpty().ifBlank { "AI 原创单曲" },
                genreStyle = m["genreStyle"]?.toString().orEmpty().ifBlank { "Indie Pop, Acoustic Guitar, Warm Synth" },
                bpm = ((m["bpm"] as? Number)?.toInt() ?: m["bpm"]?.toString()?.toIntOrNull() ?: 104).coerceIn(55, 185),
                vocalProfile = m["vocalProfile"]?.toString().orEmpty().ifBlank { "清澈松弛女声" },
                moodSummary = m["moodSummary"]?.toString().orEmpty(),
                coverPrompt = m["coverPrompt"]?.toString().orEmpty(),
                sections = secs,
                overallStatus = m["overallStatus"]?.toString().orEmpty().ifBlank { "BLUEPRINT" },
                progressLabel = m["progressLabel"]?.toString().orEmpty(),
                coverImagePath = m["coverImagePath"]?.toString().orEmpty(),
                takeAPath = m["takeAPath"]?.toString().orEmpty(),
                takeBPath = m["takeBPath"]?.toString().orEmpty(),
                selectedTake = m["selectedTake"]?.toString().orEmpty().ifBlank { "A" }
            )
        }.getOrNull()
    }
}

class CreativeStudioPlanner(
    private val llmEngine: DualLlmEngine
) {
    suspend fun planVideoStoryboard(
        userIdea: String,
        preferredAspectRatio: String = "9:16"
    ): VideoProjectSpec {
        val sysPrompt = """
            你是顶级电影分镜导演与 AI 制片编排专家（OmsVideoStudio Director）。
            请将用户的视频想法拆解为结构严密、前后角色与画风高度统一的多镜头完整成片脚本（通常 3~6 个镜头，每镜时长 4~10 秒，总长约 18~45 秒）。
            准则：
            1. `aspectRatio`：竖屏短视频/朋友圈/抖音选 `"9:16"`，横屏电影/产品演示选 `"16:9"`（若用户未指明，默认 `"$preferredAspectRatio"`）。
            2. `characterBible`：用具体英文视觉词精准锁定主角外貌、服饰、年龄与主场景特征（供定妆参考图生成，防止跨镜头换脸）。
            3. `visualStylePrompt`：全局光影、色彩与摄影机质感英文描述（如 `"Warm golden hour sunlight, 35mm cinema lens, shallow depth of field"`）。
            4. 每个分镜 `shots[]` 包含：
               - `shotIndex`: 1..N
               - `durationSec`: 4..12 之间的整数
               - `cameraMovement`: 中文简述景别与运镜（如 `"特写推镜"`、`"中景跟拍"`、`"航拍拉远"`）
               - `actionPrompt`: 详细英文动态画面、主体动作与环境音效描述（直接喂给 `gemini-omni-1.2-flash` 有声视频模型）
               - `subtitleLine`: 精炼有感染力的中文旁白或台词字幕（单行 18 字以内）
               - `continuityMode`: 独立机位填 `"reference_anchored"`，需紧接上一镜画面一镜到底填 `"prev_last_frame"`（第 1 镜固定填 `"reference_anchored"`）。
            严格只输出一个合法 JSON 对象，字段名：
            {"title":"...","aspectRatio":"9:16","visualStylePrompt":"...","characterBible":"...","transitionStyle":"crossfade","burnSubtitles":true,"shots":[{"shotIndex":1,"durationSec":6,"cameraMovement":"...","actionPrompt":"...","subtitleLine":"...","continuityMode":"reference_anchored"}]}
        """.trimIndent()

        val completedText = runCatching {
            llmEngine.completeSync(
                intent = RouteIntent.AUTO,
                developerPrompt = sysPrompt,
                turns = listOf(LlmTurnMessage("user", userIdea)),
                jsonMode = true
            ).fullText
        }.recoverCatching {
            llmEngine.completeSync(
                intent = RouteIntent.AUTO,
                developerPrompt = sysPrompt,
                turns = listOf(LlmTurnMessage("user", userIdea)),
                jsonMode = false
            ).fullText
        }.getOrDefault("")

        return VideoProjectSpec.fromJson(completedText)?.copy(
            projectId = "vid_${UUID.randomUUID().toString().take(8)}",
            overallStatus = "BLUEPRINT"
        ) ?: VideoProjectSpec(
            projectId = "vid_${UUID.randomUUID().toString().take(8)}",
            title = userIdea.take(18).ifBlank { "AI 创意短片" },
            aspectRatio = preferredAspectRatio,
            visualStylePrompt = "Cinematic natural lighting, 35mm lens, crisp 4k detail",
            characterBible = "Consistent protagonist and cohesive color palette",
            shots = listOf(
                VideoShotSpec(1, 6, "全景建立", "Establishing shot of $userIdea, natural ambient sound", userIdea.take(16)),
                VideoShotSpec(2, 6, "中景推进", "Medium tracking shot continuing $userIdea, dynamic motion", "细节与情绪推进"),
                VideoShotSpec(3, 6, "特写收尾", "Warm cinematic close-up ending shot of $userIdea, gentle resolution", "余韵悠长")
            )
        )
    }

    suspend fun planSongProject(userIdea: String): SongProjectSpec {
        val sysPrompt = """
            你是金牌音乐制作人与词曲作者（OmsSongStudio Producer）。
            请将用户的想法、故事或心情策划为一首结构完整、押韵抓耳、编曲考究的原创单曲企划。
            准则：
            1. `genreStyle`：用英文给出精准流派、配器与制作质感标签（如 `"City Pop, Rhodes Electric Piano, Slap Bass, Crisp Drums"`）。
            2. `bpm`：65~150 之间契合情绪的速度整数。
            3. `vocalProfile`：从 `"清澈松弛女声"`、`"温暖磁性男声"`、`"纯音乐 Instrumental"` 中选择最贴合的一项（或贴合用户指定）。
            4. `coverPrompt`：方形黑胶专辑封面艺术插画或摄影英文提示词（不含杂乱小字）。
            5. `sections`：按标准流行曲式编排 4~6 段（如 `[Intro]`、`[Verse 1]`、`[Chorus]`、`[Verse 2]`、`[Bridge]`、`[Outro]`），歌词讲究韵脚、画面感与呼吸停顿。
            严格只输出一个合法 JSON 对象：
            {"title":"歌名","genreStyle":"...","bpm":106,"vocalProfile":"清澈松弛女声","moodSummary":"松弛海风与自由傍晚","coverPrompt":"...","sections":[{"sectionTag":"[Verse 1]","lyrics":"第一句\n第二句"},{"sectionTag":"[Chorus]","lyrics":"副歌第一句\n副歌第二句"}]}
        """.trimIndent()

        val completedText = runCatching {
            llmEngine.completeSync(
                intent = RouteIntent.AUTO,
                developerPrompt = sysPrompt,
                turns = listOf(LlmTurnMessage("user", userIdea)),
                jsonMode = true
            ).fullText
        }.recoverCatching {
            llmEngine.completeSync(
                intent = RouteIntent.AUTO,
                developerPrompt = sysPrompt,
                turns = listOf(LlmTurnMessage("user", userIdea)),
                jsonMode = false
            ).fullText
        }.getOrDefault("")
        return SongProjectSpec.fromJson(completedText)?.copy(
            projectId = "song_${UUID.randomUUID().toString().take(8)}",
            overallStatus = "BLUEPRINT"
        ) ?: SongProjectSpec(
            projectId = "song_${UUID.randomUUID().toString().take(8)}",
            title = userIdea.take(14).ifBlank { "晚风与远方" },
            genreStyle = "Indie City Pop, Warm Synth, Acoustic Guitar, Gentle Groove",
            bpm = 104,
            vocalProfile = "清澈松弛女声",
            moodSummary = userIdea.take(36),
            coverPrompt = "Minimalist vinyl album cover art inspired by $userIdea, warm sunset palette, artistic photography",
            sections = listOf(
                SongLyricSection("[Verse 1]", "$userIdea\n微风吹过街角的霓虹"),
                SongLyricSection("[Chorus]", "把脚步放慢一点\n让此刻的旋律留在心间"),
                SongLyricSection("[Outro]", "余音轻轻散在夜色里")
            )
        )
    }

    fun convertSongToMvSpec(
        song: SongProjectSpec,
        selectedAudioPath: String
    ): VideoProjectSpec {
        val lyricSections = song.sections.filter { it.lyrics.isNotBlank() }.take(5)
        val shots = (if (lyricSections.isNotEmpty()) lyricSections else listOf(SongLyricSection("[Chorus]", song.title)))
            .mapIndexed { idx, sec ->
                val firstLine = sec.lyrics.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty().take(18)
                val cam = when (idx % 3) {
                    0 -> "氛围全景推进"
                    1 -> "光影跟拍特写"
                    else -> "慢动作情绪镜头"
                }
                VideoShotSpec(
                    shotIndex = idx + 1,
                    durationSec = 6,
                    cameraMovement = cam,
                    actionPrompt = "Music video scene (${song.bpm} BPM, ${song.moodSummary.ifBlank { song.genreStyle }}): cinematic visual interpretation of '$firstLine', rhythmic camera motion, expressive lighting",
                    subtitleLine = firstLine
                )
            }
        return VideoProjectSpec(
            projectId = "mv_${UUID.randomUUID().toString().take(8)}",
            title = "《${song.title}》官方 MV",
            aspectRatio = "9:16",
            visualStylePrompt = song.coverPrompt.ifBlank { "Artistic music video cinematography, dreamy color grading, 35mm film grain" },
            characterBible = "Consistent MV protagonist matching album aesthetic (${song.moodSummary})",
            transitionStyle = "crossfade",
            burnSubtitles = true,
            anchorImagePath = song.coverImagePath,
            bgmAudioPath = selectedAudioPath,
            shots = shots
        )
    }
}
