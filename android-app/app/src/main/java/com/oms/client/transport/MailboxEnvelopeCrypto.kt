package com.oms.client.transport

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

object MailboxEnvelopeCrypto {
    private const val DEFAULT_MAX_AGE_MS = 72L * 3600L * 1000L
    private const val FUTURE_SKEW_MS = 5L * 60L * 1000L
    private val VALID_CATEGORIES = setOf(
        "agent_event",
        "agent_cmd",
        "approval_req",
        "approval_resp",
        "creative_job",
        "chief_snapshot"
    )
    private val VALID_PRIORITIES = setOf("normal", "urgent")
    private val HEX_64_REGEX = Regex("^[0-9a-fA-F]{64}$")
    private val HEX_24_REGEX = Regex("^[0-9a-fA-F]{24}$")
    private val rng = SecureRandom()

    data class Envelope(
        val v: Int = 2,
        val clientMsgId: String,
        val senderRole: String,
        val category: String,
        val priority: String = "normal",
        val createdAtMs: Long,
        val nonceHex: String,
        val ciphertextB64: String
    )

    private fun encodeFields(vararg values: String): ByteArray {
        val out = ByteArrayOutputStream()
        for (v in values) {
            val b = v.toByteArray(StandardCharsets.UTF_8)
            out.write(ByteBuffer.allocate(4).putInt(b.size).array())
            out.write(b)
        }
        return out.toByteArray()
    }

    private fun hexToBytes(hex: String): ByteArray {
        require(hex.length % 2 == 0) { "Odd hex length" }
        return ByteArray(hex.length / 2) { i ->
            hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
    }

    private fun bytesToHex(bytes: ByteArray): String =
        bytes.joinToString("") { "%02x".format(it) }

    private fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, len: Int): ByteArray {
        val macExtract = Mac.getInstance("HmacSHA256")
        macExtract.init(SecretKeySpec(if (salt.isEmpty()) ByteArray(32) else salt, "HmacSHA256"))
        val prk = macExtract.doFinal(ikm)

        val macExpand = Mac.getInstance("HmacSHA256")
        macExpand.init(SecretKeySpec(prk, "HmacSHA256"))
        val okm = ByteArray(len)
        var t = ByteArray(0)
        var offset = 0
        var counter = 1
        while (offset < len) {
            macExpand.reset()
            macExpand.update(t)
            macExpand.update(info)
            macExpand.update(counter.toByte())
            t = macExpand.doFinal()
            val copyLen = minOf(t.size, len - offset)
            System.arraycopy(t, 0, okm, offset, copyLen)
            offset += copyLen
            counter++
        }
        prk.fill(0)
        return okm
    }

    fun deriveKey(pairSecretHex: String, wanRoomId: String, senderRole: String): ByteArray {
        require(HEX_64_REGEX.matches(pairSecretHex)) { "Invalid pairSecretHex" }
        require(wanRoomId.length >= 16) { "Invalid wanRoomId" }
        require(senderRole == "host" || senderRole == "phone") { "Invalid senderRole" }
        val direction = if (senderRole == "host") "mac-to-phone" else "phone-to-mac"
        val psk = hexToBytes(pairSecretHex.lowercase())
        return try {
            hkdfSha256(
                ikm = psk,
                salt = wanRoomId.toByteArray(StandardCharsets.UTF_8),
                info = encodeFields("oms-v4-mailbox", direction),
                len = 32
            )
        } finally {
            psk.fill(0)
        }
    }

    fun deriveKeyHex(pairSecretHex: String, wanRoomId: String, senderRole: String): String {
        val key = deriveKey(pairSecretHex, wanRoomId, senderRole)
        return try {
            bytesToHex(key)
        } finally {
            key.fill(0)
        }
    }

    private fun buildAad(
        wanRoomId: String,
        senderRole: String,
        clientMsgId: String,
        category: String,
        priority: String,
        createdAtMs: Long
    ): ByteArray = encodeFields(
        "oms-mailbox-v2",
        wanRoomId,
        senderRole,
        clientMsgId,
        category,
        priority,
        createdAtMs.toString()
    )

