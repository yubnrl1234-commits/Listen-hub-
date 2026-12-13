package dev.listenhub.app.ui.party

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.listenhub.app.data.PartySessionPort
import dev.listenhub.app.playback.FakePlayer
import dev.listenhub.client.net.InviteLink
import dev.listenhub.client.net.InviteResult
import dev.listenhub.client.net.parseRoomKey
import dev.listenhub.client.protocol.Track
import dev.listenhub.client.session.ChatMode
import dev.listenhub.client.session.ChatResult
import dev.listenhub.client.session.ConnectionState
import dev.listenhub.client.session.ControlAction
import dev.listenhub.client.session.PartySession
import dev.listenhub.client.session.RoomKeyState
import dev.listenhub.client.session.SendResult
import dev.listenhub.client.session.SessionEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** One screen state for the party, built from the session and the fake player. */
class PartyViewModel(
    private val session: PartySessionPort,
    private val serverLabel: String,
    val player: FakePlayer = FakePlayer(),
    externalScope: CoroutineScope? = null,
    private val tickMs: Long = TICK_MS,
    /** App-wide log lines, such as "app went to background". */
    appLifecycle: SharedFlow<String>? = null,
) : ViewModel() {

    private val scope: CoroutineScope = externalScope ?: viewModelScope

    private val _ui = MutableStateFlow(PartyUiState(code = session.partyCode, serverLabel = serverLabel))
    val ui: StateFlow<PartyUiState> = _ui

    private val _snackbar = MutableSharedFlow<String>(
        extraBufferCapacity = 8,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    val snackbar: SharedFlow<String> = _snackbar.asSharedFlow()

    private val log = ArrayDeque<String>()

    init {
        scope.launch { session.events.collect { onEvent(it) } }
        scope.launch { session.connection.collect { publish() } }
        scope.launch { session.members.collect { publish() } }
        scope.launch { session.chat.collect { publish() } }
        scope.launch { session.features.collect { publish() } }
        scope.launch { session.playback.collect { publish() } }
        scope.launch { session.latencyMs.collect { publish() } }
        scope.launch { session.latencyLevel.collect { publish() } }
        scope.launch { session.clockSynced.collect { publish() } }
        scope.launch { session.offsetMs.collect { publish() } }
        scope.launch { session.roundTripMs.collect { publish() } }
        scope.launch { session.roomKeyState.collect { publish() } }
        scope.launch { session.chatMode.collect { publish() } }
        appLifecycle?.let { flow ->
            scope.launch {
                flow.collect { line ->
                    addLog(line)
                    publish()
                }
            }
        }
        if (tickMs > 0) scope.launch {
            while (isActive) {
                player.apply(session.adviceFor(player))
                publish()
                delay(tickMs)
            }
        }
    }

    private fun publish() {
        val playback = session.playback.value
        val latency = session.latencyMs.value
        val hasKey = session.roomKeyState.value == RoomKeyState.HasKey
        val encrypted = hasKey && session.chatMode.value == ChatMode.Encrypted
        _ui.value = PartyUiState(
            code = session.partyCode,
            serverLabel = serverLabel,
            connectionText = connectionText(session.connection.value),
            closedReason = (session.connection.value as? ConnectionState.Closed)?.reason,
            canReconnect = session.connection.value !is ConnectionState.Connected,
            latencyMs = latency,
            level = session.latencyLevel.value,
            members = memberRows(session.members.value, session.you),
            chat = chatRows(session.chat.value),
            chatAvailable = PartySession.CHAT_FEATURE in session.features.value,
            encrypted = encrypted,
            chatNeedsKey = PartySession.CHAT_E2EE_FEATURE in session.features.value && !hasKey,
            inviteLink = session.inviteLink?.build(),
            isHost = session.you?.isHost == true,
            playback = playbackUi(
                playback = playback,
                player = player,
                playheadMs = session.playheadPositionMs(),
                advice = session.adviceFor(player),
                clockSynced = session.clockSynced.value,
                offsetMs = session.offsetMs.value,
                roundTripMs = session.roundTripMs.value,
            ),
            log = log.toList(),
        )
    }

    private fun onEvent(event: SessionEvent) {
        when (event) {
            is SessionEvent.Activity -> addLog("activity: ${event.by} ${event.action} ${event.detail}".trim())
            is SessionEvent.Error -> {
                addLog("error: ${event.code} ${event.message}".trim())
                if (event.code in CHAT_ERRORS) _snackbar.tryEmit(event.message.ifBlank { event.code })
            }
            is SessionEvent.Bye -> addLog("bye: ${event.reason}".trim())
            is SessionEvent.SocketClosed -> addLog("socket closed (${event.code}): ${event.reason}".trim())
            is SessionEvent.ReconnectScheduled ->
                addLog("reconnect attempt ${event.attempt}, delay ${event.delayMs} ms")
            SessionEvent.VerificationPingSent -> addLog("verification ping sent")
            SessionEvent.VerificationPong -> addLog("verification ping: pong")
            SessionEvent.VerificationTimeout -> addLog("verification ping: timeout")
            SessionEvent.PartyEndedWhileAway -> addLog(PartySession.PARTY_ENDED_AWAY_REASON)
        }
        publish()
    }

    private fun addLog(line: String) {
        log.addLast(line)
        while (log.size > MAX_LOG) log.removeFirst()
    }

    fun play() {
        player.play()
        session.control(ControlAction.Play(null))
        publish()
    }

    fun pause() {
        player.pause()
        session.control(ControlAction.Pause(null))
        publish()
    }

    fun seekBy(deltaMs: Long) {
        val target = (player.positionMs() + deltaMs).coerceAtLeast(0)
        player.seekTo(target)
        session.control(ControlAction.Seek(target))
        publish()
    }

    fun setTrack(trackId: String, title: String) {
        if (trackId.isBlank()) {
            _snackbar.tryEmit("Enter a track id.")
            return
        }
        session.control(ControlAction.SetTrack(Track(videoId = trackId.trim(), title = title.trim())))
    }

    fun previous() = session.control(ControlAction.Previous)

    fun next() = session.control(ControlAction.Next)

    fun kick(memberId: String) = session.control(ControlAction.Kick(memberId))

    fun sendChat(text: String) {
        val result = session.sendChat(text)
        val message = when (result) {
            ChatResult.Sent -> return
            ChatResult.ChatUnavailable -> "This server does not support chat."
            ChatResult.ChatEmpty -> "Type a message first."
            ChatResult.ChatTooLong -> "The message is too long."
            ChatResult.ChatNeedsKey -> "Paste the invite link or the key first."
            ChatResult.EncryptionUnavailable -> "This server cannot carry encrypted chat. No message was sent."
            ChatResult.NotConnected -> "Not connected."
        }
        _snackbar.tryEmit(message)
    }

    /** The “Add key” button under the Chat banner. */
    fun addKey(text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) {
            _snackbar.tryEmit("Paste the invite link or the key.")
            return
        }
        if (InviteLink.parse(trimmed) == InviteResult.InviteKeyInvalid) {
            _snackbar.tryEmit("That invite link has an invalid key.")
            return
        }
        val key = parseRoomKey(trimmed)
        if (key == null) {
            _snackbar.tryEmit("That is not a valid room key.")
            return
        }
        session.setKey(key)
        addLog("room key added")
        _snackbar.tryEmit("Chat key added.")
        publish()
    }

    /** Returns a short note for a control that could not be sent, or null. */
    fun controlNote(sent: SendResult): String? =
        if (sent is SendResult.NotConnected) "Not connected." else null

    /** The Reconnect now button: check the socket or retry the rejoin at once. */
    fun reconnectNow() = session.onForeground()

    fun leave() {
        scope.launch { session.leave() }
    }

    companion object {
        const val TICK_MS: Long = 500
        const val MAX_LOG: Int = 100
        val CHAT_ERRORS: Set<String> = dev.listenhub.client.protocol.ChatErrors.ALL
    }
}
