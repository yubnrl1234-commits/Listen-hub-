package dev.listenhub.client.pool

import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.session.FakeTimeSource
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class ServerPoolFullTest {
    private val a = poolEntry("http://a.test", "A")
    private val b = poolEntry("http://b.test", "B")

    private fun load(ratio: Double): HealthLoad = HealthLoad(
        rooms = 8,
        connections = 20,
        maxRooms = 10,
        maxConnections = 20,
        ratio = ratio,
    )

    @Test
    fun `a load at or above the soft ratio marks the server Full`() = runTest {
        val probe = FakePoolProbe()
        probe.results[a.address.httpBaseUrl] = ProbeResult.Up(10, load(0.8))
        probe.results[b.address.httpBaseUrl] = ProbeResult.Up(100, load(0.2))
        val pool = testPool(this, listOf(a, b), probe, timeSource = FakeTimeSource())

        pool.refresh()

        val row = pool.servers.value.first { it.entry == a }
        val full = assertIs<ServerStatus.Full>(row.status)
        assertEquals(0.8, full.ratio)
        assertEquals(0.8, row.loadRatio)
        // Full stays reachable, so it can still be the best server.
        assertEquals(a.address, pool.best.value?.address)
    }

    @Test
    fun `createParty skips a Full server`() = runTest {
        val probe = FakePoolProbe()
        probe.results[a.address.httpBaseUrl] = ProbeResult.Up(10, load(0.8))
        probe.results[b.address.httpBaseUrl] = ProbeResult.Up(100, load(0.2))
        val api = MapHubApi()
        api.createResults[b.address.httpBaseUrl] = ApiResult.Success(createResponse())
        val pool = testPool(this, listOf(a, b), probe, api = api, timeSource = FakeTimeSource())

        val result = assertIs<PoolCreateResult.Created>(pool.createParty("Alice"))

        assertEquals(b.address, result.entry.address)
        assertEquals(listOf(b.address.httpBaseUrl), api.createCalls)
    }

    @Test
    fun `a Full server is used only when every other server failed`() = runTest {
        val probe = FakePoolProbe()
        probe.results[a.address.httpBaseUrl] = ProbeResult.Up(10, load(0.9))
        probe.results[b.address.httpBaseUrl] = ProbeResult.Up(100, load(0.1))
        val api = MapHubApi()
        api.createResults[a.address.httpBaseUrl] = ApiResult.Success(createResponse())
        api.createResults[b.address.httpBaseUrl] = ApiResult.NetworkFailure(IOException("offline"))
        val pool = testPool(this, listOf(a, b), probe, api = api, timeSource = FakeTimeSource())

        val result = assertIs<PoolCreateResult.Created>(pool.createParty("Alice"))

        assertEquals(a.address, result.entry.address)
        assertEquals(listOf(b.address.httpBaseUrl, a.address.httpBaseUrl), api.createCalls)
    }

    @Test
    fun `server_full marks the server Full for 60 seconds and falls back`() = runTest {
        val clock = FakeTimeSource()
        val probe = FakePoolProbe()
        probe.results[a.address.httpBaseUrl] = ProbeResult.Up(10, load(0.1))
        probe.results[b.address.httpBaseUrl] = ProbeResult.Up(100, load(0.1))
        val api = MapHubApi()
        api.createResults[a.address.httpBaseUrl] = ApiResult.ApiError(503, "server_full", "Full.")
        api.createResults[b.address.httpBaseUrl] = ApiResult.Success(createResponse())
        val pool = testPool(this, listOf(a, b), probe, api = api, timeSource = clock)

        val result = assertIs<PoolCreateResult.Created>(pool.createParty("Alice"))
        assertEquals(b.address, result.entry.address)
        assertEquals(listOf(a.address.httpBaseUrl, b.address.httpBaseUrl), api.createCalls)

        val full = assertIs<ServerStatus.Full>(pool.servers.value.first { it.entry == a }.status)
        assertEquals(PoolOptions.FULL_FOR_MS, full.fullUntilMs - full.checkedAtMs)

        clock.advanceBy(PoolOptions.FULL_FOR_MS + 1)
        pool.setEnabled(a.address, true)
        assertIs<ServerStatus.Up>(pool.servers.value.first { it.entry == a }.status)
    }

    @Test
    fun `code_exhausted also fails over and does not mark the server down`() = runTest {
        val probe = FakePoolProbe()
        probe.results[a.address.httpBaseUrl] = ProbeResult.Up(10)
        probe.results[b.address.httpBaseUrl] = ProbeResult.Up(100)
        val api = MapHubApi()
        api.createResults[a.address.httpBaseUrl] = ApiResult.ApiError(503, "code_exhausted", "No code.")
        api.createResults[b.address.httpBaseUrl] = ApiResult.Success(createResponse())
        val pool = testPool(this, listOf(a, b), probe, api = api, timeSource = FakeTimeSource())

        val result = assertIs<PoolCreateResult.Created>(pool.createParty("Alice"))

        assertEquals(b.address, result.entry.address)
        assertIs<ServerStatus.Full>(pool.servers.value.first { it.entry == a }.status)
        assertTrue(api.createCalls.size == 2)
    }
}
