package dev.listenhub.app.data

import android.content.Context
import dev.listenhub.client.crypto.RoomKey
import dev.listenhub.client.net.KeyStore
import dev.listenhub.client.net.ServerAddress
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Room keys in the app's private preferences.
 *
 * A key travels in an invite link only, never in a REST call or a socket URL.
 * The file is private to the app and the manifest turns the backup off, so a
 * key never leaves the device in a cloud backup. A key of a party that ended is
 * removed at once (the session does that), and any key older than
 * [MAX_AGE_MS] is purged at start-up.
 */
class PrefsKeyStore(
    context: Context,
    private val nowMs: () -> Long = System::currentTimeMillis,
) : KeyStore {

    private val prefs = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    private val lock = Any()

    init {
        purgeOld()
    }

    override fun get(server: ServerAddress, partyCode: String): RoomKey? = synchronized(lock) {
        val entry = load()[keyOf(server, partyCode)] ?: return null
        RoomKey.fromBase64Url(entry.key)
    }

    override fun put(server: ServerAddress, partyCode: String, key: RoomKey) {
        synchronized(lock) {
            val entries = load().toMutableMap()
            entries[keyOf(server, partyCode)] = SavedKey(key.toBase64Url(), nowMs())
            save(entries)
        }
    }

    override fun remove(server: ServerAddress, partyCode: String) {
        synchronized(lock) {
            val entries = load().toMutableMap()
            if (entries.remove(keyOf(server, partyCode)) != null) save(entries)
        }
    }

    /** Drops every key that is older than [MAX_AGE_MS]. */
    fun purgeOld() {
        synchronized(lock) {
            val now = nowMs()
            val fresh = load().filterValues { now - it.savedAtMs <= MAX_AGE_MS }
            save(fresh)
        }
    }

    private fun load(): Map<String, SavedKey> {
        val text = prefs.getString(KEY_ENTRIES, null) ?: return emptyMap()
        return runCatching { Json.decodeFromString(SavedKeys.serializer(), text) }.getOrNull()?.keys ?: emptyMap()
    }

    private fun save(entries: Map<String, SavedKey>) {
        val text = Json.encodeToString(SavedKeys.serializer(), SavedKeys(entries))
        prefs.edit().putString(KEY_ENTRIES, text).apply()
    }

    private fun keyOf(server: ServerAddress, partyCode: String): String =
        server.httpBaseUrl + "|" + partyCode

    private companion object {
        const val FILE = "listen-hub-keys"
        const val KEY_ENTRIES = "keys"
        /** A key that was unused for a day is dropped at start-up. */
        const val MAX_AGE_MS: Long = 24 * 60 * 60 * 1000L
    }
}

@Serializable
private data class SavedKeys(val keys: Map<String, SavedKey>)

@Serializable
private data class SavedKey(val key: String, val savedAtMs: Long)
