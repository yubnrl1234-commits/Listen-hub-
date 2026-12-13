package dev.listenhub.client.net

import dev.listenhub.client.crypto.Base64Url
import dev.listenhub.client.crypto.RoomKey
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder

/**
 * An invite: a party code, an optional server and an optional room key.
 *
 * [build] writes the canonical form
 * `listenhub://join?code=<CODE>&server=<percent-encoded address>#k=<key>`. [parse]
 * also reads `https://host/invite/<CODE>#k=<key>`, a bare party code and the
 * older `bitchord://party/<CODE>?server=<origin>` form, including its
 * `intent://` variant.
 *
 * The `#k=` fragment is a local secret. It is read here and never goes into a
 * REST URL, a WebSocket URL, a header or a log line: [server] holds one
 * [ServerAddress], which has no fragment.
 */
public data class InviteLink(
    public val code: String,
    public val server: ServerAddress? = null,
    public val key: RoomKey? = null,
) {
    /** The canonical link, with the key fragment when the invite has a key. */
    public fun build(): String {
        val query = buildString {
            append("code=").append(percentEncode(code))
            server?.let { append("&server=").append(percentEncode(it.httpBaseUrl)) }
        }
        val fragment = key?.let { "#k=" + it.toBase64Url() } ?: ""
        return "$SCHEME://$HOST?$query$fragment"
    }

    public companion object {
        public const val SCHEME: String = "listenhub"
        public const val HOST: String = "join"
        private const val LEGACY_SCHEME = "bitchord"

        /** Reads [text]. See [InviteResult]. */
        public fun parse(text: String): InviteResult {
            val trimmed = text.trim()
            if (trimmed.isEmpty()) return InviteResult.NotALink

            val hash = trimmed.indexOf('#')
            val body = if (hash >= 0) trimmed.substring(0, hash) else trimmed
            val fragment = if (hash >= 0) trimmed.substring(hash + 1) else null

            val parsed = when {
                body.startsWith("$SCHEME://", ignoreCase = true) -> parseCanonical(body)
                body.startsWith("intent://", ignoreCase = true) ->
                    parseLegacy("intent://", body.removePrefix("intent://"))
                body.startsWith("$LEGACY_SCHEME://", ignoreCase = true) ->
                    parseLegacy("$LEGACY_SCHEME://", body.removePrefix("$LEGACY_SCHEME://"))
                body.startsWith("http://", ignoreCase = true) ||
                    body.startsWith("https://", ignoreCase = true) -> parseInvitePath(body)
                else -> null
            }
            if (parsed != null) {
                val key = when (val read = readKey(fragment)) {
                    KeyRead.Absent -> null
                    KeyRead.Invalid -> return InviteResult.InviteKeyInvalid
                    is KeyRead.Found -> read.key
                }
                return InviteResult.Ok(InviteLink(parsed.first, parsed.second, key))
            }

            // A bare party code is accepted too; it carries no server and no key.
            val code = normalizeCode(trimmed)
            if (code.isEmpty() || trimmed.contains('/') || trimmed.contains(' ')) return InviteResult.NotALink
            return InviteResult.Ok(InviteLink(code))
        }

        /** §9: trim, upper-case, drop punctuation, map I and L to 1 and O to 0. */
        public fun normalizeCode(raw: String): String = raw.trim().uppercase()
            .filter { it.isLetterOrDigit() }
            .map {
                when (it) {
                    'I', 'L' -> '1'
                    'O' -> '0'
                    else -> it
                }
            }
            .joinToString("")

        private fun parseCanonical(body: String): Pair<String, ServerAddress?>? {
            val uri = runCatching { URI(body) }.getOrNull() ?: return null
            if (!uri.scheme.equals(SCHEME, ignoreCase = true)) return null
            if (!uri.host.equals(HOST, ignoreCase = true)) return null
            val code = normalizeCode(queryValue(uri.rawQuery, "code") ?: return null)
            if (code.isEmpty()) return null
            val server = queryValue(uri.rawQuery, "server")?.let { addressOrNull(it) }
            return code to server
        }

        /** `bitchord://party/<code>?server=<origin>`, and the `intent://` form of it. */
        private fun parseLegacy(prefix: String, rest: String): Pair<String, ServerAddress?>? {
            val body = rest.substringBefore('#')
            val uri = runCatching { URI(prefix + body) }.getOrNull() ?: return null
            if (!uri.host.equals("party", ignoreCase = true)) return null
            val code = normalizeCode(uri.path.orEmpty().trim('/'))
            if (code.isEmpty()) return null
            val server = queryValue(uri.rawQuery, "server")?.let { addressOrNull(it) }
            return code to server
        }

        /** `https://host/invite/<code>`; the part before `/invite/` is the server. */
        private fun parseInvitePath(body: String): Pair<String, ServerAddress?>? {
            val marker = "/invite/"
            val index = body.indexOf(marker, ignoreCase = true)
            if (index <= 0) return null
            val serverText = body.substring(0, index)
            val code = normalizeCode(body.substring(index + marker.length).substringBefore('/').substringBefore('?'))
            if (code.isEmpty()) return null
            return code to addressOrNull(serverText)
        }

        private fun addressOrNull(text: String): ServerAddress? =
            runCatching { ServerAddress.parse(text) }.getOrNull()

        private sealed interface KeyRead {
            data object Absent : KeyRead
            data object Invalid : KeyRead
            data class Found(val key: RoomKey) : KeyRead
        }

        private fun readKey(fragment: String?): KeyRead {
            if (fragment == null) return KeyRead.Absent
            if (!fragment.startsWith("k=")) return KeyRead.Absent
            val text = fragment.removePrefix("k=").substringBefore('&')
            if (text.isEmpty()) return KeyRead.Invalid
            val key = RoomKey.fromBase64Url(text) ?: return KeyRead.Invalid
            return KeyRead.Found(key)
        }

        private fun queryValue(rawQuery: String?, name: String): String? {
            if (rawQuery == null) return null
            return rawQuery.split('&')
                .map { it.split('=', limit = 2) }
                .firstOrNull { it.size == 2 && it[0] == name }
                ?.let { runCatching { URLDecoder.decode(it[1], "UTF-8") }.getOrNull() }
                ?.takeIf { it.isNotBlank() }
        }

        private fun percentEncode(text: String): String =
            URLEncoder.encode(text, "UTF-8").replace("+", "%20")
    }
}

