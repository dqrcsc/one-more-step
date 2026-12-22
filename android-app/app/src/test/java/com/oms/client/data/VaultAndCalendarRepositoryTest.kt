package com.oms.client.data

import com.oms.client.cockpit.AssistantToolCatalog
import com.oms.client.ui.cockpit.monthsBetween
import com.oms.client.ui.cockpit.shiftDateYmd
import com.oms.client.ui.cockpit.shiftYearMonth
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File
import java.util.Base64
import java.util.Calendar

@RunWith(RobolectricTestRunner::class)
class VaultAndCalendarRepositoryTest {

    private class InMemoryVaultStorage : VaultKeyValueStorage {
        val strings = HashMap<String, String>()
        val bools = HashMap<String, Boolean>()
        val longs = HashMap<String, Long>()
        override fun getString(key: String): String? = strings[key]
        override fun putString(key: String, value: String) { strings[key] = value }
        override fun getBoolean(key: String, default: Boolean): Boolean = bools[key] ?: default
        override fun putBoolean(key: String, value: Boolean) { bools[key] = value }
        override fun getLong(key: String, default: Long): Long = longs[key] ?: default
        override fun putLong(key: String, value: Long) { longs[key] = value }
    }

    private class TestXorCipher : VaultCipherBridge {
        override fun encrypt(plainText: String): String {
            val xored = plainText.toByteArray(Charsets.UTF_8).map { (it.toInt() xor 0x5A).toByte() }.toByteArray()
            return "testenc:" + Base64.getEncoder().encodeToString(xored)
        }
        override fun decrypt(cipherText: String): String? {
            if (!cipherText.startsWith("testenc:")) return null
            val raw = Base64.getDecoder().decode(cipherText.removePrefix("testenc:"))
            return String(raw.map { (it.toInt() xor 0x5A).toByte() }.toByteArray(), Charsets.UTF_8)
        }
    }

    @Test
    fun personalVaultEncryptsAtRestAndMergesLwwTombstones() {
        val storage = InMemoryVaultStorage()
        val cipher = TestXorCipher()
        val repo = PersonalVaultRepository(storage, cipher)

        val saved = repo.upsert(
            title = "GitHub Enterprise",
            category = "work",
            username = "alice@corp.com",
            password = "TopSecret!Password99",
            url = "https://github.com",
            notes = "2FA recovery codes stored",
            tags = listOf("代码", "公司"),
            pinned = true
        )

        // Ciphertext stored must never contain plaintext
        val storedRaw = storage.strings.values.joinToString("\n")
        assertTrue(storedRaw.startsWith("testenc:"))
        assertFalse(storedRaw.contains("TopSecret!Password99"))
        assertFalse(storedRaw.contains("alice@corp.com"))

        // Reload from encrypted storage
        val reloaded = PersonalVaultRepository(storage, cipher)
        assertEquals(1, reloaded.listActive(query = "代码").size)
        assertEquals("TopSecret!Password99", reloaded.listActive().first().password)

        // LWW remote merge: newer password wins, older remote ignored, tombstone deletes
        val remoteNewer = saved.copy(password = "Rotated!2027", updatedAtMs = saved.updatedAtMs + 5000L)
        val remoteExtra = SecretVaultItemModel(
            id = "mac-secret-1",
            title = "招行网银",
            category = "finance",
            username = "6225****1234",
            password = "Bank#Password",
            createdAtMs = System.currentTimeMillis() - 1000L,
            updatedAtMs = System.currentTimeMillis()
        )
        val merged = reloaded.mergeFromRemote(JSONArray().put(remoteNewer.toJson()).put(remoteExtra.toJson()))
        assertEquals(2, merged)
        assertEquals("Rotated!2027", reloaded.itemsFlow.value.first { it.id == saved.id }.password)

        // Tombstone deletes mac-secret-1
        val delTime = System.currentTimeMillis() + 10_000L
        reloaded.mergeFromRemote(
            JSONArray().put(remoteExtra.copy(password = "", updatedAtMs = delTime, deletedAtMs = delTime).toJson())
        )
        assertTrue(reloaded.itemsFlow.value.none { it.id == "mac-secret-1" })

        // Strong password generator
        val generated = PersonalVaultRepository.generateStrongPassword(length = 18, includeSymbols = true)
        assertEquals(18, generated.length)
    }

