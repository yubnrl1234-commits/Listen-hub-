package dev.listenhub.client.clock

import dev.listenhub.client.protocol.ClientFrame
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/**
 * Sends a burst of [BURST_COUNT] pings [BURST_GAP_MS] apart right after a
 * welcome frame, then one ping every [INTERVAL_MS].
 *
 * The frame rate stays far below `frame_rate_per_second` (30 by default):
 * four frames in 0.9 s, then one every 15 s.
 *
 * Delays come from [delayMs] so a test does not wait. [isConnected] stops the
 * loop from sending while the socket is down; [start] begins a new burst and
 * [stop] ends the loop cleanly, so a reconnect restarts the burst.
 */
public class PingScheduler(
    private val scope: CoroutineScope,
    private val clockSync: ClockSync,
    private val send: (text: String) -> Boolean,
    private val isConnected: () -> Boolean = { true },
    private val delayMs: suspend (Long) -> Unit = { delay(it) },
) {
    private var job: Job? = null

    /** Pings handed to the socket since [start]; a test hook, not a protocol value. */
    public var sentCount: Int = 0
        private set

    public val isRunning: Boolean get() = job?.isActive == true

    public fun start() {
        stop()
        job = scope.launch {
            repeat(BURST_COUNT) {
                sendPing()
                if (it < BURST_COUNT - 1) delayMs(BURST_GAP_MS)
            }
            while (isActive) {
                delayMs(INTERVAL_MS)
                sendPing()
            }
        }
    }

    public fun stop() {
        job?.cancel()
        job = null
    }

    /** Feeds one pong to the clock estimate. */
    public fun onPong(clientMs: Long, serverMs: Long) {
        clockSync.onPong(clientMs, serverMs)
    }

    private fun sendPing() {
        if (!isConnected()) return
        val clientMs = clockSync.nowMs()
        val sent = send(ClientFrame.Ping(JsonPrimitive(clientMs)).encode())
        if (sent) sentCount++
    }

    public companion object {
        public const val BURST_COUNT: Int = 4
        public const val BURST_GAP_MS: Long = 300
        public const val INTERVAL_MS: Long = 15_000
        /** The server's default `frame_rate_per_second`; pings stay well under it. */
        public const val SERVER_FRAME_BUDGET_PER_SECOND: Int = 30
    }
}
