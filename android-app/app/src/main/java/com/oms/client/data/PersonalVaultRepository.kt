package com.oms.client.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.oms.client.transport.OmsFrameProtocol
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class SecretVaultItemModel(
    val id: String,
    val title: String,
    val category: String = "other",
    val username: String = "",
    val password: String = "",
    val url: String? = null,
    val notes: String? = null,
    val tags: List<String> = emptyList(),
    val pinned: Boolean = false,
    val createdAtMs: Long = System.currentTimeMillis(),
    val updatedAtMs: Long = createdAtMs,
    val deletedAtMs: Long? = null
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("title", title)
        put("category", category)
        put("username", username)
        put("password", password)
        if (!url.isNullOrBlank()) put("url", url)
        if (!notes.isNullOrBlank()) put("notes", notes)
        put("tags", JSONArray(tags))
        put("pinned", pinned)
        put("createdAtMs", createdAtMs)
        put("updatedAtMs", updatedAtMs)
        if (deletedAtMs != null && deletedAtMs > 0L) put("deletedAtMs", deletedAtMs)
    }

    companion object {
        val VALID_CATEGORIES = setOf("work", "finance", "server", "social", "subscription", "other")

        fun normalizeCategory(raw: String?): String {
            val s = raw?.trim()?.lowercase().orEmpty()
            return if (s in VALID_CATEGORIES) s else "other"
        }

        fun normalizeTags(raw: List<String>): List<String> {
            val seen = HashSet<String>()
            val out = ArrayList<String>()
            for (item in raw) {
                val clean = item.trim().take(32)
                if (clean.isEmpty()) continue
                val key = clean.lowercase()
                if (seen.add(key)) {
                    out.add(clean)
                    if (out.size >= 12) break
                }
            }
            return out
        }

        fun fromJson(obj: JSONObject, nowMs: Long = System.currentTimeMillis()): SecretVaultItemModel? {
            val id = obj.optString("id", "").trim()
            if (id.isEmpty() || id.length > 80) return null
            val delRaw = obj.optLong("deletedAtMs", 0L)
            val deletedAtMs = if (delRaw > 0L) delRaw else null
            val title = obj.optString("title", "").trim().take(120)
            if (title.isEmpty() && deletedAtMs == null) return null
            val createdAt = obj.optLong("createdAtMs", 0L).takeIf { it > 0L } ?: nowMs
            val updatedAt = obj.optLong("updatedAtMs", 0L).takeIf { it > 0L } ?: createdAt
            val tagsArr = obj.optJSONArray("tags")
            val rawTags = buildList {
                if (tagsArr != null) {
                    for (i in 0 until tagsArr.length()) {
                        add(tagsArr.optString(i, ""))
                    }
                }
            }
            val url = obj.optString("url", "").trim().take(500).ifEmpty { null }
            val notes = obj.optString("notes", "").trim().take(4000).ifEmpty { null }
            return SecretVaultItemModel(
                id = id,
                title = title.ifEmpty { "(已删除)" },
                category = normalizeCategory(obj.optString("category", "other")),
                username = obj.optString("username", "").trim().take(240),
                password = obj.optString("password", "").take(512),
                url = url,
                notes = notes,
                tags = normalizeTags(rawTags),
                pinned = obj.optBoolean("pinned", false),
                createdAtMs = createdAt,
                updatedAtMs = updatedAt,
                deletedAtMs = deletedAtMs
            )
        }
    }
}

interface VaultCipherBridge {
    fun encrypt(plainText: String): String?
    fun decrypt(cipherText: String): String?
}

interface VaultKeyValueStorage {
    fun getString(key: String): String?
    fun putString(key: String, value: String)
    fun getBoolean(key: String, default: Boolean): Boolean
    fun putBoolean(key: String, value: Boolean)
    fun getLong(key: String, default: Long): Long
    fun putLong(key: String, value: Long)
}

