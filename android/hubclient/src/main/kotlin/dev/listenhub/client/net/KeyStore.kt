package dev.listenhub.client.net

import dev.listenhub.client.crypto.RoomKey

/**
 * Keeps the room key of each party on the device. The module stores nothing
 * itself: the app supplies an implementation, for example one backed by private
 * preferences.
 *
 * A key is looked up by the server address and the party code, because the same
 * party code can exist on two servers.
 */
public interface KeyStore {
    public fun get(server: ServerAddress, partyCode: String): RoomKey?
    public fun put(server: ServerAddress, partyCode: String, key: RoomKey)
    public fun remove(server: ServerAddress, partyCode: String)
}

/** A [KeyStore] that keeps keys in memory only. */
public class InMemoryKeyStore : KeyStore {
    private val keys = mutableMapOf<String, RoomKey>()

    override fun get(server: ServerAddress, partyCode: String): RoomKey? =
        keys[keyOf(server, partyCode)]

    override fun put(server: ServerAddress, partyCode: String, key: RoomKey) {
        keys[keyOf(server, partyCode)] = key
    }

    override fun remove(server: ServerAddress, partyCode: String) {
        keys.remove(keyOf(server, partyCode))
    }

    private fun keyOf(server: ServerAddress, partyCode: String): String =
        server.httpBaseUrl + "\n" + partyCode
}
