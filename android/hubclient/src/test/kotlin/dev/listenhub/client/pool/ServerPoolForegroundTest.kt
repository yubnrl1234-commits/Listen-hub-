package dev.listenhub.client.pool

import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.session.FakeTimeSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

class ServerPoolForegroundTest {
    private val a = poolEntry("http://a.test", "A")
    private val b = poolEntry("http://b.test", "B")

    @Test
    fun `onForeground probes again only when the results are stale`() = runTest {
        val clock = FakeTimeSource()
        val probe = FakePoolProbe()
        probe.results[a.address.httpBaseUrl] = ProbeResult.Up(10)
        val pool = testPool(
            this,
            listOf(a),
            probe,
            timeSource = clock,
            options = PoolOptions(foregroundStaleForMs = 30_000),
        )
        pool.refresh()
        assertEquals(1, probe.callsFor(a.address))

        clock.advanceBy(20_000)
        pool.onForeground()
        assertEquals(1, probe.callsFor(a.address), "fresh results must not probe again")

        clock.advanceBy(11_000)
        pool.onForeground()
        assertEquals(2, probe.callsFor(a.address), "results older than 30 s must probe again")
    }

    @Test
    fun `a first probe and its wake-up retry report Checking and only then Down`() = runTest {
        val firstAttempt = CompletableDeferred<Unit>()
        val wakeRetry = CompletableDeferred<Unit>()
        val probe = object : HealthProbe {
            var calls = 0
            override suspend fun probe(address: ServerAddress, timeoutMs: Long): ProbeResult {
                calls++
                // One probe call: the first request, then the wake-up retry.
                firstAttempt.await()
                wakeRetry.await()
                return ProbeResult.Down("timed out")
            }
        }
        val pool = testPool(this, listOf(a), probe, timeSource = FakeTimeSource())

        val refresh = launch { pool.refresh() }
        runCurrent()
        assertIs<ServerStatus.Checking>(pool.servers.value.single().status)

        firstAttempt.complete(Unit)
        runCurrent()
        // The first attempt failed silently; the wake-up retry is running.
        assertIs<ServerStatus.Checking>(pool.servers.value.single().status)

        wakeRetry.complete(Unit)
        refresh.join()
        runCurrent()
        val down = assertIs<ServerStatus.Down>(pool.servers.value.single().status)
        assertEquals("timed out", down.reason)
    }

    @Test
    fun `results older than the fresh window are flagged stale and keep their status`() = runTest {
        val clock = FakeTimeSource()
        val probe = FakePoolProbe()
        probe.results[a.address.httpBaseUrl] = ProbeResult.Up(10)
        val pool = testPool(this, listOf(a), probe, timeSource = clock)

        pool.refresh()
        assertFalse(pool.servers.value.single().stale)

        clock.advanceBy(PoolOptions.FRESH_FOR_MS + 1)
        pool.setEnabled(a.address, true)

        val row = pool.servers.value.single()
        assertTrue(row.stale)
        assertIs<ServerStatus.Up>(row.status)
    }

    @Test
    fun `down results also go stale without changing the status`() = runTest {
        val clock = FakeTimeSource()
        val probe = FakePoolProbe()
        probe.results[a.address.httpBaseUrl] = ProbeResult.Down("boom")
        val pool = testPool(this, listOf(a, b), probe, timeSource = clock)

        pool.refresh()
        assertFalse(pool.servers.value.first { it.entry == a }.stale)

        clock.advanceBy(PoolOptions.FRESH_FOR_MS + 1)
        pool.setEnabled(b.address, true)

        val row = pool.servers.value.first { it.entry == a }
        assertTrue(row.stale)
        assertIs<ServerStatus.Down>(row.status)
    }

    @Test
    fun `the fresh window defaults to 60 s and the foreground window to 30 s`() {
        assertEquals(30_000, PoolOptions.FOREGROUND_STALE_FOR_MS)
        assertEquals(30_000, PoolOptions().foregroundStaleForMs)
        assertEquals(60_000, PoolOptions.FRESH_FOR_MS)
    }
}
