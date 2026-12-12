package dev.listenhub.client.clock

import kotlin.time.TimeSource

/**
 * Estimates the offset between the local monotonic clock and the server clock
 * from ping/pong round trips, as docs/PROTOCOL.md §6 and §8 describe them.
 *
 * For each pong the offset sample is `serverMs - (sentLocalMs + rtt / 2)`,
 * where `rtt = receivedLocalMs - sentLocalMs`. The ping frame carries the
 * local send time in `clientMs`, and the server echoes it unchanged.
 *
 * The best sample is the one with the lowest round-trip time. A light
 * exponential average (weight [SMOOTHING]) keeps one outlier from jumping the
 * offset. The last [MAX_SAMPLES] samples are kept; the last [MAX_RTT_SAMPLES]
 * round-trip times feed the latency median.
 *
 * Before the first pong the server clock from the welcome frame is used when it
 * is available; [isSynced] stays false until the first sample.
 */
public class ClockSync(public val timeSource: TimeSource = TimeSource.Monotonic) {
    private val mark = timeSource.markNow()

    private data class Sample(val roundTripMs: Long, val offsetMs: Long)

    private val samples = ArrayDeque<Sample>()
    private val roundTrips = ArrayDeque<Long>()
    private var referenceOffsetMs: Long? = null
    private var smoothedOffsetMs: Double? = null

    /** Local monotonic milliseconds since this object was created. */
    public fun nowMs(): Long = mark.elapsedNow().inWholeMilliseconds

    /** True once at least one pong has been seen. */
    public val isSynced: Boolean get() = samples.isNotEmpty()

    /** The current offset estimate, or null before a welcome reference or a pong. */
    public val offsetMs: Long? get() = smoothedOffsetMs?.toLong() ?: referenceOffsetMs

    /** The round-trip time of the best sample, or null before the first pong. */
    public val roundTripMs: Long? get() = samples.minByOrNull { it.roundTripMs }?.roundTripMs

    /** The median of the last [MAX_RTT_SAMPLES] round-trip times, or null. */
    public val latencyMs: Long? get() = medianOf(roundTrips.toList())

    /** The number of offset samples kept, never more than [MAX_SAMPLES]. */
    public val sampleCount: Int get() = samples.size

    /** The server clock now, or null when nothing is known yet. */
    public fun serverNowMs(): Long? = offsetMs?.let { nowMs() + it }

    /** The welcome frame is the first rough estimate. */
    public fun onWelcome(serverMs: Long) {
        if (smoothedOffsetMs == null) referenceOffsetMs = serverMs - nowMs()
    }

    /** Feed one pong. The echoed `clientMs` is the local send time. */
    public fun onPong(clientMs: Long, serverMs: Long) {
        val receivedAt = nowMs()
        val roundTrip = (receivedAt - clientMs).coerceAtLeast(0)
        val offset = serverMs - (clientMs + roundTrip / 2)
        samples.addLast(Sample(roundTrip, offset))
        while (samples.size > MAX_SAMPLES) samples.removeFirst()
        roundTrips.addLast(roundTrip)
        while (roundTrips.size > MAX_RTT_SAMPLES) roundTrips.removeFirst()

        val best = samples.minByOrNull { it.roundTripMs }?.offsetMs ?: return
        val previous = smoothedOffsetMs
        smoothedOffsetMs = if (previous == null) {
            best.toDouble()
        } else {
            previous + SMOOTHING * (best - previous)
        }
    }

    /** Drops every sample, for a reconnect where the path may have changed. */
    public fun reset() {
        samples.clear()
        roundTrips.clear()
        referenceOffsetMs = null
        smoothedOffsetMs = null
    }

    public companion object {
        public const val MAX_SAMPLES: Int = 8
        public const val MAX_RTT_SAMPLES: Int = 5
        /** Weight of the newest best sample in the exponential average. */
        public const val SMOOTHING: Double = 0.2
    }
}
