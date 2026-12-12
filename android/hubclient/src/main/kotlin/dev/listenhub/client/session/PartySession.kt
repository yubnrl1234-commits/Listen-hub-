package dev.listenhub.client.session

import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.HubApi
import dev.listenhub.client.net.HubSocket
import dev.listenhub.client.net.HubSocketFactory
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.protocol.ClientFrame
import dev.listenhub.client.protocol.IdentityRequest
import dev.listenhub.client.protocol.Member
import dev.listenhub.client.protocol.PartySnapshot
import dev.listenhub.client.protocol.Playback
import dev.listenhub.client.protocol.Queue
import dev.listenhub.client.protocol.ServerFrame
import dev.listenhub.client.protocol.Track
import dev.listenhub.client.protocol.decodeServerFrame
import java.util.UUID
import kotlin.math.min
import kotlin.random.Random
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Owns one party membership: the REST credentials, the socket, the party state
 * and the reconnect loop.
 *
 * The class keeps no clock offset and sends no application pings. Both are the
 * next PR, `android-client-clock`; see the TODO in [dev.listenhub.client.net.OkHttpHubSocket].
 */
public class PartySession(
    public val scope: CoroutineScope,
    private val api: HubApi,
    private val socketFactory: HubSocketFactory,
    private val timeSource: TimeSource = TimeSource.Monotonic,
    private val retryDelay: (attempt: Int) -> Long = { attempt -> defaultRetryDelay(attempt) },
    private val chatMaxLength: Int = DEFAULT_CHAT_MAX_LENGTH,
    private val disconnectGraceMs: Long = DEFAULT_DISCONNECT_GRACE_MS,
) {
    private val _connection = MutableStateFlow<ConnectionState>(ConnectionState.Disconnected)
    public val connection: StateFlow<ConnectionState> = _connection.asStateFlow()

    private val _members = MutableStateFlow<List<Member>>(emptyList())
    public val members: StateFlow<List<Member>> = _members.asStateFlow()

    private val _playback = MutableStateFlow<Playback?>(null)
    public val playback: StateFlow<Playback?> = _playback.asStateFlow()

    private val _queue = MutableStateFlow(Queue())
    public val queue: StateFlow<Queue> = _queue.asStateFlow()

    private val _chat = MutableStateFlow<List<ChatMessage>>(emptyList())
    public val chat: StateFlow<List<ChatMessage>> = _chat.asStateFlow()

    private val _features = MutableStateFlow<Set<String>>(emptySet())
    public val features: StateFlow<Set<String>> = _features.asStateFlow()

    private val _events = MutableSharedFlow<SessionEvent>(
        extraBufferCapacity = 64,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    public val events: SharedFlow<SessionEvent> = _events.asSharedFlow()

    public var you: Member? = null
        private set
    public var partyCode: String = ""
        private set

    private var address: ServerAddress? = null
    private var identity: IdentityRequest? = null
    private var token: String = ""
    private var socket: HubSocket? = null
    private var reconnectJob: Job? = null
    private var reconnectAttempt: Int = 0
    private var lastSeq: Long = -1
    private var lastQueueSeq: Long = -1

    @Volatile private var endState: String? = null
    private val stateLock = Any()

    public val isClosed: Boolean get() = endState != null

    /** Creates a party and connects this session to it. */
    public suspend fun create(
        address: ServerAddress,
        displayName: String,
        userId: String = displayName,
        deviceId: String = newDeviceId(),
        avatarUrl: String? = null,
        maxMembers: Int? = null,
        autoplayEnabled: Boolean? = null,
    ): ApiResult<PartySession> {
        if (identity != null) return ApiResult.ApiError(409, "already_joined", "This session is already in a party.")
        val request = IdentityRequest(userId, deviceId, displayName, avatarUrl, maxMembers, autoplayEnabled)
        return when (val result = api.create(address, request)) {
            is ApiResult.Success -> start(address, request, result.value.code, result.value.token, result.value.you, result.value.party)
            is ApiResult.ApiError -> result
            is ApiResult.NetworkFailure -> result
        }
    }

    /** Joins an existing party and connects this session to it. */
    public suspend fun join(
        address: ServerAddress,
        code: String,
        displayName: String,
        userId: String = displayName,
        deviceId: String = newDeviceId(),
        avatarUrl: String? = null,
    ): ApiResult<PartySession> {
        if (identity != null) return ApiResult.ApiError(409, "already_joined", "This session is already in a party.")
        val request = IdentityRequest(userId, deviceId, displayName, avatarUrl)
        return when (val result = api.join(address, code, request)) {
            is ApiResult.Success -> start(address, request, result.value.code, result.value.token, result.value.you, result.value.party)
            is ApiResult.ApiError -> result
            is ApiResult.NetworkFailure -> result
        }
    }

    /** Sends one control action. */
    public fun control(action: ControlAction): SendResult {
        if (isClosed || _connection.value !is ConnectionState.Connected) return SendResult.NotConnected
        val sent = socket?.send(action.toFrame().encode()) ?: false
        return if (sent) SendResult.Sent else SendResult.NotConnected
    }

    public fun play(positionMs: Long? = null): SendResult = control(ControlAction.Play(positionMs))
    public fun pause(positionMs: Long? = null): SendResult = control(ControlAction.Pause(positionMs))
    public fun seek(positionMs: Long?): SendResult = control(ControlAction.Seek(positionMs))
    public fun setTrack(track: Track, positionMs: Long? = null, isPlaying: Boolean? = null): SendResult =
        control(ControlAction.SetTrack(track, positionMs, isPlaying))

    /** Sends chat text, or says why it did not. The server stays the authority on chat. */
    public fun sendChat(text: String): ChatResult {
        if ("chat" !in _features.value) return ChatResult.ChatUnavailable
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return ChatResult.ChatEmpty
        if (trimmed.codePointCount(0, trimmed.length) > chatMaxLength) return ChatResult.ChatTooLong
        if (isClosed || _connection.value !is ConnectionState.Connected) return ChatResult.NotConnected
        val sent = socket?.send(ClientFrame.Chat(trimmed).encode()) ?: false
        return if (sent) ChatResult.Sent else ChatResult.NotConnected
    }

    /** Calls the leave endpoint, closes the socket and ends the session. */
    public suspend fun leave() {
        if (isClosed) return
        val address = address
        if (address != null && token.isNotEmpty()) api.leave(address, partyCode, token)
        end("left")
    }

    private fun start(
        address: ServerAddress,
        identity: IdentityRequest,
        code: String,
        token: String,
        you: Member,
        party: PartySnapshot,
    ): ApiResult<PartySession> {
        this.address = address
        this.identity = identity
        this.partyCode = code
        this.token = token
        this.you = you
        _members.value = party.members
        applyPlayback(party.playback)
        applyQueue(party.queue)
        openSocket()
        return ApiResult.Success(this)
    }

    private fun openSocket() {
        val address = address ?: return
        val socket = socketFactory.create()
        this.socket = socket
        _connection.value = ConnectionState.Connecting
        socket.connect(address.webSocketUrl(partyCode), token, SocketListener())
    }

    private fun onSocketOpened() {
        reconnectAttempt = 0
        if (!isClosed) _connection.value = ConnectionState.Connected
    }

    private fun onSocketLost() {
        if (isClosed) return
        socket = null
        scheduleReconnect()
    }

    private fun scheduleReconnect() {
        if (isClosed || reconnectJob?.isActive == true) return
        val droppedAt = timeSource.markNow()
        reconnectJob = scope.launch {
            while (isActive && !isClosed) {
                val attempt = ++reconnectAttempt
                if (gracePassed(droppedAt)) {
                    end("disconnect grace passed")
                    return@launch
                }
                _connection.value = ConnectionState.Reconnecting(attempt)
                delay(retryDelay(attempt))
                val address = address ?: return@launch
                val identity = identity ?: return@launch
                when (val result = api.join(address, partyCode, identity, token)) {
                    is ApiResult.Success -> {
                        token = result.value.token
                        you = result.value.you
                        openSocket()
                        return@launch
                    }
                    is ApiResult.ApiError -> if (result.status == 401 || result.status == 404) {
                        end(closeReason(result))
                        return@launch
                    }
                    is ApiResult.NetworkFailure -> Unit
                }
            }
        }
    }

    private fun gracePassed(droppedAt: TimeMark): Boolean =
        droppedAt.elapsedNow().inWholeMilliseconds > min(disconnectGraceMs, MAX_GRACE_CEILING_MS)

    private fun closeReason(error: ApiResult.ApiError): String = when (error.status) {
        404 -> "party not found"
        401 -> "bad token"
        else -> error.code
    }

    private fun end(reason: String) {
        if (endState != null) return
        endState = reason
        reconnectJob?.cancel()
        reconnectJob = null
        socket?.close(NORMAL_CLOSE, reason)
        socket = null
        _connection.value = ConnectionState.Closed(reason)
    }

    private fun handle(text: String) {
        when (val frame = decodeServerFrame(text)) {
            is ServerFrame.Welcome -> {
                you = frame.you
                _features.value = frame.features
                _members.value = frame.party.members
                applyPlayback(frame.party.playback)
                applyQueue(frame.party.queue)
                reconnectAttempt = 0
                if (!isClosed) _connection.value = ConnectionState.Connected
            }
            is ServerFrame.Members -> _members.value = frame.members
            is ServerFrame.State -> applyPlayback(frame.playback)
            is ServerFrame.QueueFrame -> applyQueue(frame.queue)
            is ServerFrame.Chat -> addChat(frame)
            is ServerFrame.Activity -> emit(SessionEvent.Activity(frame.action, frame.by, frame.detail, frame.atMs))
            is ServerFrame.Error -> emit(SessionEvent.Error(frame.error, frame.message))
            is ServerFrame.Bye -> {
                emit(SessionEvent.Bye(frame.reason, frame.message))
                end(frame.reason)
            }
            // TODO(android-client-clock): estimate the clock offset from pong here.
            is ServerFrame.Pong -> Unit
            is ServerFrame.Unknown -> Unit
        }
    }

    private fun applyPlayback(playback: Playback) {
        synchronized(stateLock) {
            if (playback.seq <= lastSeq) return
            lastSeq = playback.seq
            _playback.value = playback
        }
        if (playback.queueSeq != _queue.value.seq) socket?.send(ClientFrame.SyncQueue.encode())
    }

    private fun applyQueue(queue: Queue) {
        synchronized(stateLock) {
            if (queue.seq <= lastQueueSeq) return
            lastQueueSeq = queue.seq
            _queue.value = queue
        }
    }

    private fun addChat(frame: ServerFrame.Chat) {
        val message = ChatMessage(frame.memberId, frame.displayName, frame.text, frame.atMs)
        _chat.value = (_chat.value + message).takeLast(MAX_CHAT_MESSAGES)
    }

    private fun emit(event: SessionEvent) {
        _events.tryEmit(event)
    }

    private inner class SocketListener : HubSocket.Listener {
        override fun onOpen() = onSocketOpened()
        override fun onMessage(text: String) = handle(text)
        override fun onClosed(code: Int, reason: String) = onSocketLost()
        override fun onFailure(cause: Throwable) = onSocketLost()
    }

    public companion object {
        public const val MAX_CHAT_MESSAGES: Int = 200
        public const val DEFAULT_CHAT_MAX_LENGTH: Int = 300
        public const val DEFAULT_DISCONNECT_GRACE_MS: Long = 45_000
        /** The retry loop stops after this, even if the config names a longer grace. */
        public const val MAX_GRACE_CEILING_MS: Long = 5 * 60_000
        public const val NORMAL_CLOSE: Int = 1000

        private val BACKOFF_MS = longArrayOf(1_000, 2_000, 4_000, 8_000, 15_000)

        /** 1 s, 2 s, 4 s, 8 s, then 15 s, each with up to 20% jitter. */
        public fun defaultRetryDelay(attempt: Int): Long {
            val base = BACKOFF_MS[min(attempt - 1, BACKOFF_MS.lastIndex).coerceAtLeast(0)]
            return base + Random.nextLong(0, base / 5 + 1)
        }

        private fun newDeviceId(): String = UUID.randomUUID().toString()
    }
}
