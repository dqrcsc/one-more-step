package com.oms.client.ui.cockpit

import android.content.Intent
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.core.content.FileProvider
import com.oms.client.capability.VoiceRecorderHelper
import com.oms.client.cockpit.AssistantRichCardModel
import com.oms.client.cockpit.CockpitRuntimeCoordinator
import com.oms.client.creative.GoogleFlowHandoff
import com.oms.client.ui.theme.OmsFeedbackController
import com.oms.client.ui.theme.OmsIcons
import com.oms.client.ui.theme.OmsPrimaryButton
import com.oms.client.ui.theme.OmsSecondaryButton
import com.oms.client.ui.theme.OmsSurfaceCard
import com.oms.client.ui.theme.OmsTheme
import com.oms.client.ui.theme.OmsToastKind
import com.oms.core.ai.SongLyricSection
import com.oms.core.ai.SongProjectSpec
import com.oms.core.ai.VideoProjectSpec
import com.oms.core.ai.VideoShotSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

@Composable
fun VideoStoryboardStudioCard(
    threadId: String,
    messageId: String,
    card: AssistantRichCardModel,
    coordinator: CockpitRuntimeCoordinator
) {
    val context = LocalContext.current
    val palette = OmsTheme.colors
    val parsedSpec = remember(card.extra) { VideoProjectSpec.fromJson(card.extra) } ?: return

    var workingSpec by remember(card.extra) { mutableStateOf(parsedSpec) }
    var editingShot by remember { mutableStateOf<VideoShotSpec?>(null) }
    var expandShots by remember(card.cardId) { mutableStateOf(parsedSpec.overallStatus == "BLUEPRINT") }

    val isBusy = workingSpec.overallStatus == "SHOOTING" || workingSpec.overallStatus == "ASSEMBLING"
    val isDone = workingSpec.overallStatus == "COMPLETED" && workingSpec.finalVideoPath.isNotBlank() && File(workingSpec.finalVideoPath).exists()

    fun openVideoFile(path: String) {
        val f = File(path)
        if (!f.exists()) return
        runCatching {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.ota", f)
            context.startActivity(
                Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "video/mp4")
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            )
        }.onFailure {
            OmsFeedbackController.show("已保存至: ${f.absolutePath}", OmsToastKind.INFO)
        }
    }

    fun shareVideoFile(path: String) {
        val f = File(path)
        if (!f.exists()) return
        runCatching {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.ota", f)
            val share = Intent(Intent.ACTION_SEND).apply {
                type = "video/mp4"
                putExtra(Intent.EXTRA_STREAM, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(Intent.createChooser(share, "分享成片").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    fun launchFlowOnPhone(prompt: String, label: String) {
        val opened = GoogleFlowHandoff.openOnPhone(context, prompt, label)
        if (opened) {
            OmsFeedbackController.show("已复制提示词，正在打开 Google Flow（粘贴即可用订阅额度生成）", OmsToastKind.SUCCESS)
        } else {
            OmsFeedbackController.show("提示词已复制，请手动打开 labs.google/fx/tools/flow", OmsToastKind.INFO)
        }
    }

    fun launchFlowOnMac(prompt: String, title: String) {
        if (!coordinator.isMacOnlineForFlow()) {
            launchFlowOnPhone(prompt, title)
            return
        }
        OmsFeedbackController.show("正在推送分镜到 Mac Google Flow 独立窗口…", OmsToastKind.INFO)
        coordinator.sendToMacGoogleFlow(
            prompt = prompt,
            title = title,
            aspectRatio = workingSpec.aspectRatio,
            mode = "video"
        ) { ok, msg ->
            OmsFeedbackController.show(msg, if (ok) OmsToastKind.SUCCESS else OmsToastKind.WARNING)
        }
    }

    OmsSurfaceCard(
        cornerRadius = 18.dp,
        contentPadding = PaddingValues(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 8.dp)
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(32.dp)
                            .clip(CircleShape)
                            .background(palette.accentSoft)
                    ) {
                        Icon(OmsIcons.Video, contentDescription = null, tint = palette.accent, modifier = Modifier.size(17.dp))
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = workingSpec.title,
                            color = palette.textPrimary,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = "AI 导演分镜企划 · ${workingSpec.shots.size} 镜 · 共 ${workingSpec.totalPlannedDurationSec}s",
                            color = palette.textTertiary,
                            fontSize = 11.5.sp
                        )
                    }
                }
                OmsSecondaryButton(
                    label = if (expandShots) "收起分镜" else "查看分镜 (${workingSpec.shots.size})",
                    height = 28.dp,
                    onClick = { expandShots = !expandShots }
                )
            }

            // Spec Toggles (Aspect Ratio / Transition / Subtitles)
            if (!isBusy) {
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    StudioChipPill(
                        label = if (workingSpec.aspectRatio == "9:16") "📱 9:16 竖屏" else "🖥️ 16:9 横屏",
                        active = true
                    ) {
                        workingSpec = workingSpec.copy(aspectRatio = if (workingSpec.aspectRatio == "9:16") "16:9" else "9:16")
                    }
                    StudioChipPill(
                        label = if (workingSpec.transitionStyle == "crossfade") "✨ 柔和叠化转场" else "✂️ 干脆硬切",
                        active = workingSpec.transitionStyle == "crossfade"
                    ) {
                        workingSpec = workingSpec.copy(transitionStyle = if (workingSpec.transitionStyle == "crossfade") "cut" else "crossfade")
                    }
                    StudioChipPill(
                        label = if (workingSpec.burnSubtitles) "💬 电影字幕: 开" else "💬 字幕: 关",
                        active = workingSpec.burnSubtitles
                    ) {
                        workingSpec = workingSpec.copy(burnSubtitles = !workingSpec.burnSubtitles)
                    }
                }
            }

            // Final Assembled Video Hero Preview
            if (isDone) {
                val thumb by produceState<ImageBitmap?>(initialValue = null, key1 = workingSpec.finalVideoPath) {
                    value = withContext(Dispatchers.IO) {
                        runCatching {
                            val mmr = MediaMetadataRetriever()
                            try {
                                mmr.setDataSource(workingSpec.finalVideoPath)
                                mmr.getFrameAtTime(200_000L)?.asImageBitmap() ?: mmr.getFrameAtTime(0L)?.asImageBitmap()
                            } finally {
                                runCatching { mmr.release() }
                            }
                        }.getOrNull()
                    }
                }
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(210.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(Color(0xFF0B0E14))
                        .clickable { openVideoFile(workingSpec.finalVideoPath) }
                ) {
                    if (thumb != null) {
                        Image(
                            bitmap = thumb!!,
                            contentDescription = "完整成片预览",
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.matchParentSize()
                        )
                    }
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(50.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.6f))
                    ) {
                        Icon(OmsIcons.Play, contentDescription = "播放成片", tint = Color.White, modifier = Modifier.size(24.dp))
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OmsPrimaryButton(
                        label = "播放完整成片",
                        icon = OmsIcons.Play,
                        height = 36.dp,
                        modifier = Modifier.weight(1f),
                        onClick = { openVideoFile(workingSpec.finalVideoPath) }
                    )
                    OmsSecondaryButton(
                        label = "分享",
                        icon = OmsIcons.Send,
                        height = 36.dp,
                        onClick = { shareVideoFile(workingSpec.finalVideoPath) }
                    )
                }
            }

            // Progress Banner
            if (workingSpec.progressLabel.isNotBlank()) {
                val isError = workingSpec.overallStatus == "ERROR"
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(if (isError) Color(0x22EF4444) else palette.subtleSurface)
                        .padding(horizontal = 10.dp, vertical = 7.dp)
                ) {
                    if (isBusy) {
                        CircularProgressIndicator(color = palette.accent, strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
                    } else if (isError) {
                        Text("⚠️", fontSize = 12.sp)
                    } else {
                        Icon(OmsIcons.Check, contentDescription = null, tint = palette.accent, modifier = Modifier.size(14.dp))
                    }
                    Text(
                        text = workingSpec.progressLabel,
                        color = if (isError) Color(0xFFDC2626) else palette.textSecondary,
                        fontSize = 12.sp,
                        maxLines = 3
                    )
                }
            }

            // Collapsible Storyboard Shots List (Per-Shot Edit & Lossless Retake!)
            if (expandShots) {
                Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    workingSpec.shots.forEach { shot ->
                        val shotReady = shot.status == "READY" && shot.clipLocalPath.isNotBlank() && File(shot.clipLocalPath).exists()
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(palette.subtleSurface)
                                .border(0.6.dp, palette.hairline, RoundedCornerShape(12.dp))
                                .clickable(enabled = !isBusy) { editingShot = shot }
                                .padding(10.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = "第 ${shot.shotIndex} 镜 · ${shot.durationSec}s · ${shot.cameraMovement}",
                                    color = palette.textPrimary,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.weight(1f)
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                    if (shotReady) {
                                        Text(
                                            text = "▶ 预览",
                                            color = palette.accent,
                                            fontSize = 11.5.sp,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier.clickable { openVideoFile(shot.clipLocalPath) }
                                        )
                                    }
                                    if (!isBusy) {
                                        Text(
                                            text = "🎬 Flow",
                                            color = palette.accent,
                                            fontSize = 11.5.sp,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier.clickable {
                                                val shotPrompt = GoogleFlowHandoff.buildFlowShotPrompt(workingSpec, shot)
                                                val shotTitle = "${workingSpec.title} · 第${shot.shotIndex}镜"
                                                if (coordinator.isMacOnlineForFlow()) {
                                                    launchFlowOnMac(shotPrompt, shotTitle)
                                                } else {
                                                    launchFlowOnPhone(shotPrompt, shotTitle)
                                                }
                                            }
                                        )
                                    }
                                    if (!isBusy && (shotReady || shot.status == "FAILED" || isDone)) {
                                        Text(
                                            text = "🔄 重拍",
                                            color = palette.textSecondary,
                                            fontSize = 11.5.sp,
                                            modifier = Modifier.clickable {
                                                coordinator.studioRunner.retakeSingleVideoShot(
                                                    threadId = threadId,
                                                    messageId = messageId,
                                                    cardId = card.cardId,
                                                    spec = workingSpec,
                                                    targetShotIndex = shot.shotIndex
                                                )
                                            }
                                        )
                                    } else if (shot.status == "GENERATING") {
                                        Text("摄制中…", color = palette.accent, fontSize = 11.sp)
                                    }
                                }
                            }
                            if (shot.subtitleLine.isNotBlank()) {
                                Text(
                                    text = "台词/字幕：「${shot.subtitleLine}」",
                                    color = palette.accent,
                                    fontSize = 11.5.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                            Text(
                                text = shot.actionPrompt,
                                color = palette.textTertiary,
                                fontSize = 11.sp,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis
                            )
                            if (shot.status == "FAILED" && shot.errorHint.isNotBlank()) {
                                Text(
                                    text = "失败原因：${shot.errorHint}",
                                    color = Color(0xFFDC2626),
                                    fontSize = 10.5.sp,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }
                }
            }

            // Primary Action CTA
            if (!isBusy) {
                OmsPrimaryButton(
                    label = if (isDone) "重新全片合成" else "⚡ 一键全自动成片 (${workingSpec.totalPlannedDurationSec}s)",
                    icon = OmsIcons.Video,
                    height = 38.dp,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        coordinator.studioRunner.startFullVideoProduction(
                            threadId = threadId,
                            messageId = messageId,
                            cardId = card.cardId,
                            spec = workingSpec
                        )
                    }
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    val macOnline = coordinator.isMacOnlineForFlow()
                    OmsSecondaryButton(
                        label = "🎬 手机 Flow（用订阅额度）",
                        height = 34.dp,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            val prompt = GoogleFlowHandoff.buildFlowProjectPrompt(workingSpec)
                            launchFlowOnPhone(prompt, workingSpec.title)
                        }
                    )
                    if (macOnline) {
                        OmsSecondaryButton(
                            label = "🖥️ 送 Mac Flow 窗",
                            height = 34.dp,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                val prompt = GoogleFlowHandoff.buildFlowProjectPrompt(workingSpec)
                                launchFlowOnMac(prompt, workingSpec.title)
                            }
                        )
                    }
                }
            }
        }
    }

    // Per-shot fine-tuning modal
    editingShot?.let { target ->
        var editPrompt by remember(target) { mutableStateOf(target.actionPrompt) }
        var editSub by remember(target) { mutableStateOf(target.subtitleLine) }
        var editDur by remember(target) { mutableStateOf(target.durationSec.toString()) }

        Dialog(onDismissRequest = { editingShot = null }) {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(
                        text = "微调第 ${target.shotIndex} 镜 (${target.cameraMovement})",
                        color = palette.textPrimary,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    OutlinedTextField(
                        value = editSub,
                        onValueChange = { editSub = it },
                        label = { Text("本镜字幕/旁白") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = editDur,
                        onValueChange = { editDur = it.filter(Char::isDigit).take(2) },
                        label = { Text("时长秒数 (3~15)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = editPrompt,
                        onValueChange = { editPrompt = it },
                        label = { Text("画面与动作描述") },
                        maxLines = 4,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OmsSecondaryButton(
                            label = "仅保存脚本",
                            height = 36.dp,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                val newDur = (editDur.toIntOrNull() ?: target.durationSec).coerceIn(3, 15)
                                workingSpec = workingSpec.copy(
                                    shots = workingSpec.shots.map {
                                        if (it.shotIndex == target.shotIndex) {
                                            it.copy(actionPrompt = editPrompt, subtitleLine = editSub, durationSec = newDur)
                                        } else it
                                    }
                                )
                                editingShot = null
                            }
                        )
                        OmsPrimaryButton(
                            label = "保存并重拍此镜",
                            height = 36.dp,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                val newDur = (editDur.toIntOrNull() ?: target.durationSec).coerceIn(3, 15)
                                editingShot = null
                                coordinator.studioRunner.retakeSingleVideoShot(
                                    threadId = threadId,
                                    messageId = messageId,
                                    cardId = card.cardId,
                                    spec = workingSpec,
                                    targetShotIndex = target.shotIndex,
                                    updatedShotPrompt = editPrompt,
                                    updatedSubtitle = editSub,
                                    updatedDurationSec = newDur
                                )
                            }
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun SongProducerStudioCard(
    threadId: String,
    messageId: String,
    card: AssistantRichCardModel,
    coordinator: CockpitRuntimeCoordinator
) {
    val context = LocalContext.current
    val palette = OmsTheme.colors
    val parsedSpec = remember(card.extra) { SongProjectSpec.fromJson(card.extra) } ?: return

    var workingSpec by remember(card.extra) { mutableStateOf(parsedSpec) }
    var activeTake by remember(card.extra) { mutableStateOf(parsedSpec.selectedTake.ifBlank { "A" }) }
    var isPlaying by remember { mutableStateOf(false) }
    var showEditLyricsDialog by remember { mutableStateOf(false) }

    val isRecording = workingSpec.overallStatus == "RECORDING"
    val activeAudioPath = if (activeTake == "B" && workingSpec.takeBPath.isNotBlank() && File(workingSpec.takeBPath).exists()) {
        workingSpec.takeBPath
    } else {
        workingSpec.takeAPath
    }
    val isCompleted = workingSpec.overallStatus == "COMPLETED" && activeAudioPath.isNotBlank() && File(activeAudioPath).exists()

    val infiniteSpin = rememberInfiniteTransition(label = "vinylSpin")
    val vinylDeg by infiniteSpin.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(tween(9000, easing = LinearEasing), RepeatMode.Restart),
        label = "vinylDeg"
    )

    OmsSurfaceCard(
        cornerRadius = 18.dp,
        contentPadding = PaddingValues(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 8.dp)
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            // Header + Vinyl Cover Art
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                val coverBmp = remember(workingSpec.coverImagePath) {
                    if (workingSpec.coverImagePath.isNotBlank() && File(workingSpec.coverImagePath).exists()) {
                        runCatching { BitmapFactory.decodeFile(workingSpec.coverImagePath)?.asImageBitmap() }.getOrNull()
                    } else null
                }
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(62.dp)
                        .rotate(if (isPlaying) vinylDeg else 0f)
                        .clip(CircleShape)
                        .background(Color(0xFF161922))
                        .border(2.dp, palette.accent.copy(alpha = 0.6f), CircleShape)
                ) {
                    if (coverBmp != null) {
                        Image(
                            bitmap = coverBmp,
                            contentDescription = "专辑封面",
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.matchParentSize()
                        )
                    } else {
                        Icon(OmsIcons.Music, contentDescription = null, tint = palette.accent, modifier = Modifier.size(24.dp))
                    }
                    Box(
                        modifier = Modifier
                            .size(12.dp)
                            .clip(CircleShape)
                            .background(palette.cardSurface)
                    )
                }

                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "《${workingSpec.title}》",
                        color = palette.textPrimary,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = "${workingSpec.bpm} BPM · ${workingSpec.vocalProfile}",
                        color = palette.accent,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium
                    )
                    Text(
                        text = workingSpec.genreStyle,
                        color = palette.textTertiary,
                        fontSize = 11.5.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }

                if (!isRecording) {
                    OmsSecondaryButton(
                        label = "改词/风格",
                        height = 28.dp,
                        onClick = { showEditLyricsDialog = true }
                    )
                }
            }

            // Quick Genre Chips when in Blueprint mode
            if (!isRecording && !isCompleted) {
                val presets = listOf(
                    "City Pop" to "City Pop, Rhodes Piano, Funky Bass, Warm Synth",
                    "独立民谣" to "Indie Folk, Acoustic Guitar, Soft Strings, Intimate",
                    "国风流行" to "Mandopop Guofeng, Guzheng, Bamboo Flute, Modern R&B Beat",
                    "纯音乐BGM" to "Cinematic Lo-Fi Chillhop Instrumental, Warm Vinyl Crackle"
                )
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    presets.forEach { (label, fullGenre) ->
                        StudioChipPill(
                            label = label,
                            active = workingSpec.genreStyle.contains(label, ignoreCase = true)
                        ) {
                            workingSpec = workingSpec.copy(
                                genreStyle = fullGenre,
                                vocalProfile = if (label == "纯音乐BGM") "纯音乐 Instrumental" else workingSpec.vocalProfile
                            )
                        }
                    }
                }
            }

            // Take A / Take B Switcher + Playback Bar when Completed
            if (isCompleted) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    if (workingSpec.takeBPath.isNotBlank() && File(workingSpec.takeBPath).exists()) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            StudioChipPill(label = "Take A 主推版", active = activeTake == "A") {
                                if (isPlaying) {
                                    VoiceRecorderHelper.stopPlayback()
                                    isPlaying = false
                                }
                                activeTake = "A"
                            }
                            StudioChipPill(label = "Take B 律动版", active = activeTake == "B") {
                                if (isPlaying) {
                                    VoiceRecorderHelper.stopPlayback()
                                    isPlaying = false
                                }
                                activeTake = "B"
                            }
                        }
                    } else {
                        Spacer(modifier = Modifier.width(4.dp))
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OmsPrimaryButton(
                            label = if (isPlaying) "停止" else "试听",
                            icon = if (isPlaying) OmsIcons.StopSquare else OmsIcons.Play,
                            height = 34.dp,
                            onClick = {
                                if (isPlaying) {
                                    VoiceRecorderHelper.stopPlayback()
                                    isPlaying = false
                                } else {
                                    isPlaying = VoiceRecorderHelper.playAudio(
                                        context,
                                        "${messageId}_$activeTake",
                                        Uri.fromFile(File(activeAudioPath)).toString()
                                    ) {
                                        isPlaying = false
                                    }
                                }
                            }
                        )
                        OmsSecondaryButton(
                            label = "分享",
                            icon = OmsIcons.Send,
                            height = 34.dp,
                            onClick = {
                                val f = File(activeAudioPath)
                                if (f.exists()) {
                                    runCatching {
                                        val uri = FileProvider.getUriForFile(context, "${context.packageName}.ota", f)
                                        val share = Intent(Intent.ACTION_SEND).apply {
                                            type = "audio/*"
                                            putExtra(Intent.EXTRA_STREAM, uri)
                                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                        }
                                        context.startActivity(Intent.createChooser(share, "分享歌曲").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                                    }
                                }
                            }
                        )
                    }
                }
            }

            // Structured Scrolling Lyrics Sheet
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 165.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(palette.subtleSurface)
                    .verticalScroll(rememberScrollState())
                    .padding(11.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                workingSpec.sections.forEach { sec ->
                    Text(
                        text = sec.sectionTag,
                        color = palette.accent,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = sec.lyrics,
                        color = palette.textPrimary,
                        fontSize = 12.5.sp,
                        lineHeight = 19.sp
                    )
                }
            }

            // Progress Status
            if (workingSpec.progressLabel.isNotBlank()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    if (isRecording) {
                        CircularProgressIndicator(color = palette.accent, strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
                    }
                    Text(
                        text = workingSpec.progressLabel,
                        color = palette.textSecondary,
                        fontSize = 11.5.sp
                    )
                }
            }

            // CTA Row: Record OR 1-Tap Shoot MV!
            if (!isRecording) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OmsPrimaryButton(
                        label = if (isCompleted) "重新进棚录制" else "⚡ 一键进棚录制 (双版选优)",
                        icon = OmsIcons.Music,
                        height = 38.dp,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            coordinator.studioRunner.startSongStudioRecording(
                                threadId = threadId,
                                messageId = messageId,
                                cardId = card.cardId,
                                spec = workingSpec
                            )
                        }
                    )
                    if (isCompleted) {
                        OmsSecondaryButton(
                            label = "🎬 一键拍 MV",
                            height = 38.dp,
                            onClick = {
                                coordinator.launchMvStoryboardFromSong(threadId, workingSpec, activeAudioPath)
                            }
                        )
                    }
                }
            }
        }
    }

    if (showEditLyricsDialog) {
        var editTitle by remember(workingSpec) { mutableStateOf(workingSpec.title) }
        var editGenre by remember(workingSpec) { mutableStateOf(workingSpec.genreStyle) }
        var editLyricsRaw by remember(workingSpec) { mutableStateOf(workingSpec.formattedLyricsSheet()) }

        Dialog(onDismissRequest = { showEditLyricsDialog = false }) {
            OmsSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text("编辑词曲企划", color = palette.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    OutlinedTextField(
                        value = editTitle,
                        onValueChange = { editTitle = it },
                        label = { Text("歌曲标题") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = editGenre,
                        onValueChange = { editGenre = it },
                        label = { Text("流派与配器风格") },
                        maxLines = 2,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = editLyricsRaw,
                        onValueChange = { editLyricsRaw = it },
                        label = { Text("分段歌词 ([Verse] / [Chorus])") },
                        maxLines = 7,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OmsSecondaryButton(
                            label = "保存修改",
                            height = 36.dp,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                workingSpec = workingSpec.copy(
                                    title = editTitle.ifBlank { workingSpec.title },
                                    genreStyle = editGenre.ifBlank { workingSpec.genreStyle },
                                    sections = parseRawLyricsIntoSections(editLyricsRaw)
                                )
                                showEditLyricsDialog = false
                            }
                        )
                        OmsPrimaryButton(
                            label = "保存并开录",
                            height = 36.dp,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                val updated = workingSpec.copy(
                                    title = editTitle.ifBlank { workingSpec.title },
                                    genreStyle = editGenre.ifBlank { workingSpec.genreStyle },
                                    sections = parseRawLyricsIntoSections(editLyricsRaw)
                                )
                                workingSpec = updated
                                showEditLyricsDialog = false
                                coordinator.studioRunner.startSongStudioRecording(
                                    threadId = threadId,
                                    messageId = messageId,
                                    cardId = card.cardId,
                                    spec = updated
                                )
                            }
                        )
                    }
                }
            }
        }
    }
}

