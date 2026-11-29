package com.oms.client.transport

import com.oms.core.ai.MiniJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test

class MailboxEnvelopeCryptoTest {

    @Test
    fun matchesFrozenCrossLanguageTypeScriptVectorByteForByte() {
        val vectorPairSecretHex = "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20"
        val vectorRoomId = "room_438db8b08b81_vec_0001"
        val vectorCreatedAtMs = 1_795_938_000_000L
        val vectorNonceHex = "000102030405060708090a0b"
        val vectorClientMsgId = "msg_vec_host_0001"
        val expectedPlaintext = """{"backend":"codex","sessionId":"thr_vec_01","status":"COMPLETED","filesChanged":2}"""
        val expectedCipherB64 = "IpnUY4vW79yz/aPtJNOV3VDbD+ypG8XoLTYiM94C7KoSLQvAj/I2e+1HHYyQfImx/zxmaNvQ7eunTvOO2V07nJeWtGVfIzqvfNzgQ/6xJij1qXAX80IIhTz80JWw+cvyCkk="

        val hostKeyHex = MailboxEnvelopeCrypto.deriveKeyHex(vectorPairSecretHex, vectorRoomId, "host")
        val phoneKeyHex = MailboxEnvelopeCrypto.deriveKeyHex(vectorPairSecretHex, vectorRoomId, "phone")
        assertEquals("69011fe1b5cc030cc1cac33a81a33cc5635e3b0f3c6bc91082147aed559cf2e7", hostKeyHex)
        assertEquals("d4aabb1f143d54ee710bfa5220a41a4e36d967b9fffe7d08f9da339c042f7702", phoneKeyHex)

        // Verify sealing produces the exact identical ciphertext as Node/Bun TypeScript
        val sealedFromKt = MailboxEnvelopeCrypto.sealEnvelope(
            pairSecretHex = vectorPairSecretHex,
            wanRoomId = vectorRoomId,
            senderRole = "host",
            clientMsgId = vectorClientMsgId,
            category = "agent_event",
            priority = "urgent",
            createdAtMs = vectorCreatedAtMs,
            plaintextJson = expectedPlaintext,
            nonceHex = vectorNonceHex
        )
        assertEquals(expectedCipherB64, sealedFromKt.ciphertextB64)

        val tsSealedEnvelope = MailboxEnvelopeCrypto.Envelope(
            v = 2,
            clientMsgId = vectorClientMsgId,
            senderRole = "host",
            category = "agent_event",
            priority = "urgent",
            createdAtMs = vectorCreatedAtMs,
            nonceHex = vectorNonceHex,
            ciphertextB64 = expectedCipherB64
        )

        val openedPlain = MailboxEnvelopeCrypto.openEnvelope(
            pairSecretHex = vectorPairSecretHex,
            wanRoomId = vectorRoomId,
            expectedSenderRole = "host",
            envelope = tsSealedEnvelope,
            nowMs = vectorCreatedAtMs + 10_000L
        )
        assertEquals(expectedPlaintext, openedPlain)
        val parsed = MiniJson.parseObject(openedPlain)
        assertEquals("codex", parsed["backend"])
        assertEquals("thr_vec_01", parsed["sessionId"])
        assertEquals("COMPLETED", parsed["status"])
    }

    @Test
    fun sealsAndOpensDirectionalEnvelopesAndRejectsTamperingOrExpiry() {
        val pairSecretHex = "a1".repeat(32)
        val roomId = "room_438db8b08b81_test_0001"
        val nowMs = 1_795_938_000_000L
        val rawPayload = """{"backend":"codex","prompt":"Run unit tests"}"""

        val sealed = MailboxEnvelopeCrypto.sealEnvelope(
            pairSecretHex = pairSecretHex,
            wanRoomId = roomId,
            senderRole = "phone",
            clientMsgId = "cmd_start_codex_01",
            category = "agent_cmd",
            priority = "urgent",
            createdAtMs = nowMs,
            plaintextJson = rawPayload
        )
        assertFalse(sealed.ciphertextB64.contains("Run unit tests"))

        val opened = MailboxEnvelopeCrypto.openEnvelope(
            pairSecretHex = pairSecretHex,
            wanRoomId = roomId,
            expectedSenderRole = "phone",
            envelope = sealed,
            nowMs = nowMs + 1_000L
        )
        assertEquals(rawPayload, opened)

        // Tampered priority fails GCM AAD check
        assertThrows(Exception::class.java) {
            MailboxEnvelopeCrypto.openEnvelope(
                pairSecretHex = pairSecretHex,
                wanRoomId = roomId,
                expectedSenderRole = "phone",
                envelope = sealed.copy(priority = "normal"),
                nowMs = nowMs + 1_000L
            )
        }

        // Cross-room replay fails
        assertThrows(Exception::class.java) {
            MailboxEnvelopeCrypto.openEnvelope(
                pairSecretHex = pairSecretHex,
                wanRoomId = "room_other_0000000000000000",
                expectedSenderRole = "phone",
                envelope = sealed,
                nowMs = nowMs + 1_000L
            )
        }

        // > 72h expired envelope fails
        assertThrows(IllegalArgumentException::class.java) {
            MailboxEnvelopeCrypto.openEnvelope(
                pairSecretHex = pairSecretHex,
                wanRoomId = roomId,
                expectedSenderRole = "phone",
                envelope = sealed,
                nowMs = nowMs + 73L * 3600L * 1000L
            )
        }
    }
}
