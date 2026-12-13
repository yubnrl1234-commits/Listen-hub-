package dev.listenhub.client.session

import dev.listenhub.client.clock.LatencyLevel
import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.HubApi
import dev.listenhub.client.net.HubSocket
import dev.listenhub.client.net.HubSocketFactory
import dev.listenhub.client.net.InMemoryKeyStore
import dev.listenhub.client.net.InviteLink
import dev.listenhub.client.net.InviteResult
import dev.listenhub.client.net.OkHttpHubSocketFactory
import dev.listenhub.client.net.ServerAddress
import java.io.File
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.Tag

/**
 * Runs against the real Node hub from `dist/adapters/node/server.js`.
 *
 * It is tagged `integration` and skips with a clear message when the hub build
 * output is missing, so a machine that only builds the client still passes.
 */
@Tag("integration")
class IntegrationTest {
    @Test
    fun `two sessions keep the clock and the playhead close`() = runBlocking {
        val root = File("..").canonicalFile
        val server = File(root, "dist/adapters/node/server.js")
        assumeTrue(
            server.isFile,
            "hub build output missing at ${server.path}; run `npm ci && npm run build` in the repository root",
        )

        val port = ServerSocket(0).use { it.localPort }
        val process = ProcessBuilder("node", server.path)
            .directory(root)
            .redirectErrorStream(true)
            .apply {
                environment()["PORT"] = port.toString()
                environment()["JAM_CREATE_RATE_PER_MINUTE"] = "100"
                environment()["JAM_MAX_PARTIES"] = "10"
            }
            .start()

        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            awaitHealth(port)
            val address = ServerAddress.parse("http://127.0.0.1:$port")
            val hostFactory = RecordingSocketFactory(OkHttpHubSocketFactory())
            val guestFactory = RecordingSocketFactory(OkHttpHubSocketFactory())
            val api = HubApi()
            val host = PartySession(scope, api, hostFactory)
            val guest = PartySession(scope, api, guestFactory)

            assertIs<ApiResult.Success<*>>(host.create(address, "Alice", deviceId = "clock_d_a"))
            assertIs<ApiResult.Success<*>>(guest.join(address, host.partyCode, "Bob", deviceId = "clock_d_b"))

            await(15_000) { host.clockSynced.value && guest.clockSynced.value }
            val latency = assertNotNull(guest.latencyMs.value)
            assertTrue(latency < 1_000, "latency was $latency ms")
            assertTrue(guest.latencyLevel.value != LatencyLevel.Disconnected)

            host.play()
            await(10_000) { guest.playback.value?.isPlaying == true }

            delay(2_000)
            val hostPosition = assertNotNull(host.playheadPositionMs())
            val guestPosition = assertNotNull(guest.playheadPositionMs())
            val difference = abs(hostPosition - guestPosition)
            assertTrue(difference <= 400, "playheads differ by $difference ms")

            val before = guestFactory.current
            assertNotNull(before)
            before.socket.close(1001, "test drop")
            await(20_000) {
                val current = guestFactory.current
                current != null && current !== before && current.pingCount() > 0
            }
            assertIs<ConnectionState.Connected>(guest.connection.value)
            assertTrue(guest.latencyMs.value != null)
            assertEquals(true, host.clockSynced.value)
        } finally {
            scope.cancel()
            process.destroy()
        }
    }

    @Test
    fun `a silent dead socket is found on foreground and the session recovers`() = runBlocking {
        val root = File("..").canonicalFile
        val server = File(root, "dist/adapters/node/server.js")
        assumeTrue(
            server.isFile,
            "hub build output missing at ${server.path}; run `npm ci && npm run build` in the repository root",
        )

        val port = ServerSocket(0).use { it.localPort }
        val process = ProcessBuilder("node", server.path)
            .directory(root)
            .redirectErrorStream(true)
            .apply {
                environment()["PORT"] = port.toString()
                environment()["JAM_CREATE_RATE_PER_MINUTE"] = "100"
                environment()["JAM_MAX_PARTIES"] = "10"
            }
            .start()

        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            awaitHealth(port)
            val address = ServerAddress.parse("http://127.0.0.1:$port")
            val factory = MutingSocketFactory(OkHttpHubSocketFactory())
            val session = PartySession(scope, HubApi(), factory, verificationTimeoutMs = 1_000)

            assertIs<ApiResult.Success<*>>(session.create(address, "Alice", deviceId = "resume_d_a"))
            await(15_000) { session.connection.value is ConnectionState.Connected }

            // The hub stops answering on this socket, with no close frame.
            val before = assertNotNull(factory.current)
            before.mute = true
            session.onForeground()

            await(15_000) {
                val current = factory.current
                current != null && current !== before && session.connection.value is ConnectionState.Connected
            }
            assertIs<ConnectionState.Connected>(session.connection.value)
            assertTrue(session.latencyMs.value != null)
        } finally {
            scope.cancel()
            process.destroy()
        }
    }

    /**
     * Two devices chat through the real hub with a room key that never leaves
     * the devices, a third device joins with the code only, and every frame the
     * hub relayed is checked for plaintext.
     */
    @Test
    fun `encrypted chat reaches every member and carries no plaintext on the wire`() = runBlocking {
        val root = File("..").canonicalFile
        val server = File(root, "dist/adapters/node/server.js")
        assumeTrue(
            server.isFile,
            "hub build output missing at ${server.path}; run `npm ci && npm run build` in the repository root",
        )

        val port = ServerSocket(0).use { it.localPort }
        val process = ProcessBuilder("node", server.path)
            .directory(root)
            .redirectErrorStream(true)
            .apply {
                environment()["PORT"] = port.toString()
                environment()["JAM_CREATE_RATE_PER_MINUTE"] = "100"
                environment()["JAM_MAX_PARTIES"] = "10"
                environment()["JAM_CHAT_E2EE_ENABLED"] = "true"
                environment()["JAM_CHAT_PLAINTEXT_ALLOWED"] = "true"
                environment()["JAM_CHAT_RATE_COUNT"] = "100"
            }
            .start()

        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            awaitHealth(port)
            val address = ServerAddress.parse("http://127.0.0.1:$port")
            val api = HubApi()

            val hostStore = InMemoryKeyStore()
            val hostFactory = RecordingSocketFactory(OkHttpHubSocketFactory())
            val host = PartySession(scope, api, hostFactory, keyStore = hostStore)
            assertIs<ApiResult.Success<*>>(host.create(address, "Alice", deviceId = "e2ee_d_a"))
            await(15_000) { host.connection.value is ConnectionState.Connected }
            assertEquals(RoomKeyState.HasKey, host.roomKeyState.value)
            val invite = assertNotNull(host.inviteLink())
            val link = assertIs<InviteResult.Ok>(InviteLink.parse(invite.build())).link
            assertEquals(host.partyCode, link.code)
            val key = assertNotNull(link.key)

            val guestStore = InMemoryKeyStore()
            guestStore.put(address, link.code, key)
            val guestFactory = RecordingSocketFactory(OkHttpHubSocketFactory())
            val guest = PartySession(scope, api, guestFactory, keyStore = guestStore)
            assertIs<ApiResult.Success<*>>(guest.join(address, link.code, "Bob", deviceId = "e2ee_d_b"))
            await(15_000) {
                host.connection.value is ConnectionState.Connected &&
                    guest.connection.value is ConnectionState.Connected &&
                    "chat-e2ee" in host.features.value && "chat-e2ee" in guest.features.value
            }

            val secret = "secret message from Alice"
            assertEquals(ChatResult.Sent, host.sendChat(secret))
            await(10_000) { host.chat.value.any { it.text == secret } && guest.chat.value.any { it.text == secret } }
            assertEquals(ChatKind.Encrypted, guest.chat.value.first { it.text == secret }.kind)

            // A third device joins with the code only: the hub cannot help it read anything.
            val thirdFactory = RecordingSocketFactory(OkHttpHubSocketFactory())
            val third = PartySession(scope, api, thirdFactory, keyStore = InMemoryKeyStore())
            assertIs<ApiResult.Success<*>>(third.join(address, link.code, "Carol", deviceId = "e2ee_d_c"))
            await(15_000) { third.connection.value is ConnectionState.Connected }

            val second = "second secret from Alice"
            assertEquals(ChatResult.Sent, host.sendChat(second))
            await(10_000) { third.chat.value.any { it.atMs > 0 } }
            val waiting = third.chat.value.last()
            assertNull(waiting.text)
            assertEquals(ChatKind.Unreadable(UnreadableReason.NoKey), waiting.kind)

            third.setKey(key)
            await(10_000) { third.chat.value.any { it.text == second } }
            assertEquals(ChatKind.Encrypted, third.chat.value.first { it.text == second }.kind)

            // The hub relayed the frames unchanged: enc 1 everywhere, no plaintext.
            val received = guestFactory.current!!.received + thirdFactory.current!!.received + hostFactory.current!!.received
            assertTrue(received.any { it.contains("\"enc\":1") }, "no encrypted frame was relayed")
            assertTrue(received.none { it.contains(secret) || it.contains(second) }, "a plaintext frame reached the wire")
            assertTrue(received.filter { it.contains("\"type\":\"chat\"") }.all { it.contains("\"enc\":1") })
        } finally {
            scope.cancel()
            process.destroy()
        }
    }

    private suspend fun await(timeoutMs: Long, check: () -> Boolean) {
        withTimeout(timeoutMs) {
            while (!check()) delay(25)
        }
    }

    private fun awaitHealth(port: Int) {
        val deadline = System.currentTimeMillis() + 20_000
        while (System.currentTimeMillis() < deadline) {
            try {
                val connection = URL("http://127.0.0.1:$port/healthz").openConnection() as HttpURLConnection
                connection.connectTimeout = 500
                connection.readTimeout = 500
                if (connection.responseCode == 200) return
            } catch (_: Exception) {
                // not listening yet
            }
            Thread.sleep(100)
        }
        error("the hub did not answer /healthz on port $port")
    }

    private class RecordingSocketFactory(private val inner: HubSocketFactory) : HubSocketFactory {
        @Volatile var current: RecordingSocket? = null

        override fun create(): HubSocket = RecordingSocket(inner.create()).also { current = it }
    }

    /** Wraps a socket and can drop every inbound frame, so the peer looks silently dead. */
    private class MutingSocketFactory(private val inner: HubSocketFactory) : HubSocketFactory {
        @Volatile var current: MutingSocket? = null

        override fun create(): HubSocket = MutingSocket(inner.create()).also { current = it }
    }

    private class MutingSocket(private val socket: HubSocket) : HubSocket {
        @Volatile var mute: Boolean = false

        override fun connect(url: String, token: String, listener: HubSocket.Listener) =
            socket.connect(
                url,
                token,
                object : HubSocket.Listener {
                    override fun onOpen() = listener.onOpen()
                    override fun onMessage(text: String) {
                        if (!mute) listener.onMessage(text)
                    }
                    override fun onClosed(code: Int, reason: String) {
                        if (!mute) listener.onClosed(code, reason)
                    }
                    override fun onFailure(cause: Throwable) {
                        if (!mute) listener.onFailure(cause)
                    }
                },
            )

        override fun send(text: String): Boolean = socket.send(text)

        override fun close(code: Int, reason: String) = socket.close(code, reason)
    }

    private class RecordingSocket(val socket: HubSocket) : HubSocket {
        private val frames = CopyOnWriteArrayList<String>()

        /** Every text frame the hub sent on this socket. */
        val received = CopyOnWriteArrayList<String>()

        override fun connect(url: String, token: String, listener: HubSocket.Listener) =
            socket.connect(
                url,
                token,
                object : HubSocket.Listener {
                    override fun onOpen() = listener.onOpen()
                    override fun onMessage(text: String) {
                        received += text
                        listener.onMessage(text)
                    }
                    override fun onClosed(code: Int, reason: String) = listener.onClosed(code, reason)
                    override fun onFailure(cause: Throwable) = listener.onFailure(cause)
                },
            )

        override fun send(text: String): Boolean = socket.send(text).also { if (it) frames += text }

        override fun close(code: Int, reason: String) = socket.close(code, reason)

        fun pingCount(): Int = frames.count { it.contains("\"type\":\"ping\"") }
    }
}
