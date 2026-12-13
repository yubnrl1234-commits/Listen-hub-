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

/** True when the session holds the room key of its party. The key itself is never in the flow. */
public sealed interface RoomKeyState {
    public data object NoKey : RoomKeyState
    public data object HasKey : RoomKeyState
}

/** The encryption mode of one session. */
public sealed interface ChatMode {
    /** Frames carry ciphertext; the server never reads a message. */
    public data object Encrypted : ChatMode
    /** The user asked for plain chat, so the server can read the messages. */
    public data object Plain : ChatMode
}

/** How one chat message arrived, or why it could not be read. */
public sealed interface ChatKind {
    /** The plaintext frame of §12, readable by the server. */
    public data object Plain : ChatKind

    /** An encrypted frame that this device decrypted with the room key. */
    public data object Encrypted : ChatKind

    /** An encrypted frame that this device cannot read. [reason] says why. */
    public data class Unreadable(public val reason: UnreadableReason) : ChatKind
}

/** Why an encrypted message has no text. */
public enum class UnreadableReason {
    /** No room key on this device yet. */
    NoKey,

    /** The tag failed: a wrong key, or a frame that was changed on the way. */
    AuthFailed,

    /** A nonce or a ciphertext that is not base64url of the right size. */
    BadFormat,
}

/**
 * One chat message, kept in memory only.
 *
 * [text] is null for an unreadable encrypted frame. The ciphertext of such a
 * frame stays in memory, so a later [PartySession.setKey] can decrypt it.
 */
public data class ChatMessage(
    public val memberId: String,
    public val displayName: String,
    public val atMs: Long,
    public val text: String?,
    public val kind: ChatKind,
) {
    /** True for a plaintext message, which the server could read. */
    public val isPlain: Boolean get() = kind == ChatKind.Plain
}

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
    /** The text is longer than the server's limit, in Unicode code points or in bytes. */
    public data object ChatTooLong : ChatResult
    /** The server offers encrypted chat, but this device has no room key. */
    public data object ChatNeedsKey : ChatResult
    /** The session is encrypted and the server does not offer `chat-e2ee`; the client never downgrades. */
    public data object EncryptionUnavailable : ChatResult
    public data object NotConnected : ChatResult
}
