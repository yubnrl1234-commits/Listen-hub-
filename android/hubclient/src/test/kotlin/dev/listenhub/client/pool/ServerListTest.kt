package dev.listenhub.client.pool

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class ServerListTest {
    private val a = poolEntry("http://a.test", "A")
    private val b = poolEntry("http://b.test", "B")
    private val c = poolEntry("http://c.test", "C")

    @Test
    fun `loads the list from the store on construction`() = runTest {
        val store = InMemoryServerListStore(listOf(a, b))
        val pool = testPool(this, emptyList(), FakePoolProbe(), store = store)

        assertEquals(listOf(a, b), pool.servers.value.map { it.entry })
        assertEquals(null, pool.best.value)
    }

    @Test
    fun `add saves the list and ignores a duplicate address`() = runTest {
        val store = InMemoryServerListStore(listOf(a))
        val pool = testPool(this, listOf(a), FakePoolProbe(), store = store)

        pool.add(b)
        pool.add(b.copy(label = "again"))

        assertEquals(listOf(a, b), store.load())
    }

    @Test
    fun `remove saves the list`() = runTest {
        val store = InMemoryServerListStore(listOf(a, b))
        val pool = testPool(this, listOf(a, b), FakePoolProbe(), store = store)

        pool.remove(a.address)

        assertEquals(listOf(b), store.load())
        assertEquals(listOf(b), pool.servers.value.map { it.entry })
    }

    @Test
    fun `reorder applies the preference order and saves it`() = runTest {
        val store = InMemoryServerListStore(listOf(a, b, c))
        val pool = testPool(this, listOf(a, b, c), FakePoolProbe(), store = store)

        pool.reorder(listOf(c.address, a.address, b.address))

        assertEquals(listOf(c, a, b), store.load())
        assertEquals(listOf(c, a, b), pool.servers.value.map { it.entry })
    }

    @Test
    fun `enable and disable update the entry and the preferred server`() = runTest {
        val probe = FakePoolProbe()
        probe.results[a.address.httpBaseUrl] = ProbeResult.Up(10)
        probe.results[b.address.httpBaseUrl] = ProbeResult.Up(20)
        val store = InMemoryServerListStore(listOf(a, b))
        val pool = testPool(this, listOf(a, b), probe, store = store, timeSource = dev.listenhub.client.session.FakeTimeSource())

        pool.refresh()
        assertEquals(a.address, pool.best.value?.address)

        pool.setEnabled(a.address, false)
        assertFalse(store.load().first().enabled)
        pool.refresh()
        assertEquals(b.address, pool.best.value?.address)

        pool.setEnabled(a.address, true)
        assertTrue(store.load().first().enabled)
    }

    @Test
    fun `the first enabled entry is the preferred one`() = runTest {
        val probe = FakePoolProbe()
        probe.results[b.address.httpBaseUrl] = ProbeResult.Up(30)
        probe.results[c.address.httpBaseUrl] = ProbeResult.Up(10)
        val disabled = a.copy(enabled = false)
        val pool = testPool(this, listOf(disabled, b, c), probe, timeSource = dev.listenhub.client.session.FakeTimeSource())

        pool.refresh()

        // B is preferred and 20 ms slower than C, inside the margin.
        assertEquals(b.address, pool.best.value?.address)
    }
}
