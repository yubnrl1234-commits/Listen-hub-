package dev.listenhub.app.ui.party

import dev.listenhub.client.clock.LatencyLevel
import dev.listenhub.client.playback.PlaybackAdvice
import dev.listenhub.client.session.ChatMessage
import dev.listenhub.client.protocol.Member
import dev.listenhub.client.protocol.Playback
import dev.listenhub.client.playback.PlayerPort
import dev.listenhub.client.session.ConnectionState

data class MemberRow(
    val memberId: String,
    val name: String,
    val isHost: Boolean,
    val connected: Boolean,
    val isYou: Boolean,
)

data class ChatRow(val author: String, val text: String)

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
    val isHost: Boolean = false,
    val playback: PlaybackUi = PlaybackUi(),
    val log: List<String> = emptyList(),
)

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

fun chatRows(chat: List<ChatMessage>): List<ChatRow> = chat.map { ChatRow(it.displayName, it.text) }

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
