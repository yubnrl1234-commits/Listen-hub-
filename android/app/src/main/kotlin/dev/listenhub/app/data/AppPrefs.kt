package dev.listenhub.app.data

import android.content.Context
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.pool.ServerEntry
import dev.listenhub.client.pool.ServerListStore
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Reads and writes the fields the test app keeps across restarts. */
class AppPrefs(context: Context) : ServerListStore, NameStore {

    private val prefs = context.getSharedPreferences("listen-hub-test", Context.MODE_PRIVATE)

    override fun load(): List<ServerEntry> {
        val text = prefs.getString(KEY_SERVERS, null) ?: return emptyList()
        val saved = runCatching { Json.decodeFromString(SavedList.serializer(), text) }.getOrNull() ?: return emptyList()
        return saved.servers.mapNotNull { row ->
            val address = runCatching { ServerAddress.parse(row.address) }.getOrNull() ?: return@mapNotNull null
            ServerEntry(address, row.label, row.enabled)
        }
    }

    override fun save(list: List<ServerEntry>) {
        val saved = SavedList(list.map { SavedServer(it.label, it.address.httpBaseUrl, it.enabled) })
        prefs.edit().putString(KEY_SERVERS, Json.encodeToString(SavedList.serializer(), saved)).apply()
    }

    /** The display name, "Tester" until the user changes it. */
    override var displayName: String
        get() = prefs.getString(KEY_NAME, null)?.takeIf { it.isNotBlank() } ?: DEFAULT_NAME
        set(value) {
            val trimmed = value.trim().take(80)
            prefs.edit().putString(KEY_NAME, trimmed.ifEmpty { DEFAULT_NAME }).apply()
        }

    private companion object {
        const val KEY_SERVERS = "servers"
        const val KEY_NAME = "displayName"
        const val DEFAULT_NAME = "Tester"
    }
}

@Serializable
private data class SavedList(val servers: List<SavedServer>)

@Serializable
private data class SavedServer(val label: String, val address: String, val enabled: Boolean)
