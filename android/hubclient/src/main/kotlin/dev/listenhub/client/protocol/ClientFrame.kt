package dev.listenhub.client.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * One frame the client may send, from the "Client to server" table in
 * docs/PROTOCOL.md §6 and the control actions in §7.
 *
 * Every frame has an [encode] that returns one JSON string.
 */
public sealed class ClientFrame {
    /** The JSON text of this frame. */
    public abstract fun encode(): String

    /** `ping` — `clientMs` is any JSON value and comes back unchanged. */
    public data class Ping(
        public val clientMs: JsonElement = JsonNull,
    ) : ClientFrame() {
        override fun encode(): String = buildJsonObject {
            put("type", "ping")
            put("clientMs", clientMs)
        }.toString()
    }

    /** `sync` — asks for a `state` frame. */
    public object Sync : ClientFrame() {
        override fun encode(): String = """{"type":"sync"}"""
    }

    /** `syncQueue` — asks for a `queue` frame. */
    public object SyncQueue : ClientFrame() {
        override fun encode(): String = """{"type":"syncQueue"}"""
    }

    /** `report` — logged by the server, nothing is corrected. */
    public data class Report(
        public val positionMs: Long,
        public val isPlaying: Boolean,
    ) : ClientFrame() {
        override fun encode(): String = buildJsonObject {
            put("type", "report")
            put("positionMs", positionMs)
            put("isPlaying", isPlaying)
        }.toString()
    }

    /**
     * `chat` — extension frame, only when the welcome frame lists `chat`.
     *
     * A plaintext frame carries [text]; the server can read it. [EncryptedChat]
     * is the frame of the encrypted extension.
     */
    public data class Chat(
        public val text: String,
    ) : ClientFrame() {
        override fun encode(): String = buildJsonObject {
            put("type", "chat")
            put("text", text)
        }.toString()
    }

    /**
     * `chat` with `enc` 1 — the encrypted frame of docs/PROTOCOL.md §13.
     *
     * [nonce] and [ct] are unpadded base64url. The server relays them unchanged
     * and never sees a key or the plaintext.
     */
    public data class EncryptedChat(
        public val nonce: String,
        public val ct: String,
    ) : ClientFrame() {
        override fun encode(): String = buildJsonObject {
            put("type", "chat")
            put("enc", 1)
            put("nonce", nonce)
            put("ct", ct)
        }.toString()
    }

    /** Base of every `control` frame. */
    public sealed class Control : ClientFrame() {
        /** The `action` value sent in the frame. */
        public abstract val action: String

        protected fun encodeControl(block: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit): String =
            buildJsonObject {
                put("type", "control")
                put("action", action)
                block()
            }.toString()
    }
}

internal fun Track.toJsonObject() = buildJsonObject {
    if (videoId.isNotEmpty()) put("videoId", videoId)
    if (title.isNotEmpty()) put("title", title)
    if (artist.isNotEmpty()) put("artist", artist)
    thumbnailUrl?.let { put("thumbnailUrl", it) }
    durationMs?.let { put("durationMs", it) }
    if (fromAutoplay) put("fromAutoplay", true)
}
