package dev.listenhub.client.pool

import dev.listenhub.client.net.ServerAddress
import java.net.ServerSocket
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest

class OkHttpHealthProbeTest {
    private val options = PoolOptions(probeTimeoutMs = 2_000, wakeRetryDelayMs = 400)
    private val probe = OkHttpHealthProbe(options = options)

    @Test
    fun `first timing is discarded and the smaller warm timing is used`() = runTest {
        TestPoolServer.withDelays(400, 120, 40).use { server ->
            val result = assertIs<ProbeResult.Up>(probe.probe(server.address, 2_000))
            assertEquals(3, server.requests.get())
            assertTrue(result.latencyMs < 120, "latency was ${result.latencyMs} ms")
        }
    }

    @Test
    fun `the smaller of the two warm timings is used`() = runTest {
        TestPoolServer.withDelays(10, 300, 30).use { server ->
            val result = assertIs<ProbeResult.Up>(probe.probe(server.address, 2_000))
            assertTrue(result.latencyMs < 200, "latency was ${result.latencyMs} ms")
        }
    }

    @Test
    fun `a body other than the healthy one is down`() = runTest {
        TestPoolServer.wrongBody().use { server ->
            val result = assertIs<ProbeResult.Down>(probe.probe(server.address, 2_000))
            assertTrue(result.reason.contains("health"))
        }
    }

    @Test
    fun `an HTTP 500 is down`() = runTest {
        TestPoolServer.failure().use { server ->
            assertIs<ProbeResult.Down>(probe.probe(server.address, 2_000))
        }
    }

    @Test
    fun `a closed port is down`() = runTest {
        val port = ServerSocket(0).use { it.localPort }
        val address = ServerAddress.parse("http://127.0.0.1:$port")
        assertIs<ProbeResult.Down>(probe.probe(address, 2_000))
    }

    @Test
    fun `a 3 s timeout is down`() = runTest {
        val slow = TestPoolServer { _, exchange ->
            Thread.sleep(6_000)
            exchange.respond(200, """{"ok":true,"serverMs":1}""")
        }
        slow.use {
            val started = System.currentTimeMillis()
            val result = assertIs<ProbeResult.Down>(OkHttpHealthProbe().probe(it.address, PoolOptions.PROBE_TIMEOUT_MS))
            val elapsed = System.currentTimeMillis() - started
            assertTrue(elapsed >= 2_900, "probe gave up after $elapsed ms")
            assertEquals("timed out", result.reason)
        }
    }

    @Test
    fun `a cold server wakes on the retry and the wake-up is not a sample`() = runTest {
        val cold = TestPoolServer { number, exchange ->
            if (number == 1) Thread.sleep(2_000) else delayMs(15)
            exchange.respond(200, """{"ok":true,"serverMs":1}""")
        }
        cold.use {
            val result = assertIs<ProbeResult.Up>(probe.probe(it.address, 300))
            // The timed-out first request, one wake-up, then three timed requests.
            assertEquals(5, cold.requests.get())
            assertTrue(result.latencyMs < 200, "latency was ${result.latencyMs} ms")
        }
    }

    private fun delayMs(ms: Long) = Thread.sleep(ms)
}