/** The result of [InviteLink.parse]. */
public sealed interface InviteResult {
    public data class Ok(public val link: InviteLink) : InviteResult

    /** The text is neither a code nor a link. */
    public data object NotALink : InviteResult

    /** The link has a `#k=` fragment whose key is truncated or not 32 bytes of base64url. */
    public data object InviteKeyInvalid : InviteResult
}

/** A key from a pasted invite link or a pasted key alone, for the Chat tab banner. */
public fun parseRoomKey(text: String): RoomKey? {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return null
    val fromLink = when (val result = InviteLink.parse(trimmed)) {
        is InviteResult.Ok -> result.link.key
        else -> null
    }
    if (fromLink != null) return fromLink
    val fragment = trimmed.substringAfter("#k=", missingDelimiterValue = "")
    if (fragment.isNotEmpty()) return RoomKey.fromBase64Url(fragment.substringBefore('&'))
    if (trimmed.startsWith("k=")) return RoomKey.fromBase64Url(trimmed.removePrefix("k="))
    return RoomKey.fromBase64Url(trimmed)
}

/** True when [text] has a `#k=` fragment but the key in it is not usable. */
public fun hasInvalidInviteKey(text: String): Boolean =
    text.contains("#k=") && Base64Url.decode(text.substringAfter("#k=").substringBefore('&'))?.size != RoomKey.SIZE
