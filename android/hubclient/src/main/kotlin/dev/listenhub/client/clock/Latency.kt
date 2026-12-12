package dev.listenhub.client.clock

/** How good the current round-trip time is for a UI badge. */
public enum class LatencyLevel {
    /** No socket, or no measurement yet. */
    Disconnected,
    Good,
    Fair,
    Poor,
}

/** `Good` is under [GOOD_MS], `Fair` up to and including [FAIR_MS], `Poor` above it. */
public const val LATENCY_GOOD_MS: Long = 100
public const val LATENCY_FAIR_MS: Long = 250

/** The level for one measurement, or `Disconnected` when there is no measurement. */
public fun levelFor(latencyMs: Long?, connected: Boolean): LatencyLevel = when {
    !connected || latencyMs == null -> LatencyLevel.Disconnected
    latencyMs < LATENCY_GOOD_MS -> LatencyLevel.Good
    latencyMs <= LATENCY_FAIR_MS -> LatencyLevel.Fair
    else -> LatencyLevel.Poor
}

/** The median of the given values; the lower middle value for an even count. */
internal fun medianOf(values: List<Long>): Long? {
    if (values.isEmpty()) return null
    val sorted = values.sorted()
    return sorted[(sorted.size - 1) / 2]
}
