package dev.listenhub.client.pool

/**
 * Every threshold and timeout of the pool, in one place.
 *
 * The values are client policy: docs/PROTOCOL.md defines the health body and
 * the create errors, not how a client chooses between servers.
 */
public data class PoolOptions(
    /** One health request may take this long. */
    public val probeTimeoutMs: Long = PROBE_TIMEOUT_MS,
    /** A fast-path probe of the preferred server, used when the results are fresh. */
    public val fastProbeTimeoutMs: Long = FAST_PROBE_TIMEOUT_MS,
    /** Wait before the wake-up retry of a server that timed out on the first request. */
    public val wakeRetryDelayMs: Long = WAKE_RETRY_DELAY_MS,
    /** Probe results older than this are stale. */
    public val freshForMs: Long = FRESH_FOR_MS,
    /** [ServerPool.onForeground] probes again when the last results are older than this. */
    public val foregroundStaleForMs: Long = FOREGROUND_STALE_FOR_MS,
    /** Consecutive failures before a server is skipped. */
    public val skipAfterFailures: Int = SKIP_AFTER_FAILURES,
    /** How long a server is skipped after [skipAfterFailures] failures. */
    public val skipForMs: Long = SKIP_FOR_MS,
    /** Another server must be faster by more than this to win. */
    public val switchMarginMs: Long = SWITCH_MARGIN_MS,
    /** createParty tries at most this many servers. */
    public val maxCreateAttempts: Int = MAX_CREATE_ATTEMPTS,
    /** A load ratio at or above this marks a server Full for room creation. */
    public val softRatio: Double = SOFT_RATIO,
    /** How long a server stays Full after a `server_full` create answer. */
    public val fullForMs: Long = FULL_FOR_MS,
    /** Default interval of [ServerPool.startAutoRefresh]. Off until called. */
    public val autoRefreshIntervalMs: Long = AUTO_REFRESH_INTERVAL_MS,
) {
    public companion object {
        public const val PROBE_TIMEOUT_MS: Long = 3_000
        public const val FAST_PROBE_TIMEOUT_MS: Long = 1_000
        public const val WAKE_RETRY_DELAY_MS: Long = 3_000
        public const val FRESH_FOR_MS: Long = 60_000
        /** 30 s, injectable through [PoolOptions.foregroundStaleForMs]. */
        public const val FOREGROUND_STALE_FOR_MS: Long = 30_000
        public const val SKIP_AFTER_FAILURES: Int = 2
        public const val SKIP_FOR_MS: Long = 60_000
        public const val SWITCH_MARGIN_MS: Long = 50
        public const val MAX_CREATE_ATTEMPTS: Int = 4
        /** 0.75, the server-side default soft ratio. */
        public const val SOFT_RATIO: Double = 0.75
        /** 60 s, injectable through [PoolOptions.fullForMs]. */
        public const val FULL_FOR_MS: Long = 60_000
        public const val AUTO_REFRESH_INTERVAL_MS: Long = 60_000
    }
}
