package dev.listenhub.client.net

import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/** One WebSocket connection to a party. */
public interface HubSocket {
    public interface Listener {
        public fun onOpen()
        public fun onMessage(text: String)
        public fun onClosed(code: Int, reason: String)
        public fun onFailure(cause: Throwable)
    }

    /** Opens the socket. The token goes in the `Authorization` header, which native clients may set. */
    public fun connect(url: String, token: String, listener: Listener)

    /** Sends one text frame. Returns false when the socket is not open. */
    public fun send(text: String): Boolean

    public fun close(code: Int, reason: String)
}

/** Makes one socket per connection attempt, so a reconnect gets a fresh one. */
public fun interface HubSocketFactory {
    public fun create(): HubSocket
}

/**
 * The OkHttp implementation of [HubSocket].
 *
 * The spec allows the token as a bearer header for native clients, so no token
 * subprotocol is offered. The 20 s ping interval keeps the socket under the
 * server's idle timeout.
 */
public class OkHttpHubSocketFactory(
    private val client: OkHttpClient = defaultClient(),
) : HubSocketFactory {
    override fun create(): HubSocket = OkHttpHubSocket(client)

    public companion object {
        public fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            // The server closes an idle socket after 15 min; a 20 s ping keeps it alive.
            .pingInterval(20, TimeUnit.SECONDS)
            .build()
    }
}

public class OkHttpHubSocket(private val client: OkHttpClient) : HubSocket {
    private var webSocket: WebSocket? = null

    override fun connect(url: String, token: String, listener: HubSocket.Listener) {
        // TODO(android-client-clock): this PR sends no application pings and does
        // not correct the clock offset. The next PR, android-client-clock, adds the
        // ping/pong loop, the offset and drift estimate and latency reporting here.
        val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $token")
            .build()
        webSocket = client.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    listener.onOpen()
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    listener.onMessage(text)
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    listener.onClosed(code, reason)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    listener.onFailure(t)
                }
            },
        )
    }

    override fun send(text: String): Boolean = webSocket?.send(text) ?: false

    override fun close(code: Int, reason: String) {
        webSocket?.close(code, reason)
        webSocket = null
    }
}
