package dev.listenhub.client.pool

import dev.listenhub.client.net.HubApi
import dev.listenhub.client.net.HubSocketFactory
import dev.listenhub.client.net.InMemoryKeyStore
import dev.listenhub.client.net.KeyStore
import dev.listenhub.client.net.OkHttpHubSocketFactory
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.protocol.CreateResponse
import dev.listenhub.client.protocol.IdentityRequest
import java.util.UUID
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

/** Why one server was not used to create a party. */
public data class ServerFailure(
    public val entry: ServerEntry,
    public val reason: String,
)

/** The result of [ServerPool.createParty]. */
public sealed interface PoolCreateResult {
    /** A party exists and the session is connected to it on [entry]. */
    public data class Created(
        public val session: dev.listenhub.client.session.PartySession,
        public val entry: ServerEntry,
        public val attemptedServers: List<ServerEntry>,
    ) : PoolCreateResult

    /** The server answered a client error. Another server would answer the same, so there is no fallback. */
    public data class ClientError(
        public val entry: ServerEntry,
        public val error: dev.listenhub.client.net.ApiResult.ApiError,
    ) : PoolCreateResult

    /** Every enabled server that was tried failed. */
    public data class AllServersFailed(
        public val reasons: List<ServerFailure>,
    ) : PoolCreateResult
}

/**
 * Keeps a list of servers that speak the same wire protocol, measures them and
 * creates parties on the best one with automatic fallback.
 *
 * A room lives on exactly one server, so fallback applies to room creation
 * only. Joining always uses the address from the invite.
 *
 * The pool stores nothing itself: the app supplies a [ServerListStore]. No
 * polling runs until someone calls [refresh] or [startAutoRefresh].
 */
