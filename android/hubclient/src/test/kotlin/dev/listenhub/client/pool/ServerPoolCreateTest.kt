package dev.listenhub.client.pool

import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.session.FakeTimeSource
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class ServerPoolCreateTest {
    private val a = poolEntry("http://a.test", "A")
    private val b = poolEntry("http://b.test", "B")

    private fun probeWith(vararg latencies: Long): FakePoolProbe = FakePoolProbe().also { probe ->
        listOf(a, b).forEachIndexed { index, entry ->
            probe.results[entry.address.httpBaseUrl] = ProbeResult.Up(latencies[index])
        }
    }

    @Test
    fun `creates on the best server`() = runTest {
        val probe = probeWith(200, 50)
        val api = MapHubApi()
        api.createResults[b.address.httpBaseUrl] = ApiResult.Success(createResponse())
        val pool = testPool(this, listOf(a, b), probe, api = api)

        val result = assertIs<PoolCreateResult.Created>(pool.createParty("Alice"))
        assertEquals(b.address, result.entry.address)
        assertEquals(listOf(b.address.httpBaseUrl), result.attemptedServers.map { it.address.httpBaseUrl })
        assertEquals("ABC123", result.session.partyCode)
    }

    @Test
    fun `a failing best server falls back to the next one`() = runTest {
        val probe = probeWith(50, 200)
        val api = MapHubApi()
        api.createResults[a.address.httpBaseUrl] = ApiResult.NetworkFailure(IOException("offline"))
        api.createResults[b.address.httpBaseUrl] = ApiResult.Success(createResponse())
        val pool = testPool(this, listOf(a, b), probe, api = api)

        val result = assertIs<PoolCreateResult.Created>(pool.createParty("Alice"))
        assertEquals(b.address, result.entry.address)
        assertEquals(2, result.attemptedServers.size)
        assertIs<ServerStatus.Down>(pool.servers.value.first { it.entry == a }.status)
    }

    @Test
    fun `a client error is returned unchanged and is not a failover`() = runTest {
        val probe = probeWith(50, 200)
        val api = MapHubApi()
        api.createResults[a.address.httpBaseUrl] = ApiResult.ApiError(429, "create_rate_limited", "Two per minute.")
        api.createResults[b.address.httpBaseUrl] = ApiResult.Success(createResponse())
        val pool = testPool(this, listOf(a, b), probe, api = api)

        val result = assertIs<PoolCreateResult.ClientError>(pool.createParty("Alice"))
        assertEquals(a.address, result.entry.address)
        assertEquals("create_rate_limited", result.error.code)
        assertEquals(listOf(a.address.httpBaseUrl), api.createCalls)
    }

    @Test
    fun `a 5xx answer falls back to the next server`() = runTest {
        val probe = probeWith(50, 200)
        val api = MapHubApi()
        api.createResults[a.address.httpBaseUrl] = ApiResult.ApiError(503, "server_full", "Full.")
        api.createResults[b.address.httpBaseUrl] = ApiResult.Success(createResponse())
        val pool = testPool(this, listOf(a, b), probe, api = api)

        val result = assertIs<PoolCreateResult.Created>(pool.createParty("Alice"))
        assertEquals(b.address, result.entry.address)
    }

    @Test
    fun `all servers failing returns every reason`() = runTest {
        val probe = probeWith(50, 100)
        val api = MapHubApi()
        val pool = testPool(this, listOf(a, b), probe, api = api)

        val result = assertIs<PoolCreateResult.AllServersFailed>(pool.createParty("Alice"))
        assertEquals(2, result.reasons.size)
        assertTrue(result.reasons.all { it.reason.startsWith("create failed") })
    }

    @Test
    fun `at most four servers are tried`() = runTest {
        val entries = (1..5).map { poolEntry("http://s$it.test", "S$it") }
        val probe = FakePoolProbe().also { probe ->
            entries.forEachIndexed { index, entry ->
                probe.results[entry.address.httpBaseUrl] = ProbeResult.Up((index + 1) * 10L)
            }
        }
        val api = MapHubApi()
        val pool = testPool(this, entries, probe, api = api)

        assertIs<PoolCreateResult.AllServersFailed>(pool.createParty("Alice"))
        assertEquals(PoolOptions.MAX_CREATE_ATTEMPTS, api.createCalls.size)
    }

    @Test
    fun `createParty probes first when the pool has never probed`() = runTest {
        val probe = probeWith(100, 200)
        val api = MapHubApi()
        api.createResults[a.address.httpBaseUrl] = ApiResult.Success(createResponse())
        val pool = testPool(this, listOf(a, b), probe, api = api)

        assertIs<PoolCreateResult.Created>(pool.createParty("Alice"))
        assertEquals(2, probe.calls.size)
    }

    @Test
    fun `fresh results use the fast path and probe only the preferred server`() = runTest {
        val probe = probeWith(200, 50)
        val api = MapHubApi()
        api.createResults[b.address.httpBaseUrl] = ApiResult.Success(createResponse())
        val pool = testPool(this, listOf(a, b), probe, api = api, timeSource = FakeTimeSource())

        pool.refresh()
        probe.clear()

        assertIs<PoolCreateResult.Created>(pool.createParty("Alice"))
        assertEquals(listOf(a.address.httpBaseUrl), probe.calls.map { it.first })
        assertEquals(PoolOptions.FAST_PROBE_TIMEOUT_MS, probe.calls.single().second)
    }
}
