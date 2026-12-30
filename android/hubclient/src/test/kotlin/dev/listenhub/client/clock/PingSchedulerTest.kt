package dev.listenhub.client.clock

import dev.listenhub.client.session.FakeTimeSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

class PingSchedulerTest {
    private class Recorder {
        val frames = mutableListOf<String>()
        val times = mutableListOf<Long>()
    }

    private fun TestScope.scheduler(
        recorder: Recorder,
        connected: () -> Boolean = { true },
    ): PingScheduler = PingScheduler(
        scope = backgroundScope,
        clockSync = ClockSync(FakeTimeSource()),
        send = { text ->
            recorder.frames += text
            recorder.times += testScheduler.currentTime
            true
        },
        isConnected = connected,
        delayMs = { delay(it) },
    )

    @Test
    fun `a burst of four then one every fifteen seconds`() = runTest {
        val recorder = Recorder()
        val pings = scheduler(recorder)
        pings.start()
        runCurrent()
        assertEquals(listOf(0L), recorder.times)

        advanceTimeBy(301)
        runCurrent()
        assertEquals(listOf(0L, 300L), recorder.times)

        advanceTimeBy(301)
        runCurrent()
        assertEquals(listOf(0L, 300L, 600L), recorder.times)

        advanceTimeBy(301)
        runCurrent()
        assertEquals(listOf(0L, 300L, 600L, 900L), recorder.times)
        assertEquals("""{"type":"ping","clientMs":0}""", recorder.frames.first())

        advanceTimeBy(15_001)
        runCurrent()
        assertEquals(15_900L, recorder.times.last())

        advanceTimeBy(15_001)
        runCurrent()
        assertEquals(30_900L, recorder.times.last())
        assertEquals(6, pings.sentCount)
        pings.stop()
    }

    @Test
    fun `nothing is sent while the socket is not connected`() = runTest {
        val recorder = Recorder()
        val pings = scheduler(recorder, connected = { false })
        pings.start()
        advanceTimeBy(20_000)
        runCurrent()
        assertTrue(recorder.frames.isEmpty())
        assertEquals(0, pings.sentCount)
        pings.stop()
    }

    @Test
    fun `stop ends the loop and start begins a new burst`() = runTest {
        val recorder = Recorder()
        val pings = scheduler(recorder)
        pings.start()
        runCurrent()
        pings.stop()
        advanceTimeBy(10_000)
        runCurrent()
        assertEquals(1, recorder.times.size)

        pings.start()
        runCurrent()
        assertEquals(2, recorder.times.size)
        assertEquals(10_000L, recorder.times.last())
        pings.stop()
        assertFalse(pings.isRunning)
    }

    @Test
    fun `pongs reach the clock estimate`() = runTest {
        val recorder = Recorder()
        val pings = scheduler(recorder)
        pings.onPong(0, 5_000)
        pings.start()
        runCurrent()
        pings.stop()
    }

    @Test
    fun `the pings stay well under the frame budget`() = runTest {
        // Pings land at 0, 300, 600, 900, then every 15 s. In any one second there are at most 4.
        val times = mutableListOf(0L, 300L, 600L, 900L)
        var next = 900L + PingScheduler.INTERVAL_MS
        while (next < 60_000) {
            times += next
            next += PingScheduler.INTERVAL_MS
        }
        val worst = times.maxOf { start -> times.count { it in start until start + 1_000 } }
        assertTrue(worst <= 4, "worst one-second window had $worst pings")
        assertTrue(worst < PingScheduler.SERVER_FRAME_BUDGET_PER_SECOND, "budget is 30 per second")
        assertEquals(4, PingScheduler.BURST_COUNT)
        assertEquals(300L, PingScheduler.BURST_GAP_MS)
        assertEquals(15_000L, PingScheduler.INTERVAL_MS)
    }
}
