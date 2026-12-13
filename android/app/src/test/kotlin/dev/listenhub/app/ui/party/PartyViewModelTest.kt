package dev.listenhub.app.ui.party

import dev.listenhub.app.FakeSessionPort
import dev.listenhub.client.crypto.RoomKey
import dev.listenhub.client.net.InviteLink
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.session.ChatKind
import dev.listenhub.client.session.ChatMessage
import dev.listenhub.client.protocol.Member
import dev.listenhub.client.session.ChatResult
import dev.listenhub.client.session.ConnectionState
import dev.listenhub.client.session.ControlAction
import dev.listenhub.client.session.PartySession
import dev.listenhub.client.session.SessionEvent
import dev.listenhub.client.session.UnreadableReason
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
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
        session.chat.value = listOf(ChatMessage("m1", "Tester", 1, "hi", ChatKind.Plain))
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
    fun `foreground mapping offers reconnect and logs the resume events`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        val lifecycle = MutableSharedFlow<String>(extraBufferCapacity = 8)
        val vm = PartyViewModel(
            session = session,
            serverLabel = "Hub",
            externalScope = vmScope(),
            tickMs = 0,
            appLifecycle = lifecycle,
        )
        assertFalse(vm.ui.value.canReconnect)

        session.connection.value = ConnectionState.Reconnecting(2)
        assertTrue(vm.ui.value.canReconnect)
        vm.reconnectNow()
        assertEquals(1, session.foregroundCount)

        lifecycle.tryEmit("app went to background")
        lifecycle.tryEmit("app came to foreground")
        session.emit(SessionEvent.SocketClosed(PartySession.VERIFICATION_TIMEOUT_CLOSE, "verification ping timed out"))
        session.emit(SessionEvent.ReconnectScheduled(3, 4_000))
        session.emit(SessionEvent.VerificationPingSent)
        session.emit(SessionEvent.VerificationPong)
        session.emit(SessionEvent.VerificationTimeout)
        session.emit(SessionEvent.PartyEndedWhileAway)

        val log = vm.ui.value.log
        assertTrue(log.contains("app went to background"), log.toString())
        assertTrue(log.contains("app came to foreground"), log.toString())
        assertTrue(log.any { it == "socket closed (4000): verification ping timed out" }, log.toString())
        assertTrue(log.any { it == "reconnect attempt 3, delay 4000 ms" }, log.toString())
        assertTrue(log.contains("verification ping sent"))
        assertTrue(log.contains("verification ping: pong"))
        assertTrue(log.contains("verification ping: timeout"))
        assertTrue(log.contains(PartySession.PARTY_ENDED_AWAY_REASON))
        assertTrue(log.size <= PartyViewModel.MAX_LOG)
    }

    @Test
    fun `a party that ended while away shows the reason and can reconnect`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        val vm = partyViewModel(session)

        session.connection.value = ConnectionState.Closed(PartySession.PARTY_ENDED_AWAY_REASON)

        assertEquals("Closed: Party ended while you were away", vm.ui.value.connectionText)
        assertEquals(PartySession.PARTY_ENDED_AWAY_REASON, vm.ui.value.closedReason)
        assertTrue(vm.ui.value.canReconnect)
    }

    @Test
    fun `leaving calls the session`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        val vm = partyViewModel(session)
        vm.leave()
        assertEquals(1, session.leaveCount)
    }

    @Test
    fun `a party without a key shows the banner and the share note`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        session.features.value = setOf("chat", "chat-e2ee")
        val vm = partyViewModel(session)

        assertFalse(vm.ui.value.encrypted)
        assertTrue(vm.ui.value.chatNeedsKey)
        assertNull(vm.ui.value.inviteLink)
        assertEquals(PartyUiState.SHARE_NOTE, vm.ui.value.shareNote)
    }

    @Test
    fun `an encrypted session shows the lock and its invite link`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        session.features.value = setOf("chat", "chat-e2ee")
        val address = ServerAddress.parse("https://hub.test")
        val link = InviteLink("ABC123", address, RoomKey.fromBytes(ByteArray(32) { 1 }))
        session.inviteLink = link
        session.setKey(link.key!!)
        val vm = partyViewModel(session)

        assertTrue(vm.ui.value.encrypted)
        assertFalse(vm.ui.value.chatNeedsKey)
        assertEquals(link.build(), vm.ui.value.inviteLink)
        assertTrue(vm.ui.value.inviteLink!!.startsWith("listenhub://join?code=ABC123"))
        assertTrue(vm.ui.value.inviteLink!!.contains("#k="))
    }

    @Test
    fun `addKey reads the key out of a pasted invite link`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        session.features.value = setOf("chat", "chat-e2ee")
        val vm = partyViewModel(session)
        val key = RoomKey.fromBytes(ByteArray(32) { 5 })
        val link = InviteLink("ABC123", ServerAddress.parse("https://hub.test"), key)

        vm.addKey(link.build())

        assertEquals(key, session.key)
        assertTrue(vm.ui.value.encrypted)
        assertFalse(vm.ui.value.chatNeedsKey)
        assertTrue(vm.ui.value.log.contains("room key added"))
    }

    @Test
    fun `addKey refuses an invalid key and says why`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        val vm = partyViewModel(session)
        val notes = mutableListOf<String>()
        val job = launch(UnconfinedTestDispatcher(testScheduler)) { vm.snackbar.collect { notes += it } }

        vm.addKey("listenhub://join?code=ABC123#k=short")
        vm.addKey("not a key")

        assertEquals("That invite link has an invalid key.", notes[0])
        assertEquals("That is not a valid room key.", notes[1])
        assertNull(session.key)
        job.cancel()
    }

    @Test
    fun `a message without a key is reported as such`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        session.chatResult = ChatResult.ChatNeedsKey
        val vm = partyViewModel(session)
        val notes = mutableListOf<String>()
        val job = launch(UnconfinedTestDispatcher(testScheduler)) { vm.snackbar.collect { notes += it } }

        vm.sendChat("hello")

        assertEquals("Paste the invite link or the key first.", notes.first())
        job.cancel()
    }

    @Test
    fun `an encrypted and an unreadable message map to the chat rows`() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val session = FakeSessionPort()
        session.features.value = setOf("chat", "chat-e2ee")
        session.chat.value = listOf(
            ChatMessage("m1", "Tester", 1, "clear", ChatKind.Encrypted),
            ChatMessage("m2", "Bob", 2, null, ChatKind.Unreadable(UnreadableReason.NoKey)),
        )
        val vm = partyViewModel(session)
        val rows = vm.ui.value.chat

        assertTrue(rows[0].encrypted)
        assertFalse(rows[0].locked)
        assertEquals("clear", rows[0].text)
        assertTrue(rows[1].locked)
        assertEquals("Can't read this message: no key", rows[1].text)
    }
}
