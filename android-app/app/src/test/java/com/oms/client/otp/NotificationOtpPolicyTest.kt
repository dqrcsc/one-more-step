package com.oms.client.otp

import org.junit.Assert.*
import org.junit.Test

class NotificationOtpPolicyTest {
    private val old = "【飞书】验证码：192268，5分钟内有效。"
    private val fresh = "【飞书】验证码：293456，5分钟内有效。"
    private fun signature(text: String) = NotificationOtpPolicy.signature(OtpExtractor.extractOtp(text)!!)

    @Test fun oldBigTextCannotBlockFreshTextAndLatestMessageWins() {
        val visited = mutableListOf<String>()
        fun deliver(latest: String?, seen: String?) = NotificationOtpPolicy.deliver(
            listOfNotNull(latest, old, fresh), null, "com.android.mms", seen
        ) { text -> visited.add(text); OtpExtractor.extractOtp(text) }
        assertEquals("293456", deliver(null, signature(old))?.code)
        assertEquals(listOf(fresh), visited)
        visited.clear()
        assertEquals("293456", deliver(fresh, null)?.code)
        assertEquals(listOf(fresh), visited)
    }

    @Test fun sameNotificationKeyDoesNotSwallowAnotherBrandWithSameCode() {
        val other = "【小红书】验证码：192268，5分钟内有效。"
        var calls = 0
        val result = NotificationOtpPolicy.deliver(listOf(old, other), null, "com.android.mms", signature(old)) {
            calls++; OtpExtractor.extractOtp(it)
        }
        assertEquals("小红书", result?.sender)
        assertEquals(1, calls)
    }

    @Test fun rejectedCandidateDoesNotStopLaterCandidateAndRepeatsAreSuppressed() {
        val result = NotificationOtpPolicy.deliver(listOf(old, fresh), null, "com.android.mms", null) {
            if (it == old) null else OtpExtractor.extractOtp(it)
        }
        assertEquals("293456", result?.code)
        assertNull(NotificationOtpPolicy.deliver(listOf(fresh), null, "com.android.mms", signature(fresh)) {
            fail("duplicate must not be delivered"); null
        })
    }
}
