package dev.listenhub.client.pool

import dev.listenhub.client.clock.LatencyLevel
import dev.listenhub.client.clock.levelFor

/** What the pool knows about one server right now. */
public sealed interface ServerStatus {
    /** Never probed in this run. */
    public data object Unknown : ServerStatus

    /** A probe is running. */
    public data object Checking : ServerStatus

    /** The health endpoint answered with the spec's healthy body. */
    public data class Up(public val latencyMs: Long, public val checkedAtMs: Long) : ServerStatus

    /**
     * The last probe or create failed. A server is skipped until [skipUntilMs]
     * after two consecutive failures; before that [skipUntilMs] equals
     * [checkedAtMs] and the server is still a candidate.
     */
    public data class Down(
        public val reason: String,
        public val checkedAtMs: Long,
        public val skipUntilMs: Long,
    ) : ServerStatus
}

/** True when [nowMs] is still inside the skip window of a down server. */
public fun ServerStatus.isSkipped(nowMs: Long): Boolean = this is ServerStatus.Down && nowMs < skipUntilMs

/** One server as a settings screen shows it: the entry, its status and a display level. */
public data class PoolServer(
    public val entry: ServerEntry,
    public val status: ServerStatus,
    /** True when the last result is older than [PoolOptions.freshForMs]; the status does not change. */
    public val stale: Boolean = false,
) {
    /** Reuses the clock package's level so a badge looks the same in both places. */
    public val level: LatencyLevel
        get() = when (status) {
            is ServerStatus.Up -> levelFor(status.latencyMs, connected = true)
            else -> levelFor(null, connected = false)
        }
}