public class ServerPool(
    private val scope: CoroutineScope,
    private val store: ServerListStore,
    private val api: HubApi,
    httpClient: OkHttpClient = OkHttpClient(),
    private val timeSource: TimeSource = TimeSource.Monotonic,
    private val options: PoolOptions = PoolOptions(),
    private val socketFactory: HubSocketFactory = OkHttpHubSocketFactory(),
    private val probe: HealthProbe = OkHttpHealthProbe(httpClient, timeSource, options),
    /** Keeps the room key of a new encrypted party. The app supplies a persistent store. */
    private val keyStore: KeyStore = InMemoryKeyStore(),
) {
    private val startMark: TimeMark = timeSource.markNow()
    private val lock = Any()

    private var entries: List<ServerEntry> = store.load()

    private val _servers = MutableStateFlow<List<PoolServer>>(emptyList())
    public val servers: StateFlow<List<PoolServer>> = _servers.asStateFlow()

    private val _best = MutableStateFlow<ServerEntry?>(null)
    public val best: StateFlow<ServerEntry?> = _best.asStateFlow()

    private var statuses: MutableMap<String, ServerStatus> = mutableMapOf()
    private var failures: MutableMap<String, Int> = mutableMapOf()
    private var lastProbeAtMs: Long? = null
    private var previousBestKey: String? = null
    private var autoJob: Job? = null

    init {
        publish()
    }

    /** Probes every enabled server in parallel and updates the flows. */
    public suspend fun refresh() {
        val now = nowMs()
        val targets = synchronized(lock) {
            lastProbeAtMs = now
            entries.filter { it.enabled }
        }
        targets.forEach { entry ->
            if (!isSkipped(entry, now)) setStatus(entry, ServerStatus.Checking)
        }
        publish()
        coroutineScope {
            targets.map { entry ->
                async {
                    entry to if (isSkipped(entry, now)) null else probe.probe(entry.address, options.probeTimeoutMs)
                }
            }.awaitAll().forEach { (entry, result) ->
                if (result != null) applyProbe(entry, result)
            }
        }
        // One publish after all probes, so the selection keeps its hysteresis.
        publish()
    }

    /** Call when the network changes: clears cached results and probes again. */
    public suspend fun invalidate() {
        synchronized(lock) {
            statuses = mutableMapOf()
            failures = mutableMapOf()
            lastProbeAtMs = null
            publish()
        }
        refresh()
    }

    /**
     * Call when the app returns to the foreground.
     *
     * When the last probe results are older than
     * [PoolOptions.foregroundStaleForMs], the cache is cleared and every enabled
     * server is probed again ([invalidate] does both). Fresh results are kept.
     */
    public suspend fun onForeground() {
        val last = synchronized(lock) { lastProbeAtMs }
        if (last != null && nowMs() - last < options.foregroundStaleForMs) return
        invalidate()
    }

    /** Adds a server unless the list already has that address. */
    public fun add(entry: ServerEntry) {
        synchronized(lock) {
            if (entries.any { sameAddress(it.address, entry.address) }) return
            entries = entries + entry
            store.save(entries)
            publish()
        }
    }

    public fun remove(address: ServerAddress) {
        synchronized(lock) {
            if (entries.none { sameAddress(it.address, address) }) return
            entries = entries.filterNot { sameAddress(it.address, address) }
            statuses.remove(keyOf(address))
            failures.remove(keyOf(address))
            store.save(entries)
            publish()
        }
    }

    /** Applies a new preference order. Addresses not listed keep their old order at the end. */
    public fun reorder(order: List<ServerAddress>) {
        synchronized(lock) {
            val byKey = entries.associateBy { keyOf(it.address) }
            val ordered = order.mapNotNull { byKey[keyOf(it)] }.distinctBy { keyOf(it.address) }
            val rest = entries.filterNot { entry -> ordered.any { sameAddress(it.address, entry.address) } }
            val next = ordered + rest
            if (next.map { keyOf(it.address) } == entries.map { keyOf(it.address) }) return
            entries = next
            store.save(entries)
            publish()
        }
    }

    public fun setEnabled(address: ServerAddress, enabled: Boolean) {
        synchronized(lock) {
            if (entries.none { sameAddress(it.address, address) }) return
            entries = entries.map { if (sameAddress(it.address, address)) it.copy(enabled = enabled) else it }
            store.save(entries)
            publish()
        }
    }

    /** Starts an optional periodic refresh. Off by default. */
    public fun startAutoRefresh(intervalMs: Long = options.autoRefreshIntervalMs) {
        if (autoJob?.isActive == true) return
        autoJob = scope.launch {
            while (isActive) {
                delay(intervalMs)
                refresh()
            }
        }
    }

    public fun stopAutoRefresh() {
        autoJob?.cancel()
        autoJob = null
    }

    /**
     * Creates a party on the best server, with fallback.
     *
     * A network failure, a timeout, an HTTP 5xx or a non-protocol response marks
     * the server down and moves to the next one. A client error that the spec
     * defines (validation, rate limit, and so on) is returned unchanged.
     */
    public suspend fun createParty(
        displayName: String,
        userId: String = displayName,
        deviceId: String = newDeviceId(),
        avatarUrl: String? = null,
        maxMembers: Int? = null,
        autoplayEnabled: Boolean? = null,
        /** True only when the user asked for plain chat: the party then gets no room key. */
        plainChat: Boolean = false,
    ): PoolCreateResult {
        synchronized(lock) {
            if (entries.none { it.enabled }) return PoolCreateResult.AllServersFailed(emptyList())
        }
        ensureFresh()
        val identity = IdentityRequest(userId, deviceId, displayName, avatarUrl, maxMembers, autoplayEnabled)
        val attempted = mutableListOf<ServerEntry>()
        val reasons = mutableListOf<ServerFailure>()
        val tried = mutableSetOf<String>()

        while (attempted.size < options.maxCreateAttempts) {
            val entry = nextCandidate(tried) ?: break
            tried += keyOf(entry.address)
            attempted += entry
            when (val result = api.create(entry.address, identity)) {
                is dev.listenhub.client.net.ApiResult.Success -> {
                    val session = dev.listenhub.client.session.PartySession(
                        scope = scope,
                        api = api,
                        socketFactory = socketFactory,
                        timeSource = timeSource,
                        keyStore = keyStore,
                    )
                    when (val adopted = session.adoptCreated(entry.address, identity, result.value, plainChat)) {
                        is dev.listenhub.client.net.ApiResult.Success ->
                            return PoolCreateResult.Created(adopted.value, entry, attempted)
                        is dev.listenhub.client.net.ApiResult.ApiError ->
                            return PoolCreateResult.ClientError(entry, adopted)
                        is dev.listenhub.client.net.ApiResult.NetworkFailure -> {
                            markCreateFailure(entry, "create failed: network")
                            reasons += ServerFailure(entry, "create failed: network")
                        }
                    }
                }
                is dev.listenhub.client.net.ApiResult.ApiError -> {
                    if (result.status in 400..499) {
                        return PoolCreateResult.ClientError(entry, result)
                    }
                    val reason = "create failed: ${result.code}"
                    // A full hub is reachable, so it is not marked down. The pool
                    // keeps it Full for a while and tries the next server.
                    if (result.status == 503 && (result.code == "server_full" || result.code == "code_exhausted")) {
                        markFull(entry)
                    } else {
                        markCreateFailure(entry, reason)
                    }
                    reasons += ServerFailure(entry, reason)
                }
                is dev.listenhub.client.net.ApiResult.NetworkFailure -> {
                    val reason = "create failed: network"
                    markCreateFailure(entry, reason)
                    reasons += ServerFailure(entry, reason)
                }
            }
        }
        return PoolCreateResult.AllServersFailed(reasons)
    }

    /** True when the pool has probed all enabled servers recently. */
    public fun hasFreshResults(): Boolean {
        val last = synchronized(lock) { lastProbeAtMs } ?: return false
        return nowMs() - last < options.freshForMs
    }

    /**
     * Fast path: when the results are fresh, probe only the preferred server
     * with the short budget. Otherwise probe everything.
     */
    private suspend fun ensureFresh() {
        if (!hasFreshResults()) {
            refresh()
            return
        }
        val now = nowMs()
        val preferred = synchronized(lock) { entries.firstOrNull { it.enabled && !it.skipped(now) } } ?: return
        applyProbe(preferred, probe.probe(preferred.address, options.fastProbeTimeoutMs))
        publish()
    }

    private fun nextCandidate(tried: Set<String>): ServerEntry? = synchronized(lock) {
        val now = nowMs()
        val bestKey = _best.value?.let { keyOf(it.address) }
        entries
            .filter { it.enabled && keyOf(it.address) !in tried && !it.skipped(now) }
            .sortedWith(
                compareBy<ServerEntry>(
                    // A Full server is a last resort: every other server comes first.
                    { if (effective(statusOf(it), now) is ServerStatus.Full) 1 else 0 },
                    { if (keyOf(it.address) == bestKey) 0 else 1 },
                    { if (latencyOf(statusOf(it), now) != null) 0 else 1 },
                    { latencyOf(statusOf(it), now) ?: Long.MAX_VALUE },
                    { entries.indexOf(it) },
                ),
            )
            .firstOrNull()
    }

    private fun applyProbe(entry: ServerEntry, result: ProbeResult) {
        synchronized(lock) {
            val at = nowMs()
            when (result) {
                is ProbeResult.Up -> {
                    failures.remove(keyOf(entry.address))
                    val ratio = result.load?.ratio
                    statuses[keyOf(entry.address)] = if (ratio != null && ratio >= options.softRatio) {
                        // Reachable but near capacity: still counted as up for a join.
                        ServerStatus.Full(result.latencyMs, at, ratio, Long.MAX_VALUE)
                    } else {
                        ServerStatus.Up(result.latencyMs, at, ratio)
                    }
                }
                is ProbeResult.Down -> recordFailure(entry, result.reason, at)
            }
        }
    }

    /** Marks a reachable server Full after a `server_full` or `code_exhausted` create answer. */
    private fun markFull(entry: ServerEntry) {
        synchronized(lock) {
            val now = nowMs()
            val key = keyOf(entry.address)
            val previous = effective(statuses[key] ?: ServerStatus.Unknown, now)
            val latency = when (previous) {
                is ServerStatus.Up -> previous.latencyMs
                is ServerStatus.Full -> previous.latencyMs
                else -> 0L
            }
            statuses[key] = ServerStatus.Full(latency, now, previous.loadShare, now + options.fullForMs)
            failures.remove(key)
            publish()
        }
    }

    private fun markCreateFailure(entry: ServerEntry, reason: String) {
        synchronized(lock) {
            recordFailure(entry, reason, nowMs())
            publish()
        }
    }

    private fun recordFailure(entry: ServerEntry, reason: String, at: Long) {
        val key = keyOf(entry.address)
        val count = (failures[key] ?: 0) + 1
        failures[key] = count
        val skipUntil = if (count >= options.skipAfterFailures) at + options.skipForMs else at
        statuses[key] = ServerStatus.Down(reason, at, skipUntil)
    }

    private fun setStatus(entry: ServerEntry, status: ServerStatus) {
        synchronized(lock) { statuses[keyOf(entry.address)] = status }
    }

    private fun isSkipped(entry: ServerEntry, nowMs: Long): Boolean =
        synchronized(lock) { (statuses[keyOf(entry.address)] ?: ServerStatus.Unknown).isSkipped(nowMs) }

    private fun ServerEntry.skipped(nowMs: Long): Boolean =
        (statuses[keyOf(address)] ?: ServerStatus.Unknown).isSkipped(nowMs)

    private fun publish() {
        synchronized(lock) {
            val now = nowMs()
            val list = entries
            _servers.value = list.map { entry ->
                val status = effective(statusOf(entry), now)
                PoolServer(entry, status, stale = isStale(status, now))
            }
            val chosen = chooseBest(list, now)
            _best.value = chosen
            // A checking or down moment must not forget the previous best.
            if (chosen != null) previousBestKey = keyOf(chosen.address)
        }
    }

    private fun chooseBest(list: List<ServerEntry>, now: Long): ServerEntry? {
        val enabled = list.filter { it.enabled }
        if (enabled.isEmpty()) return null
        // Full counts as reachable, so it can be the best server and still be
        // skipped by createParty.
        val up = enabled
            .filter { !it.skipped(now) }
            .mapNotNull { entry -> latencyOf(statusOf(entry), now)?.let { entry to it } }
        if (up.isEmpty()) return null

        val fastest = up.minWithOrNull(compareBy({ it.second }, { list.indexOf(it.first) })) ?: return null
        var chosen = fastest.first
        val preferred = enabled.first()
        val preferredLatency = up.firstOrNull { sameAddress(it.first.address, preferred.address) }?.second
        if (preferredLatency != null && !sameAddress(chosen.address, preferred.address) &&
            fastest.second + options.switchMarginMs >= preferredLatency
        ) {
            chosen = preferred
        }

        val previous = previousBestKey?.let { key -> up.firstOrNull { keyOf(it.first.address) == key }?.first }
        if (previous != null && !sameAddress(previous.address, chosen.address)) {
            val previousLatency = up.first { sameAddress(it.first.address, previous.address) }.second
            val chosenLatency = up.first { sameAddress(it.first.address, chosen.address) }.second
            if (chosenLatency + options.switchMarginMs >= previousLatency) chosen = previous
        }
        return chosen
    }

    private fun nowMs(): Long = startMark.elapsedNow().inWholeMilliseconds

    /** The status in effect now: a timed Full mark falls back to Up when it ends. */
    private fun effective(status: ServerStatus, now: Long): ServerStatus =
        if (status is ServerStatus.Full && status.fullUntilMs != Long.MAX_VALUE && now >= status.fullUntilMs) {
            ServerStatus.Up(status.latencyMs, status.checkedAtMs, status.ratio)
        } else {
            status
        }

    private fun statusOf(entry: ServerEntry): ServerStatus =
        statuses[keyOf(entry.address)] ?: ServerStatus.Unknown

    private fun latencyOf(status: ServerStatus, now: Long): Long? = when (val current = effective(status, now)) {
        is ServerStatus.Up -> current.latencyMs
        is ServerStatus.Full -> current.latencyMs
        else -> null
    }

    /** True when the last result for [status] is older than the fresh window. */
    private fun isStale(status: ServerStatus, now: Long): Boolean {
        val checkedAt = when (status) {
            is ServerStatus.Up -> status.checkedAtMs
            is ServerStatus.Full -> status.checkedAtMs
            is ServerStatus.Down -> status.checkedAtMs
            else -> return false
        }
        return now - checkedAt > options.freshForMs
    }

    private fun keyOf(address: ServerAddress): String = address.httpBaseUrl

    private fun sameAddress(a: ServerAddress, b: ServerAddress): Boolean = keyOf(a) == keyOf(b)

    private fun newDeviceId(): String = UUID.randomUUID().toString()
}
