package dev.listenhub.app

import dev.listenhub.app.data.NameStore
import dev.listenhub.app.data.PartyLauncher
import dev.listenhub.app.data.PartySessionPort
import dev.listenhub.app.data.PoolPort
import dev.listenhub.client.clock.LatencyLevel
import dev.listenhub.client.crypto.RoomKey
import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.InviteLink
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.playback.PlaybackAdvice
import dev.listenhub.client.playback.PlayerPort
import dev.listenhub.client.pool.PoolCreateResult
import dev.listenhub.client.pool.PoolServer
import dev.listenhub.client.pool.ServerEntry
import dev.listenhub.client.session.ChatMessage
import dev.listenhub.client.protocol.Member
import dev.listenhub.client.protocol.Playback
import dev.listenhub.client.protocol.Queue
import dev.listenhub.client.session.ChatMode
import dev.listenhub.client.session.ChatResult
import dev.listenhub.client.session.ConnectionState
import dev.listenhub.client.session.ControlAction
import dev.listenhub.client.session.PartySession
import dev.listenhub.client.session.RoomKeyState
import dev.listenhub.client.session.SendResult
import dev.listenhub.client.session.SessionEvent
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow

class FakeNameStore(override var displayName: String = "Tester") : NameStore

class FakePoolPort(
    servers: List<PoolServer> = emptyList(),
    best: ServerEntry? = null,
) : PoolPort {
    override val servers = MutableStateFlow(servers)
    override val best = MutableStateFlow(best)
    var refreshCount = 0
    var createResult: PoolCreateResult? = null
    var lastPlainChat: Boolean? = null

    override suspend fun refresh() {
        refreshCount++
    }

    override suspend fun invalidate() {
        refreshCount++
    }

    override fun add(entry: ServerEntry) {
        servers.value = servers.value + PoolServer(entry, dev.listenhub.client.pool.ServerStatus.Unknown)
    }

    override fun remove(address: ServerAddress) {
        servers.value = servers.value.filterNot { it.entry.address.httpBaseUrl == address.httpBaseUrl }
    }

    override fun reorder(order: List<ServerAddress>) {
        val byKey = servers.value.associateBy { it.entry.address.httpBaseUrl }
        val head = order.mapNotNull { byKey[it.httpBaseUrl] }
        servers.value = head + servers.value.filterNot { server -> head.any { it.entry.address.httpBaseUrl == server.entry.address.httpBaseUrl } }
    }

    override fun setEnabled(address: ServerAddress, enabled: Boolean) {
        servers.value = servers.value.map {
            if (it.entry.address.httpBaseUrl == address.httpBaseUrl) {
                PoolServer(it.entry.copy(enabled = enabled), it.status)
            } else {
                it
            }
        }
    }

    override suspend fun createParty(displayName: String, plainChat: Boolean): PoolCreateResult {
        lastPlainChat = plainChat
        return createResult ?: PoolCreateResult.AllServersFailed(emptyList())
    }
}

class FakeLauncher(var joinResult: ApiResult<PartySession> = ApiResult.ApiError(404, "not_found", "no")) : PartyLauncher {
    var lastCode: String = ""
    var lastAddress: String = ""
    var lastPlainChat: Boolean? = null
    var createResult: PoolCreateResult = PoolCreateResult.AllServersFailed(emptyList())

    override suspend fun create(displayName: String, plainChat: Boolean): PoolCreateResult {
        lastPlainChat = plainChat
        return createResult
    }

    override suspend fun join(address: ServerAddress, code: String, displayName: String): ApiResult<PartySession> {
        lastCode = code
        lastAddress = address.httpBaseUrl
        return joinResult
    }
}

class FakeSessionPort(
    val youMember: Member = Member("m1", "u1", "Tester", isHost = true, connected = true),
) : PartySessionPort {
    override val connection = MutableStateFlow<ConnectionState>(ConnectionState.Connected)
    override val members = MutableStateFlow(listOf(youMember))
    override val playback = MutableStateFlow<Playback?>(Playback(seq = 1, isPlaying = true, positionMs = 1_000))
    override val queue = MutableStateFlow(Queue())
    override val chat = MutableStateFlow<List<ChatMessage>>(emptyList())
    override val features = MutableStateFlow(setOf("chat"))
    private val eventFlow = MutableSharedFlow<SessionEvent>(extraBufferCapacity = 8)
    override val events: SharedFlow<SessionEvent> = eventFlow.asSharedFlow()
    override val latencyMs = MutableStateFlow<Long?>(42)
    override val latencyLevel = MutableStateFlow(LatencyLevel.Good)
    override val clockSynced = MutableStateFlow(true)
    override val offsetMs = MutableStateFlow<Long?>(5)
    override val roundTripMs = MutableStateFlow<Long?>(42)
    override val roomKeyState = MutableStateFlow<RoomKeyState>(RoomKeyState.NoKey)
    override val chatMode = MutableStateFlow<ChatMode>(ChatMode.Plain)

    override val partyCode: String = "ABC123"
    override val you: Member get() = youMember
    override var isClosed: Boolean = false
    override var inviteLink: InviteLink? = null

    var chatResult: ChatResult = ChatResult.Sent
    var lastChat: String = ""
    var key: RoomKey? = null
        private set
    val controls = mutableListOf<ControlAction>()
    var leaveCount = 0
    var foregroundCount = 0

    override fun control(action: ControlAction): SendResult {
        controls += action
        return SendResult.Sent
    }

    override fun sendChat(text: String): ChatResult {
        lastChat = text
        return chatResult
    }

    override fun setKey(key: RoomKey) {
        this.key = key
        roomKeyState.value = RoomKeyState.HasKey
        chatMode.value = ChatMode.Encrypted
    }

    override fun onForeground() {
        foregroundCount++
    }

    override fun playheadPositionMs(): Long? = 1_000

    override fun adviceFor(player: PlayerPort): PlaybackAdvice = PlaybackAdvice.None

    override suspend fun leave() {
        leaveCount++
        isClosed = true
        connection.value = ConnectionState.Closed("left")
    }

    suspend fun emit(event: SessionEvent) {
        eventFlow.emit(event)
    }
}
