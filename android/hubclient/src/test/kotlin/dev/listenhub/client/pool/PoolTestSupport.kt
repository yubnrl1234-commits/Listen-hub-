package dev.listenhub.client.pool

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.FakeHubSocketFactory
import dev.listenhub.client.net.HubApi
import dev.listenhub.client.net.HubSocketFactory
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.protocol.CreateResponse
import dev.listenhub.client.protocol.IdentityRequest
import java.io.IOException
import java.net.InetSocketAddress
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.time.TimeSource
import kotlinx.coroutines.test.TestScope
import okhttp3.OkHttpClient

/** A [HealthProbe] with scripted results and a call log. */
class FakePoolProbe : HealthProbe {
    val calls: MutableList<Pair<String, Long>> = mutableListOf()
    val results: MutableMap<String, ProbeResult> = mutableMapOf()
    var fallback: ProbeResult = ProbeResult.Up(10)

    override suspend fun probe(address: ServerAddress, timeoutMs: Long): ProbeResult {
        calls += address.httpBaseUrl to timeoutMs
        return results[address.httpBaseUrl] ?: fallback
    }

    fun callsFor(address: ServerAddress): Int = calls.count { it.first == address.httpBaseUrl }

    fun clear() = calls.clear()
}

/** A [HubApi] that answers create from a per-address map. */
class MapHubApi : HubApi() {
    val createResults: MutableMap<String, ApiResult<CreateResponse>> = mutableMapOf()
    val createCalls: MutableList<String> = mutableListOf()

    override suspend fun create(address: ServerAddress, identity: IdentityRequest): ApiResult<CreateResponse> {
        createCalls += address.httpBaseUrl
        return createResults[address.httpBaseUrl] ?: ApiResult.NetworkFailure(IOException("no create answer"))
    }
}

fun poolEntry(url: String, label: String = url, enabled: Boolean = true): ServerEntry =
    ServerEntry(ServerAddress.parse(url), label, enabled)

fun createResponse(code: String = "ABC123", token: String = "tok"): CreateResponse = CreateResponse(
    code = code,
    token = token,
    you = dev.listenhub.client.protocol.Member(
        memberId = "m1",
        userId = "u1",
        displayName = "Alice",
        isHost = true,
        connected = true,
    ),
    party = dev.listenhub.client.protocol.PartySnapshot(code = code, maxMembers = 5),
)

/** One test server built on the JDK's HttpServer, with a per-request counter. */
class TestPoolServer(
    private val handler: (requestNumber: Int, exchange: HttpExchange) -> Unit,
) : AutoCloseable {
    val requests = AtomicInteger()
    private val executor = Executors.newCachedThreadPool()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)

    val address: ServerAddress = ServerAddress.parse("http://127.0.0.1:${server.address.port}")

    init {
        server.executor = executor
        server.createContext("/") { exchange ->
            val number = requests.incrementAndGet()
            try {
                handler(number, exchange)
            } catch (_: Exception) {
                // A client that timed out can close the connection mid-write.
            } finally {
                runCatching { exchange.close() }
            }
        }
        server.start()
    }

    override fun close() {
        server.stop(0)
        executor.shutdownNow()
    }

    companion object {
        fun healthy(delayMs: Long = 0): TestPoolServer = TestPoolServer { _, exchange ->
            if (delayMs > 0) Thread.sleep(delayMs)
            exchange.respond(200, """{"ok":true,"serverMs":1}""")
        }

        /** Uses the given delay for request 1, 2, ... and repeats the last one. */
        fun withDelays(vararg delaysMs: Long): TestPoolServer = TestPoolServer { number, exchange ->
            val delay = delaysMs.getOrElse(number - 1) { delaysMs.last() }
            if (delay > 0) Thread.sleep(delay)
            exchange.respond(200, """{"ok":true,"serverMs":1}""")
        }

        fun wrongBody(): TestPoolServer = TestPoolServer { _, exchange ->
            exchange.respond(200, """{"ok":false,"serverMs":1}""")
        }

        fun failure(): TestPoolServer = TestPoolServer { _, exchange ->
            exchange.respond(500, """{"error":"boom"}""")
        }
    }
}

fun HttpExchange.respond(status: Int, body: String) {
    val bytes = body.toByteArray()
    responseHeaders.add("Content-Type", "application/json")
    sendResponseHeaders(status, bytes.size.toLong())
    responseBody.use { it.write(bytes) }
}

/** Builds a pool over [entries] with fake probing and no real circuit. */
fun testPool(
    scope: TestScope,
    entries: List<ServerEntry>,
    probe: HealthProbe,
    store: ServerListStore = InMemoryServerListStore(entries),
    api: HubApi = MapHubApi(),
    options: PoolOptions = PoolOptions(),
    timeSource: TimeSource = TimeSource.Monotonic,
    socketFactory: HubSocketFactory = FakeHubSocketFactory(),
): ServerPool = ServerPool(
    scope = scope,
    store = store,
    api = api,
    httpClient = OkHttpClient(),
    timeSource = timeSource,
    options = options,
    socketFactory = socketFactory,
    probe = probe,
)
