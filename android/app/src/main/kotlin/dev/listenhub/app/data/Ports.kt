package dev.listenhub.app.data

import dev.listenhub.client.crypto.RoomKey
import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.InviteLink
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.pool.PoolCreateResult
import dev.listenhub.client.pool.PoolServer
import dev.listenhub.client.pool.ServerEntry
import dev.listenhub.client.session.ChatMode
import dev.listenhub.client.session.ChatResult
import dev.listenhub.client.session.ConnectionState
import dev.listenhub.client.session.ControlAction
import dev.listenhub.client.protocol.Member
import dev.listenhub.client.session.PartySession
import dev.listenhub.client.session.RoomKeyState
import dev.listenhub.client.session.SendResult
import dev.listenhub.client.session.SessionEvent
import dev.listenhub.client.session.ChatMessage
import dev.listenhub.client.protocol.Playback
import dev.listenhub.client.protocol.Queue
import dev.listenhub.client.clock.LatencyLevel
import dev.listenhub.client.pool.ServerPool
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow

/** The stored display name. A fake replaces it in tests. */
interface NameStore {
    var displayName: String
}

/** What the Servers screen needs from the pool. A fake replaces it in tests. */
interface PoolPort {
    val servers: StateFlow<List<PoolServer>>
    val best: StateFlow<ServerEntry?>
    suspend fun refresh()
    suspend fun invalidate()
    fun add(entry: ServerEntry)
    fun remove(address: ServerAddress)
    fun reorder(order: List<ServerAddress>)
    fun setEnabled(address: ServerAddress, enabled: Boolean)
    suspend fun createParty(displayName: String, plainChat: Boolean = false): PoolCreateResult
}

class PoolPortImpl(private val pool: ServerPool) : PoolPort {
    override val servers = pool.servers
    override val best = pool.best
    override suspend fun refresh() = pool.refresh()
    override suspend fun invalidate() = pool.invalidate()
    override fun add(entry: ServerEntry) = pool.add(entry)
    override fun remove(address: ServerAddress) = pool.remove(address)
    override fun reorder(order: List<ServerAddress>) = pool.reorder(order)
    override fun setEnabled(address: ServerAddress, enabled: Boolean) = pool.setEnabled(address, enabled)
    override suspend fun createParty(displayName: String, plainChat: Boolean): PoolCreateResult =
        pool.createParty(displayName, plainChat = plainChat)
}

/** Starts a party membership. The app keeps the new session until the party screen takes it. */
interface PartyLauncher {
    /** [plainChat] is true only when the user turned the encrypted chat switch off. */
    suspend fun create(displayName: String, plainChat: Boolean = false): PoolCreateResult
    suspend fun join(address: ServerAddress, code: String, displayName: String): ApiResult<PartySession>
}

/** What the Party screen needs from one session. A fake replaces it in tests. */
interface PartySessionPort {
    val connection: StateFlow<ConnectionState>
    val members: StateFlow<List<Member>>
    val playback: StateFlow<Playback?>
    val queue: StateFlow<Queue>
    val chat: StateFlow<List<ChatMessage>>
    val features: StateFlow<Set<String>>
    val events: SharedFlow<SessionEvent>
    val latencyMs: StateFlow<Long?>
    val latencyLevel: StateFlow<LatencyLevel>
    val clockSynced: StateFlow<Boolean>
    val offsetMs: StateFlow<Long?>
    val roundTripMs: StateFlow<Long?>
    /** True when this device holds the room key of the party. */
    val roomKeyState: StateFlow<RoomKeyState>
    /** Encrypted or plain, per the session. */
    val chatMode: StateFlow<ChatMode>

    val partyCode: String
    val you: Member?
    val isClosed: Boolean
    /** The canonical invite link with the key fragment, or null without a key. */
    val inviteLink: InviteLink?

    fun control(action: ControlAction): SendResult
    fun sendChat(text: String): ChatResult
    /** Adds a room key from an invite link or a pasted key. */
    fun setKey(key: RoomKey)
    /** Checks the socket or retries at once after the app returns to the foreground. */
    fun onForeground()
    fun playheadPositionMs(): Long?
    fun adviceFor(player: dev.listenhub.client.playback.PlayerPort): dev.listenhub.client.playback.PlaybackAdvice
    suspend fun leave()
}

class PartySessionPortImpl(private val session: PartySession) : PartySessionPort {
    override val connection = session.connection
    override val members = session.members
    override val playback = session.playback
    override val queue = session.queue
    override val chat = session.chat
    override val features = session.features
    override val events = session.events
    override val latencyMs = session.latencyMs
    override val latencyLevel = session.latencyLevel
    override val clockSynced = session.clockSynced
    override val offsetMs = session.offsetMs
    override val roundTripMs = session.roundTripMs
    override val roomKeyState = session.roomKeyState
    override val chatMode = session.chatMode
    override val partyCode = session.partyCode
    override val you = session.you
    override val isClosed = session.isClosed
    override val inviteLink: InviteLink? get() = session.inviteLink()
    override fun control(action: ControlAction) = session.control(action)
    override fun sendChat(text: String) = session.sendChat(text)
    override fun setKey(key: RoomKey) = session.setKey(key)
    override fun onForeground() = session.onForeground()
    override fun playheadPositionMs() = session.playheadPositionMs()
    override fun adviceFor(player: dev.listenhub.client.playback.PlayerPort) = session.adviceFor(player)
    override suspend fun leave() = session.leave()
}