    fun sealEnvelope(
        pairSecretHex: String,
        wanRoomId: String,
        senderRole: String,
        clientMsgId: String,
        category: String,
        priority: String = "normal",
        createdAtMs: Long = System.currentTimeMillis(),
        plaintextJson: String,
        nonceHex: String? = null
    ): Envelope {
        require(clientMsgId.isNotBlank()) { "Invalid clientMsgId" }
        require(category in VALID_CATEGORIES) { "Invalid mailbox category" }
        require(priority in VALID_PRIORITIES) { "Invalid mailbox priority" }

        val nonce = if (nonceHex != null) {
            require(HEX_24_REGEX.matches(nonceHex)) { "Mailbox nonce must be 12 bytes" }
            hexToBytes(nonceHex.lowercase())
        } else {
            ByteArray(12).also { rng.nextBytes(it) }
        }
        val key = deriveKey(pairSecretHex, wanRoomId, senderRole)
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
            cipher.updateAAD(buildAad(wanRoomId, senderRole, clientMsgId, category, priority, createdAtMs))
            val sealed = cipher.doFinal(plaintextJson.toByteArray(StandardCharsets.UTF_8))
            return Envelope(
                v = 2,
                clientMsgId = clientMsgId,
                senderRole = senderRole,
                category = category,
                priority = priority,
                createdAtMs = createdAtMs,
                nonceHex = bytesToHex(nonce),
                ciphertextB64 = Base64.getEncoder().encodeToString(sealed)
            )
        } finally {
            key.fill(0)
        }
    }

    fun openEnvelope(
        pairSecretHex: String,
        wanRoomId: String,
        expectedSenderRole: String,
        envelope: Envelope,
        nowMs: Long = System.currentTimeMillis(),
        maxAgeMs: Long = DEFAULT_MAX_AGE_MS
    ): String {
        require(envelope.v == 2 && envelope.senderRole == expectedSenderRole) {
            "Invalid mailbox envelope header"
        }
        require(envelope.createdAtMs <= nowMs + FUTURE_SKEW_MS && nowMs - envelope.createdAtMs <= maxAgeMs) {
            "Mailbox envelope expired or outside valid clock window"
        }
        require(
            envelope.clientMsgId.isNotBlank() &&
                envelope.category in VALID_CATEGORIES &&
                envelope.priority in VALID_PRIORITIES
        ) {
            "Invalid mailbox envelope metadata"
        }
        require(HEX_24_REGEX.matches(envelope.nonceHex)) { "Invalid mailbox nonceHex" }

        val nonce = hexToBytes(envelope.nonceHex.lowercase())
        val raw = Base64.getDecoder().decode(envelope.ciphertextB64)
        require(raw.size >= 18) { "Invalid mailbox ciphertext length" }

        val key = deriveKey(pairSecretHex, wanRoomId, expectedSenderRole)
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
            cipher.updateAAD(
                buildAad(
                    wanRoomId = wanRoomId,
                    senderRole = expectedSenderRole,
                    clientMsgId = envelope.clientMsgId,
                    category = envelope.category,
                    priority = envelope.priority,
                    createdAtMs = envelope.createdAtMs
                )
            )
            val plain = cipher.doFinal(raw)
            return String(plain, StandardCharsets.UTF_8)
        } finally {
            key.fill(0)
        }
    }

    fun seal(
        pairSecretHex: String,
        wanRoomId: String,
        senderRole: String,
        clientMsgId: String,
        category: String,
        priority: String = "normal",
        createdAtMs: Long = System.currentTimeMillis(),
        payload: JSONObject,
        nonceHex: String? = null
    ): JSONObject {
        val env = sealEnvelope(
            pairSecretHex = pairSecretHex,
            wanRoomId = wanRoomId,
            senderRole = senderRole,
            clientMsgId = clientMsgId,
            category = category,
            priority = priority,
            createdAtMs = createdAtMs,
            plaintextJson = payload.toString(),
            nonceHex = nonceHex
        )
        return JSONObject()
            .put("v", env.v)
            .put("clientMsgId", env.clientMsgId)
            .put("senderRole", env.senderRole)
            .put("category", env.category)
            .put("priority", env.priority)
            .put("createdAtMs", env.createdAtMs)
            .put("nonceHex", env.nonceHex)
            .put("ciphertextB64", env.ciphertextB64)
    }

    fun open(
        pairSecretHex: String,
        wanRoomId: String,
        expectedSenderRole: String,
        envelope: JSONObject,
        nowMs: Long = System.currentTimeMillis(),
        maxAgeMs: Long = DEFAULT_MAX_AGE_MS
    ): JSONObject {
        val env = Envelope(
            v = envelope.optInt("v"),
            clientMsgId = envelope.getString("clientMsgId"),
            senderRole = envelope.optString("senderRole"),
            category = envelope.getString("category"),
            priority = envelope.getString("priority"),
            createdAtMs = envelope.getLong("createdAtMs"),
            nonceHex = envelope.getString("nonceHex"),
            ciphertextB64 = envelope.getString("ciphertextB64")
        )
        val plain = openEnvelope(
            pairSecretHex = pairSecretHex,
            wanRoomId = wanRoomId,
            expectedSenderRole = expectedSenderRole,
            envelope = env,
            nowMs = nowMs,
            maxAgeMs = maxAgeMs
        )
        return JSONObject(plain)
    }
}
