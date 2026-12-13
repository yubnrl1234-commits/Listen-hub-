package dev.listenhub.app.data

import dev.listenhub.client.clock.LatencyLevel
import dev.listenhub.client.net.ServerAddress

/** The dot colours of the design, plus Full for a server near its capacity. */
enum class BadgeTone { Gray, Green, Amber, Red, Full }

/** Maps a latency level to a tone. Unknown or down is gray. */
fun toneFor(level: LatencyLevel): BadgeTone = when (level) {
    LatencyLevel.Disconnected -> BadgeTone.Gray
    LatencyLevel.Good -> BadgeTone.Green
    LatencyLevel.Fair -> BadgeTone.Amber
    LatencyLevel.Poor -> BadgeTone.Red
}

/** One row of the Servers screen, ready to draw. */
data class ServerRow(
    val address: ServerAddress,
    val label: String,
    val addressText: String,
    val enabled: Boolean,
    val isBest: Boolean,
    val tone: BadgeTone,
    val detail: String,
)

/** The whole Servers screen state. */
data class ServersUiState(
    val servers: List<ServerRow> = emptyList(),
    val best: String? = null,
    val displayName: String = "Tester",
    val refreshing: Boolean = false,
    val busy: Boolean = false,
    val message: String? = null,
    val plainHttpNote: Boolean = false,
    /** The “Encrypted chat” switch of the start-party section; on by default. */
    val encryptedChat: Boolean = true,
) {
    val isEmpty: Boolean get() = servers.isEmpty()

    /** The one-line warning shown when the switch is off. */
    val plainChatWarning: String? get() = if (encryptedChat) null else PLAIN_CHAT_WARNING

    companion object {
        const val PLAIN_CHAT_WARNING: String =
            "Plain chat: the server operator can read every message you send."
    }
}