class AndroidKeyStoreVaultCipher(
    private val keyAlias: String = "oms_personal_vault_aes256_v1"
) : VaultCipherBridge {
    @Volatile
    private var cachedKey: SecretKey? = null

    private fun getOrCreateKey(): SecretKey? {
        cachedKey?.let { return it }
        return try {
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val existing = (ks.getEntry(keyAlias, null) as? KeyStore.SecretKeyEntry)?.secretKey
            if (existing != null) {
                cachedKey = existing
                return existing
            }
            val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            kg.init(
                KeyGenParameterSpec.Builder(
                    keyAlias,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
            )
            kg.generateKey().also { cachedKey = it }
        } catch (_: Throwable) {
            null
        }
    }

    override fun encrypt(plainText: String): String? {
        val key = getOrCreateKey() ?: return null
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val ivB64 = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
            val ctB64 = Base64.encodeToString(cipher.doFinal(plainText.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
            "v1:$ivB64:$ctB64"
        } catch (_: Throwable) {
            null
        }
    }

    override fun decrypt(cipherText: String): String? {
        if (!cipherText.startsWith("v1:")) return null
        val parts = cipherText.split(':', limit = 3)
        if (parts.size != 3) return null
        val key = getOrCreateKey() ?: return null
        return try {
            val iv = Base64.decode(parts[1], Base64.NO_WRAP)
            val ct = Base64.decode(parts[2], Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            String(cipher.doFinal(ct), Charsets.UTF_8)
        } catch (_: Throwable) {
            null
        }
    }
}

private class PrefsVaultStorage(context: Context) : VaultKeyValueStorage {
    private val prefs = context.applicationContext.getSharedPreferences("oms_personal_vault_v1", Context.MODE_PRIVATE)
    override fun getString(key: String): String? = prefs.getString(key, null)
    override fun putString(key: String, value: String) {
        prefs.edit().putString(key, value).apply()
    }
    override fun getBoolean(key: String, default: Boolean): Boolean = prefs.getBoolean(key, default)
    override fun putBoolean(key: String, value: Boolean) {
        prefs.edit().putBoolean(key, value).apply()
    }
    override fun getLong(key: String, default: Long): Long = prefs.getLong(key, default)
    override fun putLong(key: String, value: Long) {
        prefs.edit().putLong(key, value).apply()
    }
}

/**
 * Hardware-backed AndroidKeyStore AES-GCM Personal Password Vault Repository.
 * Plaintext secrets are never persisted unencrypted and are strictly isolated from AI chat context.
 */
class PersonalVaultRepository(
    private val storage: VaultKeyValueStorage,
    private val cipher: VaultCipherBridge
) {
    constructor(context: Context) : this(PrefsVaultStorage(context), AndroidKeyStoreVaultCipher())

    companion object {
        private const val KEY_PAYLOAD = "encrypted_items_v1"
        private const val KEY_REQUIRE_BIOMETRIC = "require_biometric_lock"
        private const val KEY_AUTO_CLEAR_CLIPBOARD = "auto_clear_clipboard"
        private const val KEY_LAST_SYNCED_MS = "last_synced_at_ms"
        private const val TOMBSTONE_TTL_MS = 30L * 24L * 60L * 60L * 1000L

        fun generateStrongPassword(length: Int = 16, includeSymbols: Boolean = true): String {
            val len = length.coerceIn(8, 64)
            val upper = "ABCDEFGHJKLMNPQRSTUVWXYZ"
            val lower = "abcdefghijkmnopqrstuvwxyz"
            val digits = "23456789"
            val symbols = "!@#$%^&*-_=+?"
            val pools = if (includeSymbols) listOf(upper, lower, digits, symbols) else listOf(upper, lower, digits)
            val all = pools.joinToString("")
            val rng = SecureRandom()
            val chars = ArrayList<Char>(len)
            for (pool in pools) {
                chars.add(pool[rng.nextInt(pool.length)])
            }
            while (chars.size < len) {
                chars.add(all[rng.nextInt(all.length)])
            }
            for (i in chars.lastIndex downTo 1) {
                val j = rng.nextInt(i + 1)
                val tmp = chars[i]
                chars[i] = chars[j]
                chars[j] = tmp
            }
            return chars.joinToString("")
        }
    }

    private val lock = Any()
    private val itemsMap = LinkedHashMap<String, SecretVaultItemModel>()

    private val _itemsFlow = MutableStateFlow<List<SecretVaultItemModel>>(emptyList())
    val itemsFlow: StateFlow<List<SecretVaultItemModel>> = _itemsFlow.asStateFlow()

    private val _requireBiometricFlow = MutableStateFlow(storage.getBoolean(KEY_REQUIRE_BIOMETRIC, false))
    val requireBiometricFlow: StateFlow<Boolean> = _requireBiometricFlow.asStateFlow()

    private val _autoClearClipboardFlow = MutableStateFlow(storage.getBoolean(KEY_AUTO_CLEAR_CLIPBOARD, true))
    val autoClearClipboardFlow: StateFlow<Boolean> = _autoClearClipboardFlow.asStateFlow()

    private val _lastSyncedAtFlow = MutableStateFlow(storage.getLong(KEY_LAST_SYNCED_MS, 0L))
    val lastSyncedAtFlow: StateFlow<Long> = _lastSyncedAtFlow.asStateFlow()

    init {
        loadFromDisk()
    }

    private fun loadFromDisk() {
        synchronized(lock) {
            itemsMap.clear()
            val raw = storage.getString(KEY_PAYLOAD)
            if (!raw.isNullOrBlank()) {
                val decrypted = cipher.decrypt(raw)
                if (!decrypted.isNullOrBlank()) {
                    runCatching {
                        val root = JSONObject(decrypted)
                        val arr = root.optJSONArray("items") ?: JSONArray()
                        for (i in 0 until arr.length()) {
                            val obj = arr.optJSONObject(i) ?: continue
                            val item = SecretVaultItemModel.fromJson(obj) ?: continue
                            itemsMap[item.id] = item
                        }
                    }
                }
            }
            publishActiveItemsLocked()
        }
    }

    private fun persistLocked() {
        val now = System.currentTimeMillis()
        val arr = JSONArray()
        val iterator = itemsMap.entries.iterator()
        while (iterator.hasNext()) {
            val item = iterator.next().value
            if (item.deletedAtMs != null && now - item.deletedAtMs > TOMBSTONE_TTL_MS) {
                iterator.remove()
                continue
            }
            arr.put(item.toJson())
        }
        val plain = JSONObject().put("v", 1).put("items", arr).toString()
        val encrypted = cipher.encrypt(plain)
            ?: throw IllegalStateException("AndroidKeyStore 加密失败，已保留原密文")
        storage.putString(KEY_PAYLOAD, encrypted)
        publishActiveItemsLocked()
    }

    private fun publishActiveItemsLocked() {
        val active = itemsMap.values
            .filter { it.deletedAtMs == null }
            .sortedWith(
                compareByDescending<SecretVaultItemModel> { it.pinned }
                    .thenByDescending { it.updatedAtMs }
                    .thenBy { it.title.lowercase() }
            )
        _itemsFlow.value = active
    }

    fun setRequireBiometric(enabled: Boolean) {
        storage.putBoolean(KEY_REQUIRE_BIOMETRIC, enabled)
        _requireBiometricFlow.value = enabled
    }

    fun setAutoClearClipboard(enabled: Boolean) {
        storage.putBoolean(KEY_AUTO_CLEAR_CLIPBOARD, enabled)
        _autoClearClipboardFlow.value = enabled
    }

    fun listActive(query: String = "", category: String = "all"): List<SecretVaultItemModel> {
        val q = query.trim().lowercase()
        val cat = category.trim().lowercase()
        return _itemsFlow.value.filter { item ->
            if (cat.isNotEmpty() && cat != "all" && item.category != cat) return@filter false
            if (q.isNotEmpty()) {
                val hay = listOfNotNull(item.title, item.username, item.url, item.notes, item.category)
                    .plus(item.tags)
                    .joinToString(" ")
                    .lowercase()
                if (!hay.contains(q)) return@filter false
            }
            true
        }
    }

    fun upsert(
        id: String? = null,
        title: String,
        category: String = "other",
        username: String = "",
        password: String,
        url: String? = null,
        notes: String? = null,
        tags: List<String> = emptyList(),
        pinned: Boolean = false
    ): SecretVaultItemModel {
        val cleanTitle = title.trim()
        require(cleanTitle.isNotEmpty()) { "名称不能为空" }
        require(password.isNotEmpty()) { "密码不能为空" }
        synchronized(lock) {
            val now = System.currentTimeMillis()
            val targetId = id?.trim()?.ifEmpty { null } ?: OmsFrameProtocol.generateUuidV7()
            val existing = itemsMap[targetId]
            val saved = SecretVaultItemModel(
                id = targetId,
                title = cleanTitle.take(120),
                category = SecretVaultItemModel.normalizeCategory(category),
                username = username.trim().take(240),
                password = password.take(512),
                url = url?.trim()?.take(500)?.ifEmpty { null },
                notes = notes?.trim()?.take(4000)?.ifEmpty { null },
                tags = SecretVaultItemModel.normalizeTags(tags),
                pinned = pinned,
                createdAtMs = existing?.createdAtMs ?: now,
                updatedAtMs = maxOf(now, (existing?.updatedAtMs ?: 0L) + 1L),
                deletedAtMs = null
            )
            itemsMap[targetId] = saved
            persistLocked()
            return saved
        }
    }

    fun togglePin(id: String): SecretVaultItemModel? {
        synchronized(lock) {
            val existing = itemsMap[id]?.takeIf { it.deletedAtMs == null } ?: return null
            val now = maxOf(System.currentTimeMillis(), existing.updatedAtMs + 1L)
            val updated = existing.copy(pinned = !existing.pinned, updatedAtMs = now)
            itemsMap[id] = updated
            persistLocked()
            return updated
        }
    }

    fun delete(id: String): Boolean {
        synchronized(lock) {
            val existing = itemsMap[id]?.takeIf { it.deletedAtMs == null } ?: return false
            val now = maxOf(System.currentTimeMillis(), existing.updatedAtMs + 1L)
            itemsMap[id] = existing.copy(
                password = "",
                notes = null,
                updatedAtMs = now,
                deletedAtMs = now
            )
            persistLocked()
            return true
        }
    }

    fun exportAllForSync(): JSONArray {
        synchronized(lock) {
            val now = System.currentTimeMillis()
            val arr = JSONArray()
            for (item in itemsMap.values) {
                if (item.deletedAtMs != null && now - item.deletedAtMs > TOMBSTONE_TTL_MS) continue
                arr.put(item.toJson())
            }
            return arr
        }
    }

    fun mergeFromRemote(remoteArray: JSONArray, serverTimeMs: Long = System.currentTimeMillis()): Int {
        synchronized(lock) {
            val now = System.currentTimeMillis()
            var changed = false
            var merged = 0
            for (i in 0 until remoteArray.length()) {
                val obj = remoteArray.optJSONObject(i) ?: continue
                val incoming = SecretVaultItemModel.fromJson(obj, now) ?: continue
                if (incoming.deletedAtMs != null && now - incoming.deletedAtMs > TOMBSTONE_TTL_MS) continue
                val local = itemsMap[incoming.id]
                if (
                    local == null ||
                    incoming.updatedAtMs > local.updatedAtMs ||
                    (incoming.updatedAtMs == local.updatedAtMs && incoming.deletedAtMs != null && local.deletedAtMs == null)
                ) {
                    itemsMap[incoming.id] = incoming
                    changed = true
                    merged += 1
                }
            }
            if (changed) {
                persistLocked()
            }
            val syncAt = if (serverTimeMs > 0L) serverTimeMs else now
            storage.putLong(KEY_LAST_SYNCED_MS, syncAt)
            _lastSyncedAtFlow.value = syncAt
            return merged
        }
    }
}
