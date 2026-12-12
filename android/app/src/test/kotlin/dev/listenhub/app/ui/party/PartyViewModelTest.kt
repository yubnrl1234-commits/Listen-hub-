package dev.listenhub.app.ui.party

import dev.listenhub.app.FakeSessionPort
import dev.listenhub.client.session.ChatMessage
import dev.listenhub.client.protocol.Member
import dev.listenhub.client.session.ChatResult
import dev.listenhub.client.session.ConnectionState
import dev.listenhub.client.session.ControlAction
import dev.listenhub.client.session.SessionEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PartyViewModelTest {

    private var vmScope: CoroutineScope? = null

    /** An unconfined scope, cancelled at the end so the 500 ms ticker does not outlive the test. */
    private fun TestScope.vmScope(): CoroutineScope =
        CoroutineScope(UnconfinedTestDispatcher(testScheduler)).also { vmScope = it }

    private fun TestScope.partyViewModel(session: FakeSessionPort, label: String = "Hub"): PartyViewModel =
        PartyViewModel(session, label, externalScope = vmScope(), tickMs = 0)

    @AfterTest
    fun tearDown() {
        vmScope?.cancel()
        Dispatchers.resetMain()
    }

    @Test
    fun `chat is hidden and refused when the server has no chat feature`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        session.features.value = emptySet()
        session.chatResult = ChatResult.ChatUnavailable
        val vm = partyViewModel(session)
        val notes = mutableListOf<String>()
        val job = launch(UnconfinedTestDispatcher(testScheduler)) { vm.snackbar.collect { notes += it } }

        assertFalse(vm.ui.value.chatAvailable)
        vm.sendChat("hello")
        assertEquals("This server does not support chat.", notes.first())
        job.cancel()
    }

    @Test
    fun `chat messages map to rows and sending goes to the session`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        session.chat.value = listOf(ChatMessage("m1", "Tester", "hi", 1))
        val vm = partyViewModel(session)
        assertTrue(vm.ui.value.chatAvailable)
        assertEquals("Tester", vm.ui.value.chat.single().author)
        vm.sendChat(" next ")
        assertEquals(" next ", session.lastChat)
    }

    @Test
    fun `connection states map to text and a closed reason`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        val vm = partyViewModel(session)
        assertEquals("Connected", vm.ui.value.connectionText)

        session.connection.value = ConnectionState.Reconnecting(3)
        assertEquals("Reconnecting 3", vm.ui.value.connectionText)

        session.connection.value = ConnectionState.Closed("kicked")
        assertEquals("Closed: kicked", vm.ui.value.connectionText)
        assertEquals("kicked", vm.ui.value.closedReason)
    }

    @Test
    fun `kick is offered only to the host`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val guest = Member("m2", "u2", "Guest", isHost = false, connected = true)
        val vm = partyViewModel(FakeSessionPort(youMember = guest))
        assertFalse(vm.ui.value.isHost)
        assertTrue(vm.ui.value.members.single().isYou)
    }

    @Test
    fun `events become log lines and chat errors become snacks`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        val vm = partyViewModel(session)
        val notes = mutableListOf<String>()
        val job = launch(UnconfinedTestDispatcher(testScheduler)) { vm.snackbar.collect { notes += it } }
        session.emit(SessionEvent.Activity("play", "Host", "", 1))
        session.emit(SessionEvent.Error("chat_rate_limited", "Slow down"))
        session.emit(SessionEvent.Bye("kicked", null))

        assertEquals(3, vm.ui.value.log.size)
        assertTrue(vm.ui.value.log[0].contains("activity"))
        assertTrue(vm.ui.value.log[2].startsWith("bye"))
        assertEquals("Slow down", notes.first())
        job.cancel()
    }

    @Test
    fun `play and seek reach the session and the fake player`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        val vm = partyViewModel(session)
        vm.play()
        vm.pause()
        vm.seekBy(10_000)
        assertTrue(session.controls.contains(ControlAction.Play(null)))
        assertTrue(session.controls.contains(ControlAction.Pause(null)))
        assertTrue(vm.ui.value.playback.playerPositionMs >= 10_000)
    }

    @Test
    fun `leaving calls the session`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        val vm = partyViewModel(session)
        vm.leave()
        assertEquals(1, session.leaveCount)
    }
}
