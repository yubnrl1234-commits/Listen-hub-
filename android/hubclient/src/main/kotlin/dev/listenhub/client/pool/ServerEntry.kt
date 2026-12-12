package dev.listenhub.client.pool

import dev.listenhub.client.net.ServerAddress

/**
 * One server in the user's list. The list order is the user's preference order,
 * so the first enabled entry is the preferred server.
 */
public data class ServerEntry(
    public val address: ServerAddress,
    public val label: String,
    public val enabled: Boolean = true,
)

/**
 * Persistence for the server list. The module stores nothing itself: the app
 * supplies a real implementation, for example one backed by preferences.
 */
public interface ServerListStore {
    public fun load(): List<ServerEntry>
    public fun save(list: List<ServerEntry>)
}

/** A [ServerListStore] that keeps the list in memory only. */
public class InMemoryServerListStore(
    initial: List<ServerEntry> = emptyList(),
) : ServerListStore {
    private var list: List<ServerEntry> = initial.toList()

    override fun load(): List<ServerEntry> = list

    override fun save(list: List<ServerEntry>) {
        this.list = list.toList()
    }
}
