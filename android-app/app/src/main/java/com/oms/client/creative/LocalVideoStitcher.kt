package com.oms.client.creative

import android.graphics.Bitmap
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer

/**
 * Pure Android SDK (`MediaExtractor` + `MediaMuxer` + `MediaMetadataRetriever`) zero-dependency
 * local multi-shot MP4 stitcher and tail-frame extractor for offline fallback when Home Mac is unreachable.
 */
object LocalVideoStitcher {

    fun extractLastFramePng(videoPath: String): ByteArray? = runCatching {
        val f = File(videoPath)
        if (!f.exists() || f.length() == 0L) return null
        val mmr = MediaMetadataRetriever()
        try {
            mmr.setDataSource(f.absolutePath)
            val durMs = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 3000L
            val targetUs = ((durMs - 100L).coerceAtLeast(0L)) * 1000L
            val bmp = mmr.getFrameAtTime(targetUs, MediaMetadataRetriever.OPTION_CLOSEST)
                ?: mmr.getFrameAtTime(0L)
                ?: return null
            val bos = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.PNG, 92, bos)
            bos.toByteArray()
        } finally {
            runCatching { mmr.release() }
        }
    }.getOrNull()

    fun stitchMp4Clips(clipPaths: List<String>, outputFile: File): File {
        val validFiles = clipPaths.map { File(it) }.filter { it.exists() && it.length() > 0L }
        require(validFiles.isNotEmpty()) { "没有可用于拼接的分镜视频片段" }
        outputFile.parentFile?.mkdirs()
        if (validFiles.size == 1) {
            validFiles.first().copyTo(outputFile, overwrite = true)
            return outputFile
        }

        return try {
            muxConcatenateLossless(validFiles, outputFile)
            outputFile
        } catch (_: Throwable) {
            // Safe fallback if heterogeneous resolutions/profiles reject zero-reencode remuxing
            validFiles.first().copyTo(outputFile, overwrite = true)
            outputFile
        }
    }

    private fun muxConcatenateLossless(files: List<File>, outputFile: File) {
        if (outputFile.exists()) outputFile.delete()
        val muxer = MediaMuxer(outputFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        var muxerStarted = false
        var outVideoTrack = -1
        var outAudioTrack = -1
        val sampleBuf = ByteBuffer.allocateDirect(2 * 1024 * 1024)
        val bufferInfo = MediaCodec.BufferInfo()

        try {
            // Discover canonical video & audio track formats from the first clip
            val firstExtractor = MediaExtractor()
            try {
                firstExtractor.setDataSource(files[0].absolutePath)
                for (i in 0 until firstExtractor.trackCount) {
                    val fmt = firstExtractor.getTrackFormat(i)
                    val mime = fmt.getString(MediaFormat.KEY_MIME).orEmpty()
                    if (mime.startsWith("video/") && outVideoTrack < 0) {
                        outVideoTrack = muxer.addTrack(fmt)
                    } else if (mime.startsWith("audio/") && outAudioTrack < 0) {
                        outAudioTrack = muxer.addTrack(fmt)
                    }
                }
            } finally {
                runCatching { firstExtractor.release() }
            }

            check(outVideoTrack >= 0) { "首段视频缺少有效视频轨" }
            muxer.start()
            muxerStarted = true

            var videoPtsOffsetUs = 0L
            var audioPtsOffsetUs = 0L

            for (clip in files) {
                val extractor = MediaExtractor()
                try {
                    extractor.setDataSource(clip.absolutePath)
                    var inVideoIdx = -1
                    var inAudioIdx = -1
                    for (i in 0 until extractor.trackCount) {
                        val mime = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME).orEmpty()
                        if (mime.startsWith("video/") && inVideoIdx < 0) inVideoIdx = i
                        else if (mime.startsWith("audio/") && inAudioIdx < 0) inAudioIdx = i
                    }

                    var maxVideoPtsInClip = 0L
                    if (inVideoIdx >= 0) {
                        extractor.selectTrack(inVideoIdx)
                        while (true) {
                            sampleBuf.clear()
                            val sampleSize = extractor.readSampleData(sampleBuf, 0)
                            if (sampleSize < 0) break
                            val sampleTime = extractor.sampleTime.coerceAtLeast(0L)
                            maxVideoPtsInClip = maxOf(maxVideoPtsInClip, sampleTime)
                            bufferInfo.offset = 0
                            bufferInfo.size = sampleSize
                            bufferInfo.presentationTimeUs = videoPtsOffsetUs + sampleTime
                            bufferInfo.flags = extractor.sampleFlags
                            muxer.writeSampleData(outVideoTrack, sampleBuf, bufferInfo)
                            extractor.advance()
                        }
                        extractor.unselectTrack(inVideoIdx)
                    }

                    var maxAudioPtsInClip = 0L
                    if (inAudioIdx >= 0 && outAudioTrack >= 0) {
                        extractor.selectTrack(inAudioIdx)
                        while (true) {
                            sampleBuf.clear()
                            val sampleSize = extractor.readSampleData(sampleBuf, 0)
                            if (sampleSize < 0) break
                            val sampleTime = extractor.sampleTime.coerceAtLeast(0L)
                            maxAudioPtsInClip = maxOf(maxAudioPtsInClip, sampleTime)
                            bufferInfo.offset = 0
                            bufferInfo.size = sampleSize
                            bufferInfo.presentationTimeUs = audioPtsOffsetUs + sampleTime
                            bufferInfo.flags = extractor.sampleFlags
                            muxer.writeSampleData(outAudioTrack, sampleBuf, bufferInfo)
                            extractor.advance()
                        }
                        extractor.unselectTrack(inAudioIdx)
                    }

                    val stepUs = maxOf(maxVideoPtsInClip, maxAudioPtsInClip) + 41_667L // +1 frame @ 24fps
                    videoPtsOffsetUs += stepUs
                    audioPtsOffsetUs += stepUs
                } finally {
                    runCatching { extractor.release() }
                }
            }
        } finally {
            if (muxerStarted) {
                runCatching { muxer.stop() }
            }
            runCatching { muxer.release() }
        }
    }
}
