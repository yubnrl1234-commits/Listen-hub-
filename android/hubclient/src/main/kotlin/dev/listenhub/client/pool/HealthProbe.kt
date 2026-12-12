package dev.listenhub.client.pool

import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.protocol.ProtocolJson
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.TimeUnit
import kotlin.time.TimeSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request

/** The outcome of one health probe. */
public sealed interface ProbeResult {
    /** The server answered the spec's healthy body; [latencyMs] is the warm round trip. */
    public data class Up(public val latencyMs: Long) : ProbeResult

    /** The server is not usable: a failure, a timeout, or a body other than the healthy one. */
    public data class Down(public val reason: String) : ProbeResult
}

/** Measures one server through `GET /healthz` (docs/PROTOCOL.md §4). */
public fun interface HealthProbe {
    public suspend fun probe(address: ServerAddress, timeoutMs: Long): ProbeResult
}

/**
 * The OkHttp probe.
 *
 * It sends `GET /healthz` three times in sequence over one connection and
 * discards the first timing, which includes connection setup. The latency is
 * the smaller of the two warm timings. A server that times out on the first
 * request gets one wake-up request after [PoolOptions.wakeRetryDelayMs]; that
 * request is never a latency sample, and the three timed requests follow it.
 */
public class OkHttpHealthProbe(
    private val client: OkHttpClient = OkHttpClient(),
    private val timeSource: TimeSource = TimeSource.Monotonic,
    private val options: PoolOptions = PoolOptions(),
    private val json: Json = ProtocolJson,
) : HealthProbe {
    override suspend fun probe(address: ServerAddress, timeoutMs: Long): ProbeResult = withContext(Dispatchers.IO) {
        val url = address.restUrl("/healthz")
        val timed = client.newBuilder().callTimeout(timeoutMs, TimeUnit.MILLISECONDS).build()
        val first = request(timed, url)
        if (first is Attempt.Failed) return@withContext ProbeResult.Down(first.reason)
        if (first is Attempt.Timeout) {
            delay(options.wakeRetryDelayMs)
            val wake = request(timed, url)
            if (wake !is Attempt.Ok) {
                return@withContext ProbeResult.Down(wake.reason ?: "timed out")
            }
        }
        val collected = mutableListOf<Long>()
        repeat(if (first is Attempt.Ok) 2 else 3) {
            when (val next = request(timed, url)) {
                is Attempt.Ok -> collected += next.elapsedMs
                else -> return@withContext ProbeResult.Down(next.reason ?: "timed out")
            }
        }
        // On the wake-up path the first of the three new timings is the discard.
        val samples = if (first is Attempt.Ok) collected else collected.drop(1)
        if (samples.isEmpty()) ProbeResult.Down("no latency sample") else ProbeResult.Up(samples.min())
    }

    private fun request(client: OkHttpClient, url: String): Attempt {
        val mark = timeSource.markNow()
        return try {
            client.newCall(Request.Builder().url(url).header("Accept", "application/json").get().build())
                .execute()
                .use { response ->
                    val body = response.body?.string().orEmpty()
                    val elapsed = mark.elapsedNow().inWholeMilliseconds.coerceAtLeast(0)
                    when {
                        !response.isSuccessful -> Attempt.Failed("HTTP ${response.code}")
                        healthy(body) -> Attempt.Ok(elapsed)
                        else -> Attempt.Failed("unexpected health body")
                    }
                }
        } catch (_: InterruptedIOException) {
            Attempt.Timeout
        } catch (_: IOException) {
            Attempt.Failed("cannot reach the server")
        }
    }

    /** The spec's healthy body is `{"ok": true, "serverMs": <int>}`. */
    private fun healthy(body: String): Boolean = runCatching {
        json.parseToJsonElement(body).jsonObject["ok"]?.jsonPrimitive?.booleanOrNull == true
    }.getOrDefault(false)

    private sealed interface Attempt {
        data class Ok(val elapsedMs: Long) : Attempt
        data class Failed(override val reason: String) : Attempt
        data object Timeout : Attempt

        val reason: String? get() = null
    }
}
