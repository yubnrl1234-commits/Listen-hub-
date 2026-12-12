package dev.listenhub.client.pool

import dev.listenhub.client.clock.LatencyLevel
import dev.listenhub.client.session.FakeTimeSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class ServerPoolSelectionTest {
    private val a = poolEntry("http://a.test", "A")
    private val b = poolEntry("http://b.test", "B")
    private val c = poolEntry("http://c.test", "C")

    private fun up(probe: FakePoolProbe, entry: ServerEntry, latencyMs: Long) {
        probe.results[entry.address.httpBaseUrl] = ProbeResult.Up(latencyMs)
    }

    @Test
    fun `lowest latency wins when another server is faster than the margin`() = runTest {
        val probe = FakePoolProbe()
        up(probe, a, 200)
        up(probe, b, 50)
        val pool = testPool(this, listOf(a, b), probe, timeSource = FakeTimeSource())

        pool.refresh()

        assertEquals(b.address, pool.best.value?.address)
        assertEquals(LatencyLevel.Good, pool.servers.value.first { it.entry == b }.level)
    }

    @Test
    fun `preferred server is kept inside the margin`() = runTest {
        val probe = FakePoolProbe()
        up(probe, a, 100)
        up(probe, b, 60)
        val pool = testPool(this, listOf(a, b), probe, timeSource = FakeTimeSource())

        pool.refresh()

        assertEquals(a.address, pool.best.value?.address)
    }

    @Test
    fun `hysteresis keeps the previous best until a new one wins by the margin`() = runTest {
        val probe = FakePoolProbe()
        up(probe, a, 60)
        up(probe, b, 200)
        val pool = testPool(this, listOf(a, b), probe, timeSource = FakeTimeSource())

        pool.refresh()
        assertEquals(a.address, pool.best.value?.address)

        up(probe, b, 20)
        pool.refresh()
        // B is faster by 40 ms, inside the 50 ms margin, so A stays.
        assertEquals(a.address, pool.best.value?.address)

        up(probe, b, 0)
        pool.refresh()
        // B is now faster by 60 ms.
        assertEquals(b.address, pool.best.value?.address)

        up(probe, a, 10)
        pool.refresh()
        // A is the preferred server but only 10 ms faster than the previous best.
        assertEquals(b.address, pool.best.value?.address)
    }

    @Test
    fun `a disabled server is never probed or used`() = runTest {
        val probe = FakePoolProbe()
        up(probe, a, 300)
        up(probe, b, 1)
        val disabled = b.copy(enabled = false)
        val pool = testPool(this, listOf(a, disabled), probe, timeSource = FakeTimeSource())

        pool.refresh()

        assertEquals(a.address, pool.best.value?.address)
        assertEquals(0, probe.callsFor(b.address))
        assertIs<ServerStatus.Unknown>(pool.servers.value.first { it.entry == disabled }.status)
    }

    @Test
    fun `two failures skip a server for 60 seconds and then it is probed again`() = runTest {
        val clock = FakeTimeSource()
        val probe = FakePoolProbe()
        probe.results[a.address.httpBaseUrl] = ProbeResult.Down("boom")
        up(probe, b, 20)
        val pool = testPool(this, listOf(a, b), probe, timeSource = clock)

        pool.refresh()
        pool.refresh()
        val afterTwo = assertIs<ServerStatus.Down>(pool.servers.value.first { it.entry == a }.status)
        assertEquals(60_000, afterTwo.skipUntilMs - afterTwo.checkedAtMs)
        val calls = probe.callsFor(a.address)

        clock.advanceBy(30_000)
        pool.refresh()
        assertEquals(calls, probe.callsFor(a.address), "a skipped server must not be probed")

        clock.advanceBy(31_000)
        up(probe, a, 5)
        pool.refresh()
        assertEquals(calls + 1, probe.callsFor(a.address))
        assertIs<ServerStatus.Up>(pool.servers.value.first { it.entry == a }.status)
    }

    @Test
    fun `invalidate clears the cache and probes again`() = runTest {
        val probe = FakePoolProbe()
        probe.results[a.address.httpBaseUrl] = ProbeResult.Down("boom")
        up(probe, b, 200)
        val pool = testPool(this, listOf(a, b), probe, timeSource = FakeTimeSource())

        pool.refresh()
        val calls = probe.callsFor(a.address)
        up(probe, a, 5)

        pool.invalidate()

        assertEquals(calls + 1, probe.callsFor(a.address))
        assertIs<ServerStatus.Up>(pool.servers.value.first { it.entry == a }.status)
        assertEquals(a.address, pool.best.value?.address)
    }

    @Test
    fun `no server is best when every enabled server is down`() = runTest {
        val probe = FakePoolProbe()
        probe.fallback = ProbeResult.Down("boom")
        val pool = testPool(this, listOf(a, b, c), probe, timeSource = FakeTimeSource())

        pool.refresh()

        assertNull(pool.best.value)
        assertTrue(pool.servers.value.all { it.status is ServerStatus.Down })
    }
}
