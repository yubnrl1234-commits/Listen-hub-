package dev.listenhub.client.protocol

/**
 * The `error` codes of the chat extension, docs/PROTOCOL.md §12 and §13.
 *
 * Every one goes to the sender only and leaves the socket open. A host turns the
 * code into a short note; the [message] of the frame is the server's text.
 */
public object ChatErrors {
    public const val EMPTY: String = "chat_empty"
    public const val TOO_LONG: String = "chat_too_long"
    public const val RATE_LIMITED: String = "chat_rate_limited"
    /** The encrypted frame was not a valid `enc` 1 frame: the number, the nonce or the base64url was wrong. */
    public const val INVALID: String = "chat_invalid"
    /** The party allows encrypted chat only, and a plaintext frame arrived. */
    public const val PLAINTEXT_REFUSED: String = "chat_plaintext_refused"

    /** Every chat error code, for a snackbar filter. */
    public val ALL: Set<String> = setOf(EMPTY, TOO_LONG, RATE_LIMITED, INVALID, PLAINTEXT_REFUSED)
}
