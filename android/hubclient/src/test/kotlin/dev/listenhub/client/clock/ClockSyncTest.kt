package dev.listenhub.client.clock

import dev.listenhub.client.session.FakeTimeSource
import kotlin.math.abs
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ClockSyncTest {
    @Test
    fun `before the first sample only the welcome value is known`() {
        val time = FakeTimeSource()
        val sync = ClockSync(time)
        assertNull(sync.serverNowMs())
        assertFalse(sync.isSynced)
        assertNull(sync.latencyMs)

        sync.onWelcome(5_000)
        assertEquals(5_000L, sync.serverNowMs() ?: -1L)
        assertEquals(5_000L, sync.offsetMs ?: -1L)
        assertFalse(sync.isSynced)
        assertEquals(0, sync.sampleCount)
    }

    @Test
    fun `a 5 s skew lands within 40 ms with jitter and spikes`() {
        val time = FakeTimeSource()
        val sync = ClockSync(time)
        sync.onWelcome(5_000)
        val random = Random(7)
        var local = 0L

        repeat(8) { index ->
            val rtt = if (index == 5) 900 else 20 + random.nextInt(181)
            val oneWay = rtt / 2
            time.advanceBy(rtt.toLong())
            val serverMs = local + 5_000 + oneWay + random.nextInt(-5, 6)
            sync.onPong(local, serverMs)
            local += rtt + 1_000
            time.advanceBy(1_000)
        }

        assertTrue(sync.isSynced)
        val offset = sync.offsetMs!!
        assertTrue(abs(offset - 5_000) <= 40, "offset was $offset")
        assertEquals(8, sync.sampleCount)
        val expectedNow = sync.nowMs() + offset
        assertEquals(expectedNow, sync.serverNowMs())
    }

    @Test
    fun `an asymmetric spike cannot jump the offset`() {
        val time = FakeTimeSource()
        val sync = ClockSync(time)
        var local = 0L
        repeat(4) {
            time.advanceBy(100)
            sync.onPong(local, local + 5_000 + 50)
            local = sync.nowMs()
        }
        val before = sync.offsetMs!!

        // The reply leg takes 1 000 ms, so this sample is 500 ms wrong.
        time.advanceBy(1_000)
        sync.onPong(local, local + 5_000 + 50)
        val after = sync.offsetMs!!

        assertTrue(abs(after - before) <= 120, "bias moved from $before to $after")
        assertTrue(abs(after - 5_000) <= 120, "offset was $after")
        assertEquals(5, sync.sampleCount)
    }

    @Test
    fun `only the newest 8 samples are kept`() {
        val time = FakeTimeSource()
        val sync = ClockSync(time)
        repeat(12) {
            time.advanceBy(50)
            sync.onPong(sync.nowMs() - 50, sync.nowMs())
        }
        assertEquals(8, sync.sampleCount)
    }

    @Test
    fun `reset clears every sample and the latency`() {
        val time = FakeTimeSource()
        val sync = ClockSync(time)
        sync.onWelcome(5_000)
        time.advanceBy(100)
        sync.onPong(time.let { 0L }, 5_050)
        assertTrue(sync.isSynced)
        assertTrue(sync.latencyMs != null)

        sync.reset()
        assertFalse(sync.isSynced)
        assertNull(sync.latencyMs)
        assertNull(sync.serverNowMs())
        assertEquals(0, sync.sampleCount)
    }

    @Test
    fun `latency is the median of the last 5 round trips`() {
        val time = FakeTimeSource()
        val sync = ClockSync(time)
        val rtts = listOf(10L, 20L, 30L, 900L, 40L)
        var local = 0L
        for (rtt in rtts) {
            time.advanceBy(rtt)
            sync.onPong(local, local + 1_000)
            local = sync.nowMs()
        }
        assertEquals(30L, sync.latencyMs ?: -1L)
        assertEquals(10L, sync.roundTripMs ?: -1L)
    }

    @Test
    fun `a sixth round trip drops the oldest one`() {
        val time = FakeTimeSource()
        val sync = ClockSync(time)
        var local = 0L
        for (rtt in listOf(10L, 20L, 900L, 30L, 40L, 50L)) {
            time.advanceBy(rtt)
            sync.onPong(local, local + 1_000)
            local = sync.nowMs()
        }
        // 20 is gone, so 10 30 40 50 900 stays: median 40.
        assertEquals(40L, sync.latencyMs ?: -1L)
    }

    @Test
    fun `levelFor uses the boundaries`() {
        assertEquals(LatencyLevel.Good, levelFor(99, connected = true))
        assertEquals(LatencyLevel.Fair, levelFor(100, connected = true))
        assertEquals(LatencyLevel.Fair, levelFor(250, connected = true))
        assertEquals(LatencyLevel.Poor, levelFor(251, connected = true))
        assertEquals(LatencyLevel.Disconnected, levelFor(null, connected = true))
        assertEquals(LatencyLevel.Disconnected, levelFor(20, connected = false))
        assertEquals(LATENCY_GOOD_MS, 100L)
        assertEquals(LATENCY_FAIR_MS, 250L)
    }
}
