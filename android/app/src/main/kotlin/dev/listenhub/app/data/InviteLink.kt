package dev.listenhub.app.data

import java.net.URI
import java.net.URLDecoder

/**
 * Reads the invite link of docs/PROTOCOL.md §1:
 * `bitchord://party/<code>?server=<origin>`, and its `intent://` form.
 * Plain codes and addresses are not links, so they return null.
 */
object InviteLink {

    data class Parsed(val code: String, val server: String?)

    fun parse(text: String): Parsed? {
        val trimmed = text.trim()
        val uri = when {
            trimmed.startsWith("$SCHEME://$PARTY/", ignoreCase = true) ->
                runCatching { URI(trimmed) }.getOrNull()
            trimmed.startsWith("intent://", ignoreCase = true) -> {
                val body = trimmed.removePrefix("intent://").substringBefore('#')
                runCatching { URI("$SCHEME://$body") }.getOrNull()
            }
            else -> null
        } ?: return null
        if (!uri.scheme.equals(SCHEME, ignoreCase = true)) return null
        if (!uri.host.equals(PARTY, ignoreCase = true)) return null
        val code = normalizeCode(uri.path.orEmpty().trim('/'))
        if (code.isEmpty()) return null
        val server = queryValue(uri.rawQuery, "server")
        return Parsed(code, server)
    }

    /** §9: trim, upper-case, drop punctuation, map I and L to 1 and O to 0. */
    fun normalizeCode(raw: String): String = raw.trim().uppercase()
        .filter { it.isLetterOrDigit() }
        .map {
            when (it) {
                'I', 'L' -> '1'
                'O' -> '0'
                else -> it
            }
        }
        .joinToString("")

    private fun queryValue(rawQuery: String?, name: String): String? {
        if (rawQuery == null) return null
        return rawQuery.split('&')
            .map { it.split('=', limit = 2) }
            .firstOrNull { it.size == 2 && it[0] == name }
            ?.let { runCatching { URLDecoder.decode(it[1], "UTF-8") }.getOrNull() }
            ?.takeIf { it.isNotBlank() }
    }

    private const val SCHEME = "bitchord"
    private const val PARTY = "party"
}