    @Test
    fun calendarJournalSupportsMultiEntriesPerDayDateParsingAndLwwMerge() {
        val baseCal = Calendar.getInstance().apply { set(2026, Calendar.DECEMBER, 18, 10, 0, 0) }
        assertEquals("2026-12-18", CalendarJournalEntryModel.normalizeDateYmd("今天", baseCal))
        assertEquals("2026-12-19", CalendarJournalEntryModel.normalizeDateYmd("明天", baseCal))
        assertEquals("2026-12-17", CalendarJournalEntryModel.normalizeDateYmd("昨天", baseCal))
        assertEquals("2026-12-25", CalendarJournalEntryModel.normalizeDateYmd("12月25日", baseCal))

        val tmpDir = File(System.getProperty("java.io.tmpdir"), "oms-cal-android-${System.nanoTime()}").apply { mkdirs() }
        try {
            val repo = CalendarJournalRepository(tmpDir)
            val untimed = repo.upsert(date = "2026-12-18", content = "整理报销发票", category = "work")
            val late = repo.upsert(date = "2026-12-18", timeHint = "16:00", content = "牙科复诊", category = "health")
            val early = repo.upsert(date = "2026-12-18", timeHint = "09:30", content = "项目周会", category = "important", source = "assistant")

            val dayList = repo.entriesForDate("2026-12-18")
            assertEquals(listOf(early.id, late.id, untimed.id), dayList.map { it.id })

            val toggled = repo.toggleDone(early.id)
            assertEquals(true, toggled?.done)

            // Reload from atomic disk JSON
            val reloaded = CalendarJournalRepository(tmpDir)
            assertEquals(3, reloaded.entriesForMonth("2026-12").size)
            assertEquals(1, reloaded.searchEntries(query = "牙科").size)

            // Remote merge adds new entry and tombstones untimed
            val now = System.currentTimeMillis() + 5000L
            val macAdded = CalendarJournalEntryModel(
                id = "mac-cal-001",
                date = "2026-12-22",
                timeHint = "20:00",
                content = "冬至聚餐",
                category = "life",
                createdAtMs = now - 500L,
                updatedAtMs = now
            )
            val merged = reloaded.mergeFromRemote(
                JSONArray()
                    .put(macAdded.toJson())
                    .put(untimed.copy(updatedAtMs = now + 1000L, deletedAtMs = now + 1000L).toJson())
            )
            assertEquals(2, merged)
            assertEquals(1, reloaded.entriesForDate("2026-12-22").size)
            assertTrue(reloaded.entriesForDate("2026-12-18").none { it.id == untimed.id })
        } finally {
            tmpDir.deleteRecursively()
        }
    }

    @Test
    fun assistantCatalogExposesCalendarJournalToolsAndNeverExposesPasswordVault() {
        val toolNames = AssistantToolCatalog.ALL_TOOLS.map { it.name }
        assertNotNull(toolNames.firstOrNull { it == "calendar_journal_add" })
        assertNotNull(toolNames.firstOrNull { it == "calendar_journal_list" })
        assertTrue(toolNames.none { it.contains("secret", ignoreCase = true) || it.contains("password", ignoreCase = true) })
    }

    @Test
    fun calendarPagerDateHelpersHandleYearAndMonthBoundaries() {
        assertEquals("2027-01", shiftYearMonth("2026-12", 1))
        assertEquals("2025-12", shiftYearMonth("2026-01", -1))
        assertEquals("2028-02", shiftYearMonth("2026-02", 24))
        assertEquals(13, monthsBetween("2026-12", "2028-01"))
        assertEquals(-12, monthsBetween("2026-05", "2025-05"))
        assertEquals("2027-01-01", shiftDateYmd("2026-12-31", 1))
        assertEquals("2026-12-31", shiftDateYmd("2027-01-01", -1))
        assertEquals("2024-02-29", shiftDateYmd("2024-02-28", 1))
    }
}
