package dev.listenhub.client.pool

import dev.listenhub.client.net.HubApi
import dev.listenhub.client.net.OkHttpHubSocketFactory
import dev.listenhub.client.net.ServerAddress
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

        val port = ServerSocket(0).use { it.localPort }
        val process = ProcessBuilder("node", server.path)
            .directory(root)
            .redirectErrorStream(true)
            .apply {
                environment()["PORT"] = port.toString()
                environment()["JAM_CREATE_RATE_PER_MINUTE"] = "100"
                environment()["JAM_MAX_PARTIES"] = "10"
            }
            .start()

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
