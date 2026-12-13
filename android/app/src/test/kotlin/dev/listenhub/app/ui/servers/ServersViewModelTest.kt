package dev.listenhub.app.ui.servers

import dev.listenhub.app.FakeLauncher
import dev.listenhub.app.FakeNameStore
import dev.listenhub.app.FakePoolPort
import dev.listenhub.app.data.ServersUiState
import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.pool.PoolCreateResult
import dev.listenhub.client.pool.PoolServer
import dev.listenhub.client.pool.ServerEntry
import dev.listenhub.client.pool.ServerStatus
import dev.listenhub.client.session.PartySession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import dev.listenhub.client.net.HubApi
import dev.listenhub.client.net.HubSocketFactory
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ServersViewModelTest {

    private val poolScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var vmScope: CoroutineScope? = null

    private fun TestScope.vmScope(): CoroutineScope =
        CoroutineScope(UnconfinedTestDispatcher(testScheduler)).also { vmScope = it }

    @BeforeTest
    fun setUp() = Unit

    @AfterTest
    fun tearDown() {
        vmScope?.cancel()
        Dispatchers.resetMain()
        poolScope.cancel()
    }

    private fun address(text: String) = ServerAddress.parse(text)

    @Test
    fun `invalid address is rejected with a message`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val pool = FakePoolPort()
        val vm = ServersViewModel(pool, FakeNameStore(), FakeLauncher(), externalScope = vmScope())
        assertFalse(vm.addServer("Bad", "ftp://example.test"))
        assertNotNull(vm.ui.value.message)
        assertTrue(pool.servers.value.isEmpty())
    }

    @Test
    fun `adding a server stores it and notes plain http`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val pool = FakePoolPort()
        val vm = ServersViewModel(pool, FakeNameStore(), FakeLauncher(), externalScope = vmScope())
        assertTrue(vm.addServer("Home", "http://192.168.1.10:8000"))
        assertEquals(1, pool.servers.value.size)
        assertTrue(vm.ui.value.plainHttpNote)
        assertEquals(ServersViewModel.PLAIN_HTTP_NOTE, vm.ui.value.message)
    }

    @Test
    fun `duplicate server is not added twice`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val pool = FakePoolPort(
            servers = listOf(PoolServer(ServerEntry(address("http://a.test"), "A"), ServerStatus.Unknown)),
        )
        val vm = ServersViewModel(pool, FakeNameStore(), FakeLauncher(), externalScope = vmScope())
        assertFalse(vm.addServer("A2", "http://a.test/"))
        assertEquals(1, pool.servers.value.size)
    }

    @Test
    fun `join reads code and server from an invite link`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val launcher = FakeLauncher(ApiResult.NetworkFailure(RuntimeException("no")))
        val vm = ServersViewModel(FakePoolPort(), FakeNameStore(), launcher, externalScope = vmScope())
        vm.join("bitchord://party/ab-c12io?server=http://192.168.1.20:8000", "")
        assertEquals("ABC1210", launcher.lastCode)
        assertEquals("http://192.168.1.20:8000", launcher.lastAddress)
    }

    @Test
    fun `join without an address falls back to the best server`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val entry = ServerEntry(address("https://hub.test"), "Hub")
        val launcher = FakeLauncher()
        val vm = ServersViewModel(FakePoolPort(best = entry), FakeNameStore(), launcher, externalScope = vmScope())
        vm.join("abc-123", "")
        assertEquals("ABC123", launcher.lastCode)
        assertEquals("https://hub.test", launcher.lastAddress)
    }

    @Test
    fun `the encrypted switch reaches create`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val launcher = FakeLauncher()
        val vm = ServersViewModel(FakePoolPort(), FakeNameStore(), launcher, externalScope = vmScope())
        assertTrue(vm.ui.value.encryptedChat)
        vm.createParty()
        assertEquals(false, launcher.lastPlainChat)

        vm.setEncrypted(false)
        assertFalse(vm.ui.value.encryptedChat)
        assertEquals(ServersUiState.PLAIN_CHAT_WARNING, vm.ui.value.plainChatWarning)
        vm.createParty()
        assertEquals(true, launcher.lastPlainChat)
    }

    @Test
    fun `joining an invite link stores its key for the new session`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val address = address("https://hub.test")
        val key = dev.listenhub.client.crypto.RoomKey.fromBytes(ByteArray(32) { 3 })
        val link = dev.listenhub.client.net.InviteLink("ABC123", address, key)
        val keys = dev.listenhub.client.net.InMemoryKeyStore()
        val launcher = FakeLauncher()
        val vm = ServersViewModel(FakePoolPort(), FakeNameStore(), launcher, vmScope(), keys)

        vm.join(link.build(), "")

        assertEquals("ABC123", launcher.lastCode)
        assertEquals("https://hub.test", launcher.lastAddress)
        assertEquals(key, keys.get(address, "ABC123"))
    }

    @Test
    fun `an invalid invite key is refused before any join`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val launcher = FakeLauncher()
        val vm = ServersViewModel(FakePoolPort(), FakeNameStore(), launcher, externalScope = vmScope())

        vm.join("listenhub://join?code=ABC123#k=short", "")

        assertEquals("", launcher.lastCode)
        assertTrue(vm.ui.value.message.orEmpty().contains("invalid key"))
    }

    @Test
    fun `create reports fallback attempts`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val first = ServerEntry(address("http://a.test"), "A")
        val second = ServerEntry(address("http://b.test"), "B")
        val session = PartySession(poolScope, HubApi(), HubSocketFactory { error("no socket") })
        val launcher = FakeLauncher().apply {
            createResult = PoolCreateResult.Created(session, second, listOf(first, second))
        }
        val vm = ServersViewModel(FakePoolPort(), FakeNameStore(), launcher, externalScope = vmScope())
        vm.createParty()
        val message = vm.ui.value.message.orEmpty()
        assertTrue(message.contains("Fallback"), message)
        assertTrue(message.contains("B"), message)
        assertNotNull(vm.partyReady.value)
    }

    @Test
    fun `no enabled server gives a clear message`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val vm = ServersViewModel(FakePoolPort(), FakeNameStore(), FakeLauncher(), externalScope = vmScope())
        vm.createParty()
        assertEquals("No enabled server. Add a server first.", vm.ui.value.message)
        assertNull(vm.partyReady.value)
    }

    @Test
    fun `a full server has its own tone and rows show the load percentage`() {
        val full = ServerEntry(address("http://a.test"), "A")
        val up = ServerEntry(address("http://b.test"), "B")
        val rows = rowsFor(
            listOf(
                PoolServer(full, ServerStatus.Full(40, 0, 0.8, Long.MAX_VALUE)),
                PoolServer(up, ServerStatus.Up(20, 0, 0.4)),
            ),
            best = full,
        )
        assertEquals(dev.listenhub.app.data.BadgeTone.Full, rows[0].tone)
        assertEquals("Full · 80%", rows[0].detail)
        assertTrue(rows[0].isBest)
        assertEquals("20 ms · 40%", rows[1].detail)
    }

    @Test
    fun `rows map status to tone and detail`() {
        val up = ServerEntry(address("http://a.test"), "A")
        val down = ServerEntry(address("http://b.test"), "B")
        val rows = rowsFor(
            listOf(
                PoolServer(up, ServerStatus.Up(50, 0)),
                PoolServer(down, ServerStatus.Down("timeout", 0, 0)),
                PoolServer(ServerEntry(address("http://c.test"), "C"), ServerStatus.Checking),
            ),
            best = up,
        )
        assertEquals("50 ms", rows[0].detail)
        assertEquals(dev.listenhub.app.data.BadgeTone.Green, rows[0].tone)
        assertTrue(rows[0].isBest)
        assertEquals("timeout", rows[1].detail)
        assertEquals(dev.listenhub.app.data.BadgeTone.Gray, rows[1].tone)
        assertEquals("checking…", rows[2].detail)
    }
}
