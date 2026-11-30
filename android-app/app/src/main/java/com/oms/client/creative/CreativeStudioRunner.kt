package com.oms.client.creative

import android.content.Context
import android.util.Base64
import com.oms.client.capability.NotificationExecutor
import com.oms.client.cockpit.ChatMemoryRepository
import com.oms.client.transport.OmsTransportClient
import com.oms.core.ai.CreativeMediaEngine
import com.oms.core.ai.ModelRoleCategory
import com.oms.core.ai.SongProjectSpec
import com.oms.core.ai.VideoProjectSpec
import com.oms.core.ai.VideoShotSpec
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * Stateful background orchestrator for `OmsVideoStudio` (anchor sheet -> parallel/chained R2V shots ->
 * Mac FFmpeg / Android MediaMuxer auto-edit assembly & single-shot lossless retake) and `OmsSongStudio`
 * (Take A / Take B dual recording + square vinyl album cover).
 */
class CreativeStudioRunner(
    private val appContext: Context,
    private val scope: CoroutineScope,
    private val chatRepo: ChatMemoryRepository,
    private val creativeEngine: CreativeMediaEngine,
    private val transportClient: OmsTransportClient
) {
    private val activeJobs = ConcurrentHashMap<String, Job>()
    private val studioDir: File
        get() = File(appContext.filesDir, "creative_studio").apply { mkdirs() }

    private fun updateCardSpecInDb(
        threadId: String,
        messageId: String,
        cardId: String,
        newExtraJson: String,
        newStatus: String,
        newSubtitle: String,
        topImageLocalPath: String? = null
    ) {
        val currentMsgs = chatRepo.loadMessagesForThread(threadId)
        val target = currentMsgs.firstOrNull { it.messageId == messageId } ?: return
        val updatedCards = target.richCards.map { rc ->
            if (rc.cardId == cardId) {
                rc.copy(extra = newExtraJson, status = newStatus, subtitle = newSubtitle)
            } else rc
        }
        chatRepo.upsertMessage(
            target.copy(
                richCards = updatedCards,
                imageLocalPath = topImageLocalPath ?: target.imageLocalPath
            ),
            autoTitleFromFirstUserTurn = false
        )
    }

    fun startFullVideoProduction(
        threadId: String,
        messageId: String,
        cardId: String,
        spec: VideoProjectSpec
    ) {
        activeJobs[cardId]?.cancel()
        activeJobs[cardId] = scope.launch(Dispatchers.IO) {
            var current = spec.copy(
                overallStatus = "SHOOTING",
                progressLabel = "正在生成角色与主场景定妆锚定图…"
            )
            updateCardSpecInDb(threadId, messageId, cardId, current.toJson(), "running", current.progressLabel)

            try {
                // Step 1: Ensure Character/Style Reference Anchor Sheet for cross-shot visual consistency
                var anchorPath = current.anchorImagePath
                if (anchorPath.isBlank() || !File(anchorPath).exists()) {
                    if (current.characterBible.isNotBlank() || current.visualStylePrompt.isNotBlank()) {
                        runCatching {
                            val anchorPrompt = "Character and scene reference sheet: ${current.characterBible}. Visual style: ${current.visualStylePrompt}. Clean composition, consistent lighting."
                            val imgRes = creativeEngine.generateCreativeMedia(ModelRoleCategory.IMAGE_GENERATION, anchorPrompt)
                            val anchorFile = File(studioDir, "${current.projectId}_anchor.png")
                            anchorFile.writeBytes(imgRes.bytes)
                            anchorPath = anchorFile.absolutePath
                        }
                    }
                }
                val uploadedRefUri = if (anchorPath.isNotBlank() && File(anchorPath).exists()) {
                    creativeEngine.uploadReferenceImageForStudio(File(anchorPath).readBytes(), "image/png")
                } else null

                current = current.copy(anchorImagePath = anchorPath)

                // Step 2: Generate shots (parallel for independent `reference_anchored` shots, sequential for `prev_last_frame`)
                val mutableShots = current.shots.toMutableList()
                val sem = Semaphore(2)

                // First run all independent shots that aren't READY yet in parallel (max 2 concurrent)
                val firstShotError = java.util.concurrent.atomic.AtomicReference<Throwable?>(null)
                coroutineScope {
                    val deferreds = mutableShots.indices
                        .filter { idx ->
                            val s = mutableShots[idx]
                            (s.status != "READY" || !File(s.clipLocalPath).exists()) &&
                                (idx == 0 || s.continuityMode != "prev_last_frame")
                        }
                        .map { idx ->
                            async {
                                sem.withPermit {
                                    synchronized(mutableShots) {
                                        mutableShots[idx] = mutableShots[idx].copy(status = "GENERATING", errorHint = "")
                                        current = current.copy(
                                            shots = mutableShots.toList(),
                                            progressLabel = "正在摄制分镜 (${mutableShots.count { it.status == "READY" }}/${mutableShots.size})…"
                                        )
                                        updateCardSpecInDb(threadId, messageId, cardId, current.toJson(), "running", current.progressLabel)
                                    }
                                    val shot = mutableShots[idx]
                                    val fullPrompt = buildShotPrompt(current, shot)
                                    try {
                                        val vidRes = generateShotWithReferenceFallback(
                                            prompt = fullPrompt,
                                            aspectRatio = current.aspectRatio,
                                            durationSec = shot.durationSec,
                                            resolution = current.resolution,
                                            referenceImageUri = uploadedRefUri
                                        )
                                        val shotFile = File(studioDir, "${current.projectId}_shot_${shot.shotIndex}_${System.currentTimeMillis()}.mp4")
                                        shotFile.writeBytes(vidRes.bytes)
                                        synchronized(mutableShots) {
                                            mutableShots[idx] = shot.copy(status = "READY", clipLocalPath = shotFile.absolutePath, errorHint = "")
                                            current = current.copy(
                                                shots = mutableShots.toList(),
                                                progressLabel = "已完成 ${mutableShots.count { it.status == "READY" }}/${mutableShots.size} 个分镜…"
                                            )
                                            updateCardSpecInDb(threadId, messageId, cardId, current.toJson(), "running", current.progressLabel)
                                        }
                                    } catch (shotErr: Throwable) {
                                        if (shotErr is kotlinx.coroutines.CancellationException) throw shotErr
                                        firstShotError.compareAndSet(null, shotErr)
                                        synchronized(mutableShots) {
                                            mutableShots[idx] = shot.copy(
                                                status = "FAILED",
                                                errorHint = shotErr.message?.take(140).orEmpty()
                                            )
                                            current = current.copy(shots = mutableShots.toList())
                                            updateCardSpecInDb(threadId, messageId, cardId, current.toJson(), "running", current.progressLabel)
                                        }
                                    }
                                }
                            }
                        }
                    deferreds.awaitAll()
                }
                firstShotError.get()?.let { throw it }

                // Next run any `prev_last_frame` chained shots sequentially using the preceding shot's tail frame
                for (idx in 1 until mutableShots.size) {
                    val shot = mutableShots[idx]
                    if (shot.status == "READY" && File(shot.clipLocalPath).exists()) continue
                    mutableShots[idx] = shot.copy(status = "GENERATING", errorHint = "")
                    current = current.copy(
                        shots = mutableShots.toList(),
                        progressLabel = "正在衔接连续运镜 第 ${shot.shotIndex} 镜…"
                    )
                    updateCardSpecInDb(threadId, messageId, cardId, current.toJson(), "running", current.progressLabel)

                    val prevClip = mutableShots[idx - 1].clipLocalPath
                    val tailPng = LocalVideoStitcher.extractLastFramePng(prevClip)
                    val firstFrameUri = tailPng?.let { creativeEngine.uploadReferenceImageForStudio(it, "image/png") }
                    try {
                        val vidRes = generateShotWithReferenceFallback(
                            prompt = buildShotPrompt(current, shot),
                            aspectRatio = current.aspectRatio,
                            durationSec = shot.durationSec.coerceAtMost(10),
                            resolution = current.resolution,
                            firstFrameUri = firstFrameUri,
                            referenceImageUri = if (firstFrameUri == null) uploadedRefUri else null
                        )
                        val shotFile = File(studioDir, "${current.projectId}_shot_${shot.shotIndex}_${System.currentTimeMillis()}.mp4")
                        shotFile.writeBytes(vidRes.bytes)
                        mutableShots[idx] = shot.copy(status = "READY", clipLocalPath = shotFile.absolutePath, errorHint = "")
                        current = current.copy(
                            shots = mutableShots.toList(),
                            progressLabel = "已完成 ${mutableShots.count { it.status == "READY" }}/${mutableShots.size} 个分镜…"
                        )
                        updateCardSpecInDb(threadId, messageId, cardId, current.toJson(), "running", current.progressLabel)
                    } catch (shotErr: Throwable) {
                        if (shotErr is kotlinx.coroutines.CancellationException) throw shotErr
                        mutableShots[idx] = shot.copy(status = "FAILED", errorHint = shotErr.message?.take(140).orEmpty())
                        current = current.copy(shots = mutableShots.toList())
                        throw shotErr
                    }
                }

                current = current.copy(shots = mutableShots.toList())
                assembleFinalCutAndPersist(threadId, messageId, cardId, current)
            } catch (e: Throwable) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                val errSpec = current.copy(
                    overallStatus = "ERROR",
                    progressLabel = "摄制中断：${e.message?.take(160) ?: "请检查网络或 Gemini Key"}"
                )
                updateCardSpecInDb(threadId, messageId, cardId, errSpec.toJson(), "error", errSpec.progressLabel)
            }
        }
    }

    fun retakeSingleVideoShot(
        threadId: String,
        messageId: String,
        cardId: String,
        spec: VideoProjectSpec,
        targetShotIndex: Int,
        updatedShotPrompt: String? = null,
        updatedSubtitle: String? = null,
        updatedDurationSec: Int? = null
    ) {
        activeJobs[cardId]?.cancel()
        activeJobs[cardId] = scope.launch(Dispatchers.IO) {
            val idx = spec.shots.indexOfFirst { it.shotIndex == targetShotIndex }
            if (idx < 0) return@launch
            val mutableShots = spec.shots.toMutableList()
            val oldShot = mutableShots[idx]
            val targetShot = oldShot.copy(
                actionPrompt = updatedShotPrompt?.ifBlank { oldShot.actionPrompt } ?: oldShot.actionPrompt,
                subtitleLine = updatedSubtitle ?: oldShot.subtitleLine,
                durationSec = (updatedDurationSec ?: oldShot.durationSec).coerceIn(3, 15),
                status = "GENERATING",
                errorHint = ""
            )
            mutableShots[idx] = targetShot
            var current = spec.copy(
                shots = mutableShots.toList(),
                overallStatus = "SHOOTING",
                progressLabel = "正在单独重拍第 $targetShotIndex 镜…"
            )
            updateCardSpecInDb(threadId, messageId, cardId, current.toJson(), "running", current.progressLabel)

            try {
                val uploadedRefUri = if (current.anchorImagePath.isNotBlank() && File(current.anchorImagePath).exists()) {
                    creativeEngine.uploadReferenceImageForStudio(File(current.anchorImagePath).readBytes(), "image/png")
                } else null
                val firstFrameUri = if (idx > 0 && targetShot.continuityMode == "prev_last_frame") {
                    LocalVideoStitcher.extractLastFramePng(mutableShots[idx - 1].clipLocalPath)
                        ?.let { creativeEngine.uploadReferenceImageForStudio(it, "image/png") }
                } else null

                val vidRes = generateShotWithReferenceFallback(
                    prompt = buildShotPrompt(current, targetShot),
                    aspectRatio = current.aspectRatio,
                    durationSec = targetShot.durationSec,
                    resolution = current.resolution,
                    firstFrameUri = firstFrameUri,
                    referenceImageUri = if (firstFrameUri == null) uploadedRefUri else null
                )
                val shotFile = File(studioDir, "${current.projectId}_shot_${targetShot.shotIndex}_retake_${System.currentTimeMillis()}.mp4")
                shotFile.writeBytes(vidRes.bytes)
                mutableShots[idx] = targetShot.copy(status = "READY", clipLocalPath = shotFile.absolutePath)
                current = current.copy(shots = mutableShots.toList())

                if (mutableShots.all { it.status == "READY" && File(it.clipLocalPath).exists() }) {
                    assembleFinalCutAndPersist(threadId, messageId, cardId, current)
                } else {
                    val partial = current.copy(overallStatus = "BLUEPRINT", progressLabel = "第 $targetShotIndex 镜重拍就绪")
                    updateCardSpecInDb(threadId, messageId, cardId, partial.toJson(), "idle", partial.progressLabel)
                }
            } catch (e: Throwable) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                mutableShots[idx] = targetShot.copy(status = "FAILED", errorHint = e.message?.take(140).orEmpty())
                val failed = current.copy(
                    shots = mutableShots.toList(),
                    overallStatus = "ERROR",
                    progressLabel = "第 $targetShotIndex 镜重拍失败：${e.message?.take(140)}"
                )
                updateCardSpecInDb(threadId, messageId, cardId, failed.toJson(), "error", failed.progressLabel)
            }
        }
    }

    private suspend fun assembleFinalCutAndPersist(
        threadId: String,
        messageId: String,
        cardId: String,
        spec: VideoProjectSpec
    ) {
        val activeTier = transportClient.activeTierFlow.value
        val totalRawClipBytes = spec.shots.sumOf { s ->
            val f = File(s.clipLocalPath)
            if (f.exists()) f.length() else 0L
        }
        // Keep base64-encoded RPC request safely under the 16MB OMS secure frame limit and avoid BT_RFCOMM bulk transfer
        val canUseMacRpcAssembler = activeTier != "DISCONNECTED" &&
            activeTier != "BT_RFCOMM" &&
            totalRawClipBytes in 1L..(9L * 1024L * 1024L)

        val assembling = spec.copy(
            overallStatus = "ASSEMBLING",
            progressLabel = if (canUseMacRpcAssembler) {
                "正在经 Mac FFmpeg 合成转场、电影字幕与混音…"
            } else {
                "正在手机本地无损拼接完整成片…"
            }
        )
        updateCardSpecInDb(threadId, messageId, cardId, assembling.toJson(), "running", assembling.progressLabel)

        val finalOutFile = File(studioDir, "${spec.projectId}_final_${System.currentTimeMillis()}.mp4")
        var usedAssembler = "android_media_muxer"

        // Primary Channel: Home Mac `CreativeVideoAssembler` (`ffmpeg`) over LAN or WAN v2 when within RPC budget
        if (canUseMacRpcAssembler) {
            val rpcSucceeded = runCatching {
                val shotsArr = JSONArray()
                for (s in spec.shots) {
                    val clipBytes = File(s.clipLocalPath).readBytes()
                    shotsArr.put(
                        JSONObject()
                            .put("clipBase64", Base64.encodeToString(clipBytes, Base64.NO_WRAP))
                            .put("subtitleLine", s.subtitleLine)
                    )
                }
                val params = JSONObject()
                    .put("aspectRatio", spec.aspectRatio)
                    .put("resolution", spec.resolution)
                    .put("transitionStyle", spec.transitionStyle)
                    .put("burnSubtitles", spec.burnSubtitles)
                    .put("shots", shotsArr)
                if (spec.bgmAudioPath.isNotBlank() && File(spec.bgmAudioPath).exists()) {
                    val bgmBytes = File(spec.bgmAudioPath).readBytes()
                    if (bgmBytes.size <= 3 * 1024 * 1024 && totalRawClipBytes + bgmBytes.size <= 10L * 1024L * 1024L) {
                        params.put("bgmBase64", Base64.encodeToString(bgmBytes, Base64.NO_WRAP))
                    }
                }
                val resp = transportClient.callHostRpc("creative.video.assemble", params, 150_000L)
                val outB64 = resp?.optString("outputBase64").orEmpty()
                if (resp?.optBoolean("ok") == true && outB64.isNotBlank()) {
                    finalOutFile.writeBytes(Base64.decode(outB64, Base64.DEFAULT))
                    usedAssembler = "mac_ffmpeg"
                    true
                } else false
            }.getOrDefault(false)

            if (!rpcSucceeded) {
                LocalVideoStitcher.stitchMp4Clips(spec.shots.map { it.clipLocalPath }, finalOutFile)
            }
        } else {
            // Local Fallback Channel: Android local lossless MediaMuxer concatenation
            LocalVideoStitcher.stitchMp4Clips(spec.shots.map { it.clipLocalPath }, finalOutFile)
        }

        val doneSpec = spec.copy(
            overallStatus = "COMPLETED",
            progressLabel = if (usedAssembler == "mac_ffmpeg") {
                "成片已合成（Mac FFmpeg 转场 + 字幕精修）"
            } else {
                "成片已合成（手机本地无缝拼接）"
            },
            finalVideoPath = finalOutFile.absolutePath,
            assemblerUsed = usedAssembler
        )
        updateCardSpecInDb(
            threadId = threadId,
            messageId = messageId,
            cardId = cardId,
            newExtraJson = doneSpec.toJson(),
            newStatus = "completed",
            newSubtitle = doneSpec.progressLabel
        )
        runCatching {
            NotificationExecutor.sendNotification(
                appContext,
                JSONObject()
                    .put("title", "🎬 完整视频《${spec.title}》已成片")
                    .put("body", "${spec.shots.size} 个分镜已自动剪辑合成，点击即可预览分享")
                    .put("level", "normal")
            )
        }
    }

    fun startSongStudioRecording(
        threadId: String,
        messageId: String,
        cardId: String,
        spec: SongProjectSpec
    ) {
        activeJobs[cardId]?.cancel()
        activeJobs[cardId] = scope.launch(Dispatchers.IO) {
            var current = spec.copy(
                overallStatus = "RECORDING",
                progressLabel = "正在并行录制双演绎版本 (Take A/B) 与专辑黑胶封面…"
            )
            updateCardSpecInDb(threadId, messageId, cardId, current.toJson(), "running", current.progressLabel)

            try {
                coroutineScope {
                    val coverDeferred = async {
                        runCatching {
                            val cp = current.coverPrompt.ifBlank {
                                "Square vinyl record album cover art for '${current.title}', ${current.moodSummary}, artistic illustration, high aesthetic"
                            }
                            val img = creativeEngine.generateCreativeMedia(ModelRoleCategory.IMAGE_GENERATION, cp)
                            val f = File(studioDir, "${current.projectId}_cover.png")
                            f.writeBytes(img.bytes)
                            f.absolutePath
                        }.getOrDefault("")
                    }
                    val takeADeferred = async {
                        val res = creativeEngine.generateCreativeMedia(
                            ModelRoleCategory.MUSIC_GENERATION,
                            current.buildProducerPrompt(variantB = false)
                        )
                        val ext = if (res.mimeType.contains("wav")) "wav" else "mp3"
                        val f = File(studioDir, "${current.projectId}_takeA.$ext")
                        f.writeBytes(res.bytes)
                        f.absolutePath
                    }
                    val takeBDeferred = async {
                        runCatching {
                            val res = creativeEngine.generateCreativeMedia(
                                ModelRoleCategory.MUSIC_GENERATION,
                                current.buildProducerPrompt(variantB = true)
                            )
                            val ext = if (res.mimeType.contains("wav")) "wav" else "mp3"
                            val f = File(studioDir, "${current.projectId}_takeB.$ext")
                            f.writeBytes(res.bytes)
                            f.absolutePath
                        }.getOrDefault("")
                    }

                    val coverPath = coverDeferred.await()
                    val pathA = takeADeferred.await()
                    val pathB = takeBDeferred.await()

                    val done = current.copy(
                        overallStatus = "COMPLETED",
                        progressLabel = if (pathB.isNotBlank()) "双演绎版本录制完成（Take A / B 可自由切换）" else "原创单曲录制完成",
                        coverImagePath = coverPath,
                        takeAPath = pathA,
                        takeBPath = pathB,
                        selectedTake = "A"
                    )
                    updateCardSpecInDb(threadId, messageId, cardId, done.toJson(), "completed", done.progressLabel)
                }

                runCatching {
                    NotificationExecutor.sendNotification(
                        appContext,
                        JSONObject()
                            .put("title", "🎵 原创单曲《${spec.title}》录制完成")
                            .put("body", "${spec.bpm} BPM · ${spec.vocalProfile}，点击试听或一键生成 MV")
                            .put("level", "normal")
                    )
                }
            } catch (e: Throwable) {
                val errSpec = current.copy(
                    overallStatus = "ERROR",
                    progressLabel = "录制未完成：${e.message?.take(80)}"
                )
                updateCardSpecInDb(threadId, messageId, cardId, errSpec.toJson(), "error", errSpec.progressLabel)
            }
        }
    }

    private suspend fun generateShotWithReferenceFallback(
        prompt: String,
        aspectRatio: String,
        durationSec: Int,
        resolution: String,
        firstFrameUri: String? = null,
        referenceImageUri: String? = null
    ) = try {
        creativeEngine.generateVideoShot(
            prompt = prompt,
            aspectRatio = aspectRatio,
            durationSec = durationSec,
            resolution = resolution,
            firstFrameUri = firstFrameUri,
            referenceImageUri = referenceImageUri
        )
    } catch (err: Throwable) {
        if (err is kotlinx.coroutines.CancellationException) throw err
        // If an uploaded reference/first-frame image triggers regional/safety/URI rejection
        // (e.g., Gemini Omni minor/person upload limits), retry cleanly with pure text prompt
        // which already embeds the full characterBible & visualStylePrompt.
        if (!firstFrameUri.isNullOrBlank() || !referenceImageUri.isNullOrBlank()) {
            creativeEngine.generateVideoShot(
                prompt = prompt,
                aspectRatio = aspectRatio,
                durationSec = durationSec,
                resolution = resolution,
                firstFrameUri = null,
                referenceImageUri = null
            )
        } else {
            throw err
        }
    }

    private fun buildShotPrompt(project: VideoProjectSpec, shot: VideoShotSpec): String = buildString {
        append(shot.actionPrompt.trim())
        if (project.characterBible.isNotBlank()) {
            append(". Subject consistency: ${project.characterBible.trim()}")
        }
        if (project.visualStylePrompt.isNotBlank()) {
            append(". Cinematography & lighting: ${project.visualStylePrompt.trim()}")
        }
        if (shot.cameraMovement.isNotBlank()) {
            append(". Camera movement: ${shot.cameraMovement.trim()}")
        }
    }
}
