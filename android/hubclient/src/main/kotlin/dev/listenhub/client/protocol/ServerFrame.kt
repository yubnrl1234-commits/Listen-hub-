package dev.listenhub.client.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement

/**
 * One frame the server can send. Every class matches one row of the
 * "Server to client" table in docs/PROTOCOL.md §6.
 */
@Serializable
public sealed class ServerFrame {
    /** `welcome` — `features` is empty when the server does not send the key. */
    @Serializable
    public data class Welcome(
        public val you: Member,
        public val party: PartySnapshot,
        public val serverMs: Long = 0,
        public val features: Set<String> = emptySet(),
    ) : ServerFrame()

    /** `members` — the member list in joined order. */
    @Serializable
    public data class Members(
        public val members: List<Member> = emptyList(),
        public val maxMembers: Int = 0,
        public val hostOnlyControl: Boolean = false,
        public val serverMs: Long = 0,
    ) : ServerFrame()

    /** `state` — the playback state, never the queue. */
    @Serializable
    public data class State(
        public val playback: Playback = Playback(),
        public val serverMs: Long = 0,
    ) : ServerFrame()

    /** `queue` — the queue snapshot. */
    @Serializable
    public data class QueueFrame(
        public val queue: Queue = Queue(),
        public val serverMs: Long = 0,
    ) : ServerFrame()

    /** `pong` — `clientMs` is echoed unchanged as received. */
    @Serializable
    public data class Pong(
        public val clientMs: JsonElement = JsonNull,
        public val serverMs: Long = 0,
    ) : ServerFrame()

    /** `error` — goes to the sender only. */
    @Serializable
    public data class Error(
        public val error: String,
        public val message: String = "",
    ) : ServerFrame()

    /** `bye` — `reason` is `left` or `kicked`; `message` is sent on a kick only. */
    @Serializable
    public data class Bye(
        public val reason: String,
        public val message: String? = null,
    ) : ServerFrame()

    /** `activity` — live only, never replayed. */
    @Serializable
    public data class Activity(
        public val action: String,
        public val by: String = "",
        public val detail: String = "",
        public val atMs: Long = 0,
    ) : ServerFrame()

    /**
     * `chat` — extension frame, no sequence number.
     *
     * A plaintext message has [text]. An encrypted message has `enc` 1, a
     * base64url [nonce] and a base64url [ct], and no text. Decoding is tolerant:
     * a missing field keeps its default.
     */
    @Serializable
    public data class Chat(
        public val memberId: String = "",
        public val displayName: String = "",
        public val text: String? = null,
        public val enc: Int? = null,
        public val nonce: String? = null,
        public val ct: String? = null,
        public val atMs: Long = 0,
    ) : ServerFrame() {
        /** True when this frame carries ciphertext of the encrypted extension. */
        public val isEncrypted: Boolean get() = enc == 1
    }

    /** Any frame with an unknown type, a missing type, or a body that does not parse. */
    public data class Unknown(
        public val type: String?,
        public val raw: String,
    ) : ServerFrame()
}

/**
 * Parse one text frame. Never throws:
 *
 * - malformed JSON gives `Unknown(null, text)`
 * - a missing or non-string `type` gives `Unknown(null, text)`
 * - an unknown `type` gives `Unknown(type, text)`
 * - a known `type` with a body that does not parse gives `Unknown(type, text)`
 */
public fun decodeServerFrame(text: String): ServerFrame {
    val element = try {
        ProtocolJson.parseToJsonElement(text)
    } catch (error: Exception) {
        return ServerFrame.Unknown(null, text)
    }
    val obj = element as? JsonObject ?: return ServerFrame.Unknown(null, text)
    val type = (obj["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        ?: return ServerFrame.Unknown(null, text)
    return try {
        when (type) {
            "welcome" -> ProtocolJson.decodeFromJsonElement<ServerFrame.Welcome>(obj)
            "members" -> ProtocolJson.decodeFromJsonElement<ServerFrame.Members>(obj)
            "state" -> ProtocolJson.decodeFromJsonElement<ServerFrame.State>(obj)
            "queue" -> ProtocolJson.decodeFromJsonElement<ServerFrame.QueueFrame>(obj)
            "pong" -> ProtocolJson.decodeFromJsonElement<ServerFrame.Pong>(obj)
            "error" -> ProtocolJson.decodeFromJsonElement<ServerFrame.Error>(obj)
            "bye" -> ProtocolJson.decodeFromJsonElement<ServerFrame.Bye>(obj)
            "activity" -> ProtocolJson.decodeFromJsonElement<ServerFrame.Activity>(obj)
            "chat" -> ProtocolJson.decodeFromJsonElement<ServerFrame.Chat>(obj)
            else -> ServerFrame.Unknown(type, text)
        }
    } catch (error: Exception) {
        ServerFrame.Unknown(type, text)
    }
}
