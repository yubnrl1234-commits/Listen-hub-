package dev.listenhub.client.session

import dev.listenhub.client.clock.ClockSync
import dev.listenhub.client.clock.LatencyLevel
import dev.listenhub.client.clock.PingScheduler
import dev.listenhub.client.clock.levelFor
import dev.listenhub.client.crypto.ChatCipher
import dev.listenhub.client.crypto.NonceGuard
import dev.listenhub.client.crypto.RoomKey
import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.HubApi
import dev.listenhub.client.net.HubSocket
import dev.listenhub.client.net.HubSocketFactory
import dev.listenhub.client.net.InMemoryKeyStore
import dev.listenhub.client.net.InviteLink
import dev.listenhub.client.net.KeyStore
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.protocol.ClientFrame
import dev.listenhub.client.protocol.CreateResponse
import dev.listenhub.client.protocol.IdentityRequest
import dev.listenhub.client.protocol.Member
import dev.listenhub.client.protocol.PartySnapshot
import dev.listenhub.client.protocol.Playback
import dev.listenhub.client.protocol.Queue
import dev.listenhub.client.protocol.ServerFrame
import dev.listenhub.client.protocol.Track
import dev.listenhub.client.protocol.decodeServerFrame
import dev.listenhub.client.playback.DriftController
import dev.listenhub.client.playback.PlaybackAdvice
import dev.listenhub.client.playback.PlayerPort
import dev.listenhub.client.playback.Playhead
import java.util.UUID
import kotlin.math.min
import kotlin.random.Random
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlinx.coroutines.CompletableDeferred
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
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull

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
    private val pingDelay: suspend (Long) -> Unit = { delay(it) },
    /** How long a verification ping may wait for its pong after a return to the foreground. */
    private val verificationTimeoutMs: Long = DEFAULT_VERIFICATION_TIMEOUT_MS,
    /** Keeps the room key of each party. The app supplies a persistent store. */
    private val keyStore: KeyStore = InMemoryKeyStore(),
    /** The server's `chat_e2ee_max_bytes`, tag included. */
    private val chatE2eeMaxBytes: Int = ChatCipher.DEFAULT_MAX_BYTES,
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

    private val _roomKeyState = MutableStateFlow<RoomKeyState>(RoomKeyState.NoKey)

    /** True when this device holds the room key. The key itself never leaves the store. */
    public val roomKeyState: StateFlow<RoomKeyState> = _roomKeyState.asStateFlow()

    private val _chatMode = MutableStateFlow<ChatMode>(ChatMode.Plain)

    /** Encrypted while the session holds a key, Plain only when the user asked for plain chat. */
    public val chatMode: StateFlow<ChatMode> = _chatMode.asStateFlow()

    private val _events = MutableSharedFlow<SessionEvent>(
        extraBufferCapacity = 64,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    public val events: SharedFlow<SessionEvent> = _events.asSharedFlow()

    private val _latencyMs = MutableStateFlow<Long?>(null)
    public val latencyMs: StateFlow<Long?> = _latencyMs.asStateFlow()

    private val _latencyLevel = MutableStateFlow(LatencyLevel.Disconnected)
    public val latencyLevel: StateFlow<LatencyLevel> = _latencyLevel.asStateFlow()

    private val _clockSynced = MutableStateFlow(false)
    public val clockSynced: StateFlow<Boolean> = _clockSynced.asStateFlow()

    /** The current clock offset estimate, for a diagnostic readout. Null until the first estimate. */
    private val _offsetMs = MutableStateFlow<Long?>(null)
    public val offsetMs: StateFlow<Long?> = _offsetMs.asStateFlow()

    /** The round-trip time of the best clock sample, for a diagnostic readout. */
    private val _roundTripMs = MutableStateFlow<Long?>(null)
    public val roundTripMs: StateFlow<Long?> = _roundTripMs.asStateFlow()

    public var you: Member? = null
        private set
    public var partyCode: String = ""
        private set

    private var address: ServerAddress? = null
    private var identity: IdentityRequest? = null
    private var token: String = ""
    private var socket: HubSocket? = null
    private var reconnectJob: Job? = null
    private var backoffWait: CompletableDeferred<Unit>? = null
    @Volatile private var retryInFlight: Boolean = false
    private var verificationJob: Job? = null
    private var verificationWait: CompletableDeferred<Boolean>? = null
    private var reconnectAttempt: Int = 0
    private var lastSeq: Long = -1
    private var lastQueueSeq: Long = -1
    private var plainChatRequested: Boolean = false
    /** The ciphertext of unreadable messages, aligned with [chat]. Memory only. */
    private var sealedChat: List<SealedChat?> = emptyList()
    private val nonceGuard = NonceGuard()

    private val clock = ClockSync(timeSource)
    private val playhead = Playhead(clock)
    private val driftController = DriftController()
    private val pings = PingScheduler(
        scope = scope,
        clockSync = clock,
        send = { text -> socket?.send(text) ?: false },
        isConnected = { _connection.value is ConnectionState.Connected },
        delayMs = pingDelay,
    )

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
        /** True only when the user asked for plain chat: the party then gets no room key. */
        plainChat: Boolean = false,
    ): ApiResult<PartySession> {
        if (identity != null) return ApiResult.ApiError(409, "already_joined", "This session is already in a party.")
        val request = IdentityRequest(userId, deviceId, displayName, avatarUrl, maxMembers, autoplayEnabled)
        return when (val result = api.create(address, request)) {
            is ApiResult.Success -> start(
                address, request, result.value.code, result.value.token, result.value.you, result.value.party,
                plainChat, generateKey = true,
            )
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
            is ApiResult.Success -> start(
                address, request, result.value.code, result.value.token, result.value.you, result.value.party,
                plainChat = false, generateKey = false,
            )
            is ApiResult.ApiError -> result
            is ApiResult.NetworkFailure -> result
        }
    }

    /**
     * Turns a create response received elsewhere, such as by
     * [dev.listenhub.client.pool.ServerPool], into a connected session on
     * [address]. No REST call is made.
     */
    public fun adoptCreated(
        address: ServerAddress,
        identity: IdentityRequest,
        response: CreateResponse,
        /** True only when the user asked for plain chat: the party then gets no room key. */
        plainChat: Boolean = false,
    ): ApiResult<PartySession> {
        if (this.identity != null) return ApiResult.ApiError(409, "already_joined", "This session is already in a party.")
        return start(
            address, identity, response.code, response.token, response.you, response.party,
            plainChat, generateKey = true,
        )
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

    /** The playhead of the shared state, or null before the first playback state or clock reference. */
    public fun playheadPositionMs(): Long? = playhead.positionNowMs()

    /** Advice for a local player. Returns None until a playback state and a clock reference exist. */
    public fun adviceFor(player: PlayerPort): PlaybackAdvice {
        val playback = playhead.snapshot() ?: return PlaybackAdvice.None
        val target = playhead.positionNowMs() ?: return PlaybackAdvice.None
        return driftController.advise(
            playerPositionMs = player.positionMs(),
            playerIsPlaying = player.isPlaying(),
            targetPositionMs = target,
            targetIsPlaying = playback.isPlaying,
            nowMs = clock.nowMs(),
        )
    }

    /**
     * Sends chat text, or says why it did not. The server stays the authority on chat.
     *
     * An encrypted session sends the encrypted frame of §13 and never falls back
     * to plaintext. A session without a key while the server offers `chat-e2ee`
     * answers [ChatResult.ChatNeedsKey] and sends nothing.
     */
    public fun sendChat(text: String): ChatResult {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return ChatResult.ChatEmpty
        if (trimmed.codePointCount(0, trimmed.length) > chatMaxLength) return ChatResult.ChatTooLong
        if (isClosed || _connection.value !is ConnectionState.Connected) return ChatResult.NotConnected
        val features = _features.value
        if (CHAT_E2EE_FEATURE in features) {
            val key = currentKey() ?: return ChatResult.ChatNeedsKey
            val memberId = you?.memberId ?: return ChatResult.NotConnected
            return when (val sealed = ChatCipher.encrypt(trimmed, partyCode, memberId, key, chatE2eeMaxBytes)) {
                is ChatCipher.EncryptResult.Ok -> send(ClientFrame.EncryptedChat(sealed.nonce, sealed.ct))
                ChatCipher.EncryptResult.Empty -> ChatResult.ChatEmpty
                ChatCipher.EncryptResult.TooLong, ChatCipher.EncryptResult.TooLarge -> ChatResult.ChatTooLong
            }
        }
        // A server with no chat feature gets nothing; a chat server never gets a
        // plaintext downgrade from an encrypted session.
        if (CHAT_FEATURE !in features) return ChatResult.ChatUnavailable
        if (currentKey() != null) return ChatResult.EncryptionUnavailable
        return send(ClientFrame.Chat(trimmed))
    }

    private fun send(frame: ClientFrame): ChatResult =
        if (socket?.send(frame.encode()) == true) ChatResult.Sent else ChatResult.NotConnected

    /** The room key of this party on this device, or null. */
    private fun currentKey(): RoomKey? {
        val address = address ?: return null
        if (partyCode.isEmpty()) return null
        return keyStore.get(address, partyCode)
    }

    /** Puts a room key from an invite link or a pasted key, then reads the waiting messages. */
    public fun setKey(key: RoomKey) {
        val address = address ?: return
        if (partyCode.isEmpty()) return
        keyStore.put(address, partyCode, key)
        plainChatRequested = false
        refreshKeyState(address)
        decryptUnreadable()
    }

    /** Forgets the room key of this party on this device. */
    public fun clearKey() {
        address?.let { keyStore.remove(it, partyCode) }
        refreshKeyState()
    }

    /** The canonical invite link with the key fragment, or null when this session has no key. */
    public fun inviteLink(): InviteLink? {
        val address = address ?: return null
        if (partyCode.isEmpty()) return null
        val key = keyStore.get(address, partyCode) ?: return null
        return InviteLink(partyCode, address, key)
    }

    /**
     * Call when the app returns to the foreground.
     *
     * A pending retry is tried at once, a live socket is checked with one ping,
     * and a closed session that ended while away gets the clear reason
     * [PARTY_ENDED_AWAY_REASON]. Safe to call more than once: a second call
     * while a retry or a verification runs does nothing.
     */
    public fun onForeground() {
        when (val state = _connection.value) {
            is ConnectionState.Reconnecting -> wakeBackoff()
            ConnectionState.Connected -> verifySocket()
            is ConnectionState.Closed -> notePartyEndedWhileAway(state.reason)
            else -> Unit
        }
    }

    /** Like [onForeground]: a new network is also a reason to check the socket or retry now. */
    public fun onNetworkChanged() = onForeground()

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
        plainChat: Boolean,
        generateKey: Boolean,
    ): ApiResult<PartySession> {
        this.address = address
        this.identity = identity
        this.partyCode = code
        this.token = token
        this.you = you
        this.plainChatRequested = plainChat
        nonceGuard.clear()
        _members.value = party.members
        applyPlayback(party.playback)
        applyQueue(party.queue)
        applyRoomKey(address, code, plainChat, generateKey)
        openSocket()
        return ApiResult.Success(this)
    }

    /**
     * Makes or reads the room key of this party. A create with encryption on
     * makes a fresh key; a join reads the key the app stored from the invite.
     */
    private fun applyRoomKey(address: ServerAddress, code: String, plainChat: Boolean, generateKey: Boolean) {
        if (plainChat) keyStore.remove(address, code)
        if (!plainChat && generateKey && keyStore.get(address, code) == null) {
            keyStore.put(address, code, RoomKey.generate())
        }
        refreshKeyState(address)
    }

    private fun refreshKeyState(address: ServerAddress? = this.address) {
        val hasKey = address != null && partyCode.isNotEmpty() && keyStore.get(address, partyCode) != null
        _roomKeyState.value = if (hasKey) RoomKeyState.HasKey else RoomKeyState.NoKey
        _chatMode.value = if (!plainChatRequested && hasKey) ChatMode.Encrypted else ChatMode.Plain
    }

    private fun openSocket() {
        val address = address ?: return
        val socket = socketFactory.create()
        this.socket = socket
        updateConnection(ConnectionState.Connecting)
        socket.connect(address.webSocketUrl(partyCode), token, SocketListener())
    }

    private fun onSocketOpened() {
        reconnectAttempt = 0
        if (!isClosed) updateConnection(ConnectionState.Connected)
    }

    private fun onSocketLost() {
        val lost = socket ?: return
        handleSocketLost(lost, immediate = false)
    }

    /** Handles the loss of [lost] once; a late callback for an older socket does nothing. */
    private fun handleSocketLost(lost: HubSocket, immediate: Boolean) {
        if (isClosed || socket !== lost) return
        socket = null
        verificationJob?.cancel()
        verificationJob = null
        verificationWait = null
        // The path may have changed: drop the old samples and start a new burst.
        clock.reset()
        pings.stop()
        refreshClock()
        scheduleReconnect(immediate)
    }

    private fun scheduleReconnect(immediate: Boolean = false) {
        if (isClosed || reconnectJob?.isActive == true) return
        val droppedAt = timeSource.markNow()
        reconnectJob = scope.launch {
            var skipBackoff = immediate
            while (isActive && !isClosed) {
                val attempt = ++reconnectAttempt
                if (gracePassed(droppedAt)) {
                    end(REASON_GRACE_PASSED)
                    return@launch
                }
                updateConnection(ConnectionState.Reconnecting(attempt))
                val waitMs = if (skipBackoff) 0L else retryDelay(attempt)
                emit(SessionEvent.ReconnectScheduled(attempt, waitMs))
                if (!skipBackoff) backoff(waitMs)
                skipBackoff = false
                val address = address ?: return@launch
                val identity = identity ?: return@launch
                retryInFlight = true
                try {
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
                } finally {
                    retryInFlight = false
                }
            }
        }
    }

    /**
     * Waits [ms] for the backoff, unless [wakeBackoff] completes the wait first.
     * The scheduler's virtual time works here, so a test needs no real waiting.
     */
    private suspend fun backoff(ms: Long) {
        val wait = CompletableDeferred<Unit>()
        backoffWait = wait
        try {
            withTimeoutOrNull(ms) { wait.await() }
        } finally {
            if (backoffWait === wait) backoffWait = null
        }
    }

    private fun wakeBackoff() {
        if (retryInFlight) return
        backoffWait?.complete(Unit)
    }

    /**
     * Sends one ping and waits for its pong. A missing pong means the socket is
     * dead even though the transport still reports it open, so close it and
     * rejoin with the stored token at once.
     */
    private fun verifySocket() {
        if (verificationJob?.isActive == true) return
        val verified = socket ?: return
        verificationJob = scope.launch {
            val wait = CompletableDeferred<Boolean>()
            verificationWait = wait
            emit(SessionEvent.VerificationPingSent)
            val sent = verified.send(ClientFrame.Ping(JsonPrimitive(VERIFICATION_CLIENT_MS)).encode())
            val pong = sent && withTimeoutOrNull(verificationTimeoutMs) { wait.await() } == true
            if (verificationWait === wait) verificationWait = null
            if (pong) {
                emit(SessionEvent.VerificationPong)
            } else {
                emit(SessionEvent.VerificationTimeout)
                dropDeadSocket(verified)
            }
        }
    }

    private fun dropDeadSocket(dead: HubSocket) {
        if (socket !== dead || isClosed) return
        emit(SessionEvent.SocketClosed(VERIFICATION_TIMEOUT_CLOSE, VERIFICATION_TIMEOUT_REASON))
        reconnectAttempt = 0
        handleSocketLost(dead, immediate = true)
        dead.close(VERIFICATION_TIMEOUT_CLOSE, VERIFICATION_TIMEOUT_REASON)
    }

    private fun notePartyEndedWhileAway(reason: String) {
        if (reason != REASON_PARTY_NOT_FOUND && reason != REASON_BAD_TOKEN) return
        endState = PARTY_ENDED_AWAY_REASON
        updateConnection(ConnectionState.Closed(PARTY_ENDED_AWAY_REASON))
        emit(SessionEvent.PartyEndedWhileAway)
    }

    private fun gracePassed(droppedAt: TimeMark): Boolean =
        droppedAt.elapsedNow().inWholeMilliseconds > min(disconnectGraceMs, MAX_GRACE_CEILING_MS)

    private fun closeReason(error: ApiResult.ApiError): String = when (error.status) {
        404 -> REASON_PARTY_NOT_FOUND
        401 -> REASON_BAD_TOKEN
        else -> error.code
    }

    private fun end(reason: String) {
        if (endState != null) return
        endState = reason
        reconnectJob?.cancel()
        reconnectJob = null
        socket?.close(NORMAL_CLOSE, reason)
        socket = null
        // The party is over for this device, so its key goes too. A short
        // network gap keeps the key for the next rejoin.
        if (reason != REASON_GRACE_PASSED) {
            address?.let { keyStore.remove(it, partyCode) }
            refreshKeyState()
        }
        updateConnection(ConnectionState.Closed(reason))
    }

    private fun updateConnection(state: ConnectionState) {
        _connection.value = state
        _latencyLevel.value = levelFor(clock.latencyMs, state is ConnectionState.Connected)
    }

    private fun refreshClock() {
        _latencyMs.value = clock.latencyMs
        _latencyLevel.value = levelFor(clock.latencyMs, _connection.value is ConnectionState.Connected)
        _clockSynced.value = clock.isSynced
        _offsetMs.value = clock.offsetMs
        _roundTripMs.value = clock.roundTripMs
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
                if (!isClosed) {
                    updateConnection(ConnectionState.Connected)
                    clock.onWelcome(frame.serverMs)
                    refreshClock()
                    pings.start()
                }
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
            is ServerFrame.Pong -> {
                val sent = (frame.clientMs as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull
                if (sent == VERIFICATION_CLIENT_MS) {
                    verificationWait?.complete(true)
                    verificationWait = null
                } else if (sent != null) {
                    pings.onPong(sent, frame.serverMs)
                    refreshClock()
                }
            }
            is ServerFrame.Unknown -> Unit
        }
    }

    private fun applyPlayback(playback: Playback) {
        synchronized(stateLock) {
            if (playback.seq <= lastSeq) return
            lastSeq = playback.seq
            _playback.value = playback
            playhead.update(playback)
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
        if (!frame.isEncrypted) {
            appendChat(plainMessage(frame), null)
            return
        }
        val nonce = frame.nonce
        val ct = frame.ct
        if (nonce == null || ct == null) {
            appendChat(unreadable(frame, UnreadableReason.BadFormat), null)
            return
        }
        // A nonce this session already saw is a replay: drop the frame.
        if (!nonceGuard.accept(nonce)) return
        val sealed = SealedChat(nonce, ct)
        appendChat(readSealed(frame, sealed), sealed)
    }

    private fun plainMessage(frame: ServerFrame.Chat): ChatMessage = ChatMessage(
        memberId = frame.memberId,
        displayName = frame.displayName,
        atMs = frame.atMs,
        text = stripBidiOverrides(frame.text.orEmpty()),
        kind = ChatKind.Plain,
    )

    private fun unreadable(frame: ServerFrame.Chat, reason: UnreadableReason): ChatMessage = ChatMessage(
        memberId = frame.memberId,
        displayName = frame.displayName,
        atMs = frame.atMs,
        text = null,
        kind = ChatKind.Unreadable(reason),
    )

    private fun readSealed(frame: ServerFrame.Chat, sealed: SealedChat): ChatMessage {
        val key = currentKey() ?: return unreadable(frame, UnreadableReason.NoKey)
        return when (val result = ChatCipher.decrypt(sealed.nonce, sealed.ct, partyCode, frame.memberId, key)) {
            is ChatCipher.DecryptResult.Ok -> ChatMessage(
                memberId = frame.memberId,
                displayName = frame.displayName,
                atMs = frame.atMs,
                text = stripBidiOverrides(result.text),
                kind = ChatKind.Encrypted,
            )
            is ChatCipher.DecryptResult.Failure -> unreadable(
                frame,
                when (result.reason) {
                    ChatCipher.FailureReason.AuthFailed -> UnreadableReason.AuthFailed
                    ChatCipher.FailureReason.BadFormat -> UnreadableReason.BadFormat
                },
            )
        }
    }

    private fun appendChat(message: ChatMessage, sealed: SealedChat?) {
        _chat.value = (_chat.value + message).takeLast(MAX_CHAT_MESSAGES)
        sealedChat = (sealedChat + sealed).takeLast(MAX_CHAT_MESSAGES)
    }

    /** Reads the waiting ciphertext with the key that [setKey] just stored. */
    private fun decryptUnreadable() {
        val messages = _chat.value
        val sealedList = sealedChat
        if (messages.size != sealedList.size) return
        if (currentKey() == null) return
        _chat.value = messages.mapIndexed { index, message ->
            val sealed = sealedList[index] ?: return@mapIndexed message
            if (message.kind !is ChatKind.Unreadable) return@mapIndexed message
            readSealed(
                ServerFrame.Chat(memberId = message.memberId, displayName = message.displayName, atMs = message.atMs),
                sealed,
            )
        }
    }

    /** The ciphertext of one message. Its text never reaches a log line. */
    private class SealedChat(val nonce: String, val ct: String) {
        override fun toString(): String = "SealedChat(hidden)"
    }

    private fun emit(event: SessionEvent) {
        _events.tryEmit(event)
    }

    private inner class SocketListener : HubSocket.Listener {
        override fun onOpen() = onSocketOpened()
        override fun onMessage(text: String) = handle(text)

        override fun onClosed(code: Int, reason: String) {
            if (!isClosed && socket != null) emit(SessionEvent.SocketClosed(code, reason))
            onSocketLost()
        }

        override fun onFailure(cause: Throwable) {
            if (!isClosed && socket != null) {
                emit(SessionEvent.SocketClosed(FAILURE_CLOSE, cause.message ?: cause::class.simpleName ?: "failure"))
            }
            onSocketLost()
        }
    }

    public companion object {
        public const val MAX_CHAT_MESSAGES: Int = 200
        public const val DEFAULT_CHAT_MAX_LENGTH: Int = 300
        /** The feature name of plaintext chat, §12. */
        public const val CHAT_FEATURE: String = "chat"
        /** The feature name of encrypted chat, §13. */
        public const val CHAT_E2EE_FEATURE: String = "chat-e2ee"
        /** The end reason of a session whose retries ran out; the stored key stays. */
        public const val REASON_GRACE_PASSED: String = "disconnect grace passed"
        public const val DEFAULT_DISCONNECT_GRACE_MS: Long = 45_000
        /** The retry loop stops after this, even if the config names a longer grace. */
        public const val MAX_GRACE_CEILING_MS: Long = 5 * 60_000
        public const val NORMAL_CLOSE: Int = 1000

        /** How long a verification ping may wait for its pong; 3 s, injectable. */
        public const val DEFAULT_VERIFICATION_TIMEOUT_MS: Long = 3_000

        /** The close code used when a verification ping gets no pong. */
        public const val VERIFICATION_TIMEOUT_CLOSE: Int = 4000
        public const val VERIFICATION_TIMEOUT_REASON: String = "verification ping timed out"
        /** A transport failure has no close frame, so the log uses -1. */
        public const val FAILURE_CLOSE: Int = -1

        /** The rejoin refused with 404; the party no longer exists. */
        public const val REASON_PARTY_NOT_FOUND: String = "party not found"
        /** The rejoin refused with 401; the token is void. */
        public const val REASON_BAD_TOKEN: String = "bad token"
        /** The clear reason for a session that ended while the app was away. */
        public const val PARTY_ENDED_AWAY_REASON: String = "Party ended while you were away"

        /**
         * The `clientMs` marker of a verification ping. A normal ping carries a
         * small clock value, so this value can never collide with one.
         */
        public const val VERIFICATION_CLIENT_MS: Long = -1

        private val BACKOFF_MS = longArrayOf(1_000, 2_000, 4_000, 8_000, 15_000)

        /** 1 s, 2 s, 4 s, 8 s, then 15 s, each with up to 20% jitter. */
        public fun defaultRetryDelay(attempt: Int): Long {
            val base = BACKOFF_MS[min(attempt - 1, BACKOFF_MS.lastIndex).coerceAtLeast(0)]
            return base + Random.nextLong(0, base / 5 + 1)
        }

        private fun newDeviceId(): String = UUID.randomUUID().toString()
    }
}

/** Removes bidirectional override characters from text shown in chat. */
internal fun stripBidiOverrides(text: String): String {
    val clean = text.none { it in '\u202A'..'\u202E' || it in '\u2066'..'\u2069' }
    if (clean) return text
    return buildString(text.length) {
        for (ch in text) {
            if (ch in '\u202A'..'\u202E' || ch in '\u2066'..'\u2069') continue
            append(ch)
        }
    }
}
