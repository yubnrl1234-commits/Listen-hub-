package dev.listenhub.client.net

import java.io.IOException

/** A [HubSocket] that records what the session sends and lets a test drive the callbacks. */
public class FakeHubSocket : HubSocket {
    private var listener: HubSocket.Listener? = null

    public val sent: MutableList<String> = mutableListOf()
    public var connectedUrl: String? = null
    public var connectedToken: String? = null
    public var closeCall: Pair<Int, String>? = null
    public var isOpen: Boolean = false
        private set

    override fun connect(url: String, token: String, listener: HubSocket.Listener) {
        connectedUrl = url
        connectedToken = token
        this.listener = listener
    }

    override fun send(text: String): Boolean {
        if (!isOpen) return false
        sent += text
        return true
    }

    override fun close(code: Int, reason: String) {
        closeCall = code to reason
        isOpen = false
    }

    /** Simulates the server accepting the upgrade. */
    public fun open() {
        isOpen = true
        listener?.onOpen()
    }

    /** Simulates one text frame from the server. */
    public fun deliver(text: String) {
        listener?.onMessage(text)
    }

    /** Simulates an unexpected drop. */
    public fun drop(cause: Throwable = IOException("connection dropped")) {
        isOpen = false
        listener?.onFailure(cause)
    }

    /** Simulates the server closing the socket. */
    public fun serverClose(code: Int = 1001, reason: String = "going away") {
        isOpen = false
        listener?.onClosed(code, reason)
    }
}

/** Hands out [FakeHubSocket] instances and keeps them in order. */
public class FakeHubSocketFactory : HubSocketFactory {
    public val sockets: MutableList<FakeHubSocket> = mutableListOf()

    public val current: FakeHubSocket get() = sockets.last()

    override fun create(): HubSocket = FakeHubSocket().also { sockets += it }
}
