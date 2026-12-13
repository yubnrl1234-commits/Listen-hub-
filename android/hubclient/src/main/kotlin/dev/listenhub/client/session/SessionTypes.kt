package dev.listenhub.client.session

/** The connection state of one party membership. */
public sealed interface ConnectionState {
    public data object Disconnected : ConnectionState
    public data object Connecting : ConnectionState
    public data object Connected : ConnectionState
    /** A retry is pending; [attempt] counts from 1. */
    public data class Reconnecting(public val attempt: Int) : ConnectionState
    /** The session is over; [reason] says why, e.g. `left`, `kicked` or `party not found`. */
    public data class Closed(public val reason: String) : ConnectionState
}

/** One chat message, kept in memory only. */
public data class ChatMessage(
    public val memberId: String,
    public val displayName: String,
    public val text: String,
    public val atMs: Long,
)

/** A notable server frame, for hosts that want to show it. */
public sealed interface SessionEvent {
    public data class Activity(
        public val action: String,
        public val by: String,
        public val detail: String,
        public val atMs: Long,
    ) : SessionEvent

    public data class Error(
        public val code: String,
        public val message: String,
    ) : SessionEvent

    public data class Bye(
        public val reason: String,
        public val message: String?,
    ) : SessionEvent

    /** The socket went away. [code] is -1 when the transport failed without a close frame. */
    public data class SocketClosed(
        public val code: Int,
        public val reason: String,
    ) : SessionEvent

    /** The retry loop is about to wait [delayMs] before rejoin attempt [attempt]. */
    public data class ReconnectScheduled(
        public val attempt: Int,
        public val delayMs: Long,
    ) : SessionEvent

    /** A verification ping is on the wire after the app returned to the foreground. */
    public data object VerificationPingSent : SessionEvent

    /** The verification ping came back, so the socket is alive. */
    public data object VerificationPong : SessionEvent

    /** No pong arrived in time, so the socket is treated as dead. */
    public data object VerificationTimeout : SessionEvent

    /** A rejoin was refused while the app was away: the party no longer exists or the token is void. */
    public data object PartyEndedWhileAway : SessionEvent
}

/** The result of [PartySession.control]. */
public sealed interface SendResult {
    public data object Sent : SendResult
    public data object NotConnected : SendResult
}

/** The result of [PartySession.sendChat]. */
public sealed interface ChatResult {
    public data object Sent : ChatResult
    /** The welcome frame did not list `chat`, so the server ignores chat frames. */
    public data object ChatUnavailable : ChatResult
    /** The text is empty after trimming. */
    public data object ChatEmpty : ChatResult
    /** The text is longer than the server's limit, in Unicode code points. */
    public data object ChatTooLong : ChatResult
    public data object NotConnected : ChatResult
}
