package dev.listenhub.client.net

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** A server address the user typed that cannot be used. */
public class InvalidServerAddress(message: String) : IllegalArgumentException(message)

/**
 * A validated hub address, such as `https://hub.example.test` or
 * `http://192.168.1.10:8080/listen`. A trailing slash and an optional path are
 * kept in one normal form, and the WebSocket URL is derived from it.
 */
public data class ServerAddress(public val url: HttpUrl) {
    public val isSecure: Boolean get() = url.isHttps

    /** `http` or `https`. */
    public val scheme: String get() = url.scheme

    /** The host, with the port when it is not the default one. */
    public val authority: String
        get() {
            val defaultPort = if (url.isHttps) 443 else 80
            return if (url.port == defaultPort) url.host else "${url.host}:${url.port}"
        }

    /** The path without a trailing slash, or `""` for the root. */
    public val basePath: String get() = url.encodedPath.trimEnd('/')

    /** Base for REST calls, without a trailing slash, e.g. `https://hub.example.test/app`. */
    public val httpBaseUrl: String get() = "$scheme://$authority$basePath"

    /** Base for WebSocket upgrades, `ws` or `wss` to match the REST scheme. */
    public val webSocketBaseUrl: String get() = "${if (url.isHttps) "wss" else "ws"}://$authority$basePath"

    /** A REST URL for a spec path such as `/api/parties`. */
    public fun restUrl(path: String): String = httpBaseUrl + "/" + path.trimStart('/')

    /** The socket URL for one party, e.g. `wss://hub.example.test/app/ws/parties/ABC123`. */
    public fun webSocketUrl(partyCode: String): String = webSocketBaseUrl + "/ws/parties/" + partyCode

    /** `http`, `https` and their WebSocket forms are accepted. */
    public companion object {
        public fun parse(input: String): ServerAddress {
            val text = input.trim()
            if (text.isEmpty()) throw InvalidServerAddress("Enter a server address, for example https://hub.example.test")
            val scheme = text.substringBefore("://", missingDelimiterValue = "")
            if (scheme.isEmpty()) {
                throw InvalidServerAddress("The server address must start with http:// or https://")
            }
            if (scheme.lowercase() != "http" && scheme.lowercase() != "https") {
                throw InvalidServerAddress("Only http and https server addresses are supported, not $scheme")
            }
            val authority = text.substringAfter("://").substringBefore('/')
            if (authority.isEmpty()) throw InvalidServerAddress("The server address needs a host")
            val url = text.toHttpUrlOrNull()
                ?: throw InvalidServerAddress("The server address is not a valid URL: $text")
            if (url.host.isEmpty()) throw InvalidServerAddress("The server address needs a host")
            if (url.query != null || url.fragment != null) {
                throw InvalidServerAddress("The server address must not have a query or a fragment")
            }
            return ServerAddress(url)
        }
    }
}
