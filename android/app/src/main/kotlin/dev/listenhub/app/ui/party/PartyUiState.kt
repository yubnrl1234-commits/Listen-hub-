package dev.listenhub.app.ui.party

import dev.listenhub.client.clock.LatencyLevel
import dev.listenhub.client.playback.PlaybackAdvice
import dev.listenhub.client.protocol.Member
import dev.listenhub.client.protocol.Playback
import dev.listenhub.client.playback.PlayerPort
import dev.listenhub.client.session.ChatKind
import dev.listenhub.client.session.ChatMessage
import dev.listenhub.client.session.ConnectionState
import dev.listenhub.client.session.UnreadableReason

data class MemberRow(
    val memberId: String,
    val name: String,
    val isHost: Boolean,
    val connected: Boolean,
    val isYou: Boolean,
)

/**
 * One row of the Chat tab.
 *
 * [locked] marks a message this device cannot read. [encrypted] marks a message
 * that arrived as ciphertext, so the server could not read it either.
 */
data class ChatRow(
    val author: String,
    val text: String,
    val locked: Boolean = false,
    val encrypted: Boolean = false,
)

data class PlaybackUi(
    val trackId: String = "",
    val trackTitle: String = "",
    val playing: Boolean = false,
    val serverPositionMs: Long? = null,
    val playerPositionMs: Long = 0,
    val driftMs: Long? = null,
    val advice: String = "—",
    val clockSynced: Boolean = false,
    val offsetMs: Long? = null,
    val roundTripMs: Long? = null,
)

data class PartyUiState(
    val code: String = "",
    val serverLabel: String = "",
    val connectionText: String = "Disconnected",
    val closedReason: String? = null,
    /** True while the session is not Connected, so the screen offers Reconnect now. */
    val canReconnect: Boolean = false,
    val latencyMs: Long? = null,
    val level: LatencyLevel = LatencyLevel.Disconnected,
    val members: List<MemberRow> = emptyList(),
    val chat: List<ChatRow> = emptyList(),
    val chatAvailable: Boolean = false,
    /** True when this device holds the room key, so the top bar shows the lock. */
    val encrypted: Boolean = false,
    /** True when the server offers `chat-e2ee` and this device has no key yet. */
    val chatNeedsKey: Boolean = false,
    /** The canonical invite link with the key fragment, or null without a key. */
    val inviteLink: String? = null,
    val isHost: Boolean = false,
    val playback: PlaybackUi = PlaybackUi(),
    val log: List<String> = emptyList(),
) {
    /** The note under the Share invite button. */
    val shareNote: String get() = SHARE_NOTE

    companion object {
        const val SHARE_NOTE: String = "Anyone with this link can read the chat. The server cannot."
    }
}

/** The words of the connection chip. */
fun connectionText(state: ConnectionState): String = when (state) {
    ConnectionState.Disconnected -> "Disconnected"
    ConnectionState.Connecting -> "Connecting"
    ConnectionState.Connected -> "Connected"
    is ConnectionState.Reconnecting -> "Reconnecting ${state.attempt}"
    is ConnectionState.Closed -> "Closed: ${state.reason}"
}

fun memberRows(members: List<Member>, you: Member?): List<MemberRow> = members.map { member ->
    MemberRow(
        memberId = member.memberId,
        name = member.displayName,
        isHost = member.isHost,
        connected = member.connected,
        isYou = you != null && member.memberId == you.memberId,
    )
}

/** What a locked row says. */
fun unreadableText(reason: UnreadableReason?): String = when (reason) {
    UnreadableReason.NoKey, null -> "Can't read this message: no key"
    UnreadableReason.AuthFailed -> "Can't read this message: wrong key"
    UnreadableReason.BadFormat -> "Can't read this message: bad frame"
}

fun chatRows(chat: List<ChatMessage>): List<ChatRow> = chat.map { message ->
    val kind = message.kind
    ChatRow(
        author = message.displayName,
        text = message.text ?: unreadableText((kind as? ChatKind.Unreadable)?.reason),
        locked = kind is ChatKind.Unreadable,
        encrypted = kind != ChatKind.Plain,
    )
}

/** The one-line advice readout. */
fun adviceText(advice: PlaybackAdvice): String = when (advice) {
    PlaybackAdvice.None -> "None"
    is PlaybackAdvice.Nudge -> "Nudge x${advice.rate} for ${advice.forMs} ms"
    is PlaybackAdvice.Seek -> "Seek to ${advice.positionMs} ms"
}

/** Builds the playback readout from the shared state, the local player and the advice. */
fun playbackUi(
    playback: Playback?,
    player: PlayerPort,
    playheadMs: Long?,
    advice: PlaybackAdvice,
    clockSynced: Boolean,
    offsetMs: Long?,
    roundTripMs: Long?,
): PlaybackUi {
    val playerPosition = player.positionMs()
    return PlaybackUi(
        trackId = playback?.track?.videoId.orEmpty(),
        trackTitle = playback?.track?.title.orEmpty(),
        playing = player.isPlaying(),
        serverPositionMs = playheadMs,
        playerPositionMs = playerPosition,
        driftMs = playheadMs?.let { playerPosition - it },
        advice = adviceText(advice),
        clockSynced = clockSynced,
        offsetMs = offsetMs,
        roundTripMs = roundTripMs,
    )
}
