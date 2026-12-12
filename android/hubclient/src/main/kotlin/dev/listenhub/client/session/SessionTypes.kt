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
