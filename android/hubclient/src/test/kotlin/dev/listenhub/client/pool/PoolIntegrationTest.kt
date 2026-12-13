package dev.listenhub.client.pool

import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.HubApi
import dev.listenhub.client.net.OkHttpHubSocketFactory
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.protocol.IdentityRequest
import dev.listenhub.client.session.ConnectionState
import dev.listenhub.client.session.PartySession
import java.io.File
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import kotlin.time.TimeSource
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.Tag

/**
 * Uses the real Node hub, a dead address that is preferred, and a slow fake
 * server. It is tagged `integration` and skips when the hub build is missing.
 */
@Tag("integration")
class PoolIntegrationTest {
    @Test
    fun `the pool skips a dead server and creates on the hub`() = runBlocking {
        val root = File("..").canonicalFile
        val server = File(root, "dist/adapters/node/server.js")
        assumeTrue(
            server.isFile,
            "hub build output missing at ${server.path}; run `npm ci && npm run build` in the repository root",
        )

        val port = freePort()
        val process = startHub(
            root,
            server,
            port,
            mapOf("JAM_CREATE_RATE_PER_MINUTE" to "100", "JAM_MAX_PARTIES" to "10"),
        )

        val deadPort = ServerSocket(0).use { it.localPort }
        val dead = poolEntry("http://127.0.0.1:$deadPort", "dead", enabled = true)
        val slow = TestPoolServer.healthy(delayMs = 250)
        val hub = poolEntry("http://127.0.0.1:$port", "hub")
        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            awaitHealth(port)
            val api = HubApi()
            val store = InMemoryServerListStore(listOf(dead, poolEntry(slow.address.httpBaseUrl, "slow"), hub))
            val pool = ServerPool(
                scope = scope,
                store = store,
                api = api,
                httpClient = OkHttpClient(),
                timeSource = TimeSource.Monotonic,
                socketFactory = OkHttpHubSocketFactory(),
            )

            pool.refresh()

            assertEquals(hub.address, pool.best.value?.address)
            assertIs<ServerStatus.Down>(pool.servers.value.first { it.entry == dead }.status)

            val created = assertIs<PoolCreateResult.Created>(pool.createParty("Alice"))
            assertEquals(hub.address, created.entry.address)
            assertTrue(created.attemptedServers.isNotEmpty())
            assertTrue(created.attemptedServers.none { it == dead })

            val guest = PartySession(scope, api, OkHttpHubSocketFactory())
            assertIs<dev.listenhub.client.net.ApiResult.Success<*>>(
                guest.join(created.entry.address, created.session.partyCode, "Bob", deviceId = "pool_d_b"),
            )
            await(15_000) {
                created.session.connection.value is ConnectionState.Connected &&
                    guest.connection.value is ConnectionState.Connected
            }
            assertEquals(2, created.session.members.value.size)
            created.session.leave()
            guest.leave()
        } finally {
            scope.cancel()
            slow.close()
            process.destroy()
        }
    }

    @Test
    fun `a hub at its soft limit is Full and the pool creates on the next hub`() = runBlocking {
        val root = File("..").canonicalFile
        val server = File(root, "dist/adapters/node/server.js")
        assumeTrue(
            server.isFile,
            "hub build output missing at ${server.path}; run `npm ci && npm run build` in the repository root",
        )

        val fullPort = freePort()
        val sparePort = freePort()
        val fullProcess = startHub(
            root,
            server,
            fullPort,
            mapOf(
                "JAM_MAX_PARTIES" to "2",
                "JAM_SOFT_RATIO" to "0.5",
                "JAM_MAX_CONNECTIONS" to "0",
                "JAM_CREATE_RATE_PER_MINUTE" to "100",
            ),
        )
        val spareProcess = startHub(
            root,
            server,
            sparePort,
            mapOf("JAM_MAX_PARTIES" to "10", "JAM_CREATE_RATE_PER_MINUTE" to "100"),
        )
        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            awaitHealth(fullPort)
            awaitHealth(sparePort)
            val api = HubApi()
            val full = poolEntry("http://127.0.0.1:$fullPort", "full")
            val spare = poolEntry("http://127.0.0.1:$sparePort", "spare")

            // One party fills the soft limit of the first hub: 1 of 2 is 0.5.
            val filler = api.create(
                full.address,
                IdentityRequest("u_fill", "d_fill", "Filler"),
            )
            assertTrue(filler is ApiResult.Success)

            val pool = ServerPool(
                scope = scope,
                store = InMemoryServerListStore(listOf(full, spare)),
                api = api,
                httpClient = OkHttpClient(),
                timeSource = TimeSource.Monotonic,
                // The preferred server wins the selection inside this margin.
                options = PoolOptions(switchMarginMs = 5_000),
                socketFactory = OkHttpHubSocketFactory(),
            )

            val created = assertIs<PoolCreateResult.Created>(pool.createParty("Alice"))

            assertEquals(spare.address, created.entry.address)
            assertEquals(
                listOf(full.address.httpBaseUrl, spare.address.httpBaseUrl),
                created.attemptedServers.map { it.address.httpBaseUrl },
            )
            val status = pool.servers.value.first { it.entry.address == full.address }.status
            assertIs<ServerStatus.Full>(status)
            created.session.leave()
        } finally {
            scope.cancel()
            fullProcess.destroy()
            spareProcess.destroy()
        }
    }

    private fun freePort(): Int = ServerSocket(0).use { it.localPort }

    private fun startHub(
        root: File,
        server: File,
        port: Int,
        env: Map<String, String>,
    ): Process = ProcessBuilder("node", server.path)
        .directory(root)
        .redirectErrorStream(true)
        .apply {
            environment()["PORT"] = port.toString()
            env.forEach { (name, value) -> environment()[name] = value }
        }
        .start()

    private suspend fun await(timeoutMs: Long, check: () -> Boolean) {
        withTimeout(timeoutMs) {
            while (!check()) delay(25)
        }
    }

    private fun awaitHealth(port: Int) {
        val deadline = System.currentTimeMillis() + 20_000
        while (System.currentTimeMillis() < deadline) {
            try {
                val connection = URL("http://127.0.0.1:$port/healthz").openConnection() as HttpURLConnection
                connection.connectTimeout = 500
                connection.readTimeout = 500
                if (connection.responseCode == 200) return
            } catch (_: Exception) {
                // not listening yet
            }
            Thread.sleep(100)
        }
        error("the hub did not answer /healthz on port $port")
    }
}