private fun parseRawLyricsIntoSections(raw: String): List<SongLyricSection> {
    val result = ArrayList<SongLyricSection>()
    var curTag = "[Verse 1]"
    val curLines = StringBuilder()
    for (line in raw.lines()) {
        val trimmed = line.trim()
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            if (curLines.isNotEmpty()) {
                result.add(SongLyricSection(curTag, curLines.toString().trim()))
                curLines.clear()
            }
            curTag = trimmed
        } else if (trimmed.isNotEmpty()) {
            if (curLines.isNotEmpty()) curLines.append('\n')
            curLines.append(trimmed)
        }
    }
    if (curLines.isNotEmpty()) {
        result.add(SongLyricSection(curTag, curLines.toString().trim()))
    }
    return if (result.isNotEmpty()) result else listOf(SongLyricSection("[Verse]", raw.trim()))
}

@Composable
private fun StudioChipPill(
    label: String,
    active: Boolean,
    onClick: () -> Unit
) {
    val palette = OmsTheme.colors
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(if (active) palette.accentSoft else palette.subtleSurface)
            .border(0.7.dp, if (active) palette.accent else palette.hairline, RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 5.dp)
    ) {
        Text(
            text = label,
            color = if (active) palette.accent else palette.textSecondary,
            fontSize = 11.5.sp,
            fontWeight = FontWeight.Medium
        )
    }
}
