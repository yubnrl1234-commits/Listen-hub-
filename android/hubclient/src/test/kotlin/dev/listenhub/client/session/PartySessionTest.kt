package dev.listenhub.client.session

import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.FakeHubSocket
import dev.listenhub.client.net.FakeHubSocketFactory
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.protocol.CreateResponse
import dev.listenhub.client.protocol.JoinResponse
import dev.listenhub.client.protocol.ProtocolJson
import dev.listenhub.client.protocol.Track
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TimeSource

class PartySessionTest {
    private class Fixture(
        val api: FakeHubApi,
        val factory: FakeHubSocketFactory,
        val session: PartySession,
    ) {
        val socket: FakeHubSocket get() = factory.current
    }

    private fun member(name: String = "Alice", host: Boolean = true, id: String = "m1") =
        """{"memberId":"$id","userId":"u_$name","displayName":"$name","avatarUrl":null,
            "isHost":$host,"connected":true,"joinedAtMs":0,"lastSeenMs":0}""".trimIndent()

    private fun party() = """
        {"code":"ABC123","createdAtMs":0,"maxMembers":5,"hostOnlyControl":false,
         "members":[${member()}],
         "playback":{"seq":0,"track":null,"queueSeq":0,"queueIndex":-1,"queueLength":0,
                     "isPlaying":false,"positionMs":0,"anchorMs":0,"effectivePositionMs":0,
                     "updatedBy":null,"startedBy":null,"startedByName":null,
                     "autoplayEnabled":false,"updatedAtMs":0},
         "queue":{"seq":0,"index":-1,"items":[]},"serverMs":0}
    """.trimIndent()

    private fun sessionBody(token: String = "tok_a") =
        """{"code":"ABC123","token":"$token","you":${member()},"party":${party()}}"""

    private fun welcome(features: String? = "[\"chat\"]"): String = buildString {
        append("""{"type":"welcome","you":${member()},"party":${party()},"serverMs":0""")
        if (features != null) append(""","features":$features""")
        append("}")
    }

    private fun createResponse(token: String = "tok_a") =
        ProtocolJson.decodeFromString(CreateResponse.serializer(), sessionBody(token))

    private fun joinResponse(token: String = "tok_a") =
        ProtocolJson.decodeFromString(JoinResponse.serializer(), sessionBody(token))

    private suspend fun TestScope.startSession(
        chat: Boolean = true,
        plainChat: Boolean = false,
        retryDelay: (Int) -> Long = { 0L },
        timeSource: TimeSource = TimeSource.Monotonic,
        disconnectGraceMs: Long = PartySession.DEFAULT_DISCONNECT_GRACE_MS,
        verificationTimeoutMs: Long = PartySession.DEFAULT_VERIFICATION_TIMEOUT_MS,
    ): Fixture {
        val api = FakeHubApi().apply { createResult = ApiResult.Success(createResponse()) }
        val factory = FakeHubSocketFactory()
        val session = PartySession(
            scope = backgroundScope,
            api = api,
            socketFactory = factory,
            timeSource = timeSource,
            retryDelay = retryDelay,
            disconnectGraceMs = disconnectGraceMs,
            verificationTimeoutMs = verificationTimeoutMs,
        )
        val result = session.create(
            ServerAddress.parse("http://localhost:8080"),
            "Alice",
            deviceId = "d1",
            plainChat = plainChat,
        )
        assertIs<ApiResult.Success<PartySession>>(result)
        factory.current.open()
        factory.current.deliver(welcome(features = if (chat) "[\"chat\"]" else null))
        return Fixture(api, factory, session)
    }

    @Test
    fun `create connects with the token and applies the welcome`() = runTest {
        val fixture = startSession()
        assertEquals("ws://localhost:8080/ws/parties/ABC123", fixture.socket.connectedUrl)
        assertEquals("tok_a", fixture.socket.connectedToken)
        assertIs<ConnectionState.Connected>(fixture.session.connection.value)
        assertEquals(setOf("chat"), fixture.session.features.value)
        assertEquals(1, fixture.session.members.value.size)
        assertEquals("Alice", fixture.session.you?.displayName)
        assertEquals(0L, fixture.session.playback.value?.seq)
        assertEquals(-1, fixture.session.queue.value.index)
    }

    @Test
    fun `create failure returns the error and opens no socket`() = runTest {
        val api = FakeHubApi().apply {
            createResult = ApiResult.ApiError(429, "create_rate_limited", "Too many parties. Try again soon.")
        }
        val factory = FakeHubSocketFactory()
        val session = PartySession(backgroundScope, api, factory)
        val result = session.create(ServerAddress.parse("https://hub.example.test"), "Alice")
        val error = assertIs<ApiResult.ApiError>(result)
        assertEquals(429, error.status)
        assertTrue(factory.sockets.isEmpty())
        assertEquals(ConnectionState.Disconnected, session.connection.value)
    }

    @Test
    fun `join uses the party code`() = runTest {
        val api = FakeHubApi().apply { joinResults += ApiResult.Success(joinResponse("tok_b")) }
        val factory = FakeHubSocketFactory()
        val session = PartySession(backgroundScope, api, factory)
        val result = session.join(ServerAddress.parse("http://localhost:8080"), "abc-123", "Bob", deviceId = "d2")
        assertIs<ApiResult.Success<PartySession>>(result)
        assertEquals("ws://localhost:8080/ws/parties/ABC123", factory.current.connectedUrl)
        assertEquals("tok_b", factory.current.connectedToken)
    }

    @Test
    fun `control sends one frame and refuses when not connected`() = runTest {
        val fixture = startSession()
        assertEquals(SendResult.Sent, fixture.session.play())
        assertEquals("""{"type":"control","action":"play"}""", fixture.socket.sent.last())
        assertEquals(SendResult.Sent, fixture.session.control(ControlAction.Seek(5000)))
        assertEquals("""{"type":"control","action":"seek","positionMs":5000}""", fixture.socket.sent.last())
        assertEquals(SendResult.Sent, fixture.session.setTrack(Track("v1", "Song")))
        assertTrue(fixture.socket.sent.last().startsWith("""{"type":"control","action":"setTrack""""))
        fixture.session.leave()
        assertEquals(SendResult.NotConnected, fixture.session.control(ControlAction.Next))
    }

    @Test
    fun `chat checks the feature, the empty text and the limit`() = runTest {
        val plain = startSession(chat = false)
        assertEquals(ChatResult.ChatUnavailable, plain.session.sendChat("hi"))

        // A party created with plain chat sends plaintext, as §12 describes.
        val fixture = startSession(plainChat = true)
        assertEquals(ChatResult.ChatEmpty, fixture.session.sendChat("   "))
        assertEquals(ChatResult.ChatTooLong, fixture.session.sendChat("a".repeat(301)))
        assertEquals(ChatResult.Sent, fixture.session.sendChat("  hello  "))
        assertEquals("""{"type":"chat","text":"hello"}""", fixture.socket.sent.last())
        assertEquals(ChatResult.Sent, fixture.session.sendChat("b".repeat(300)))
    }

    @Test
    fun `an older state frame is never applied`() = runTest {
        val fixture = startSession()
        fixture.socket.deliver("""{"type":"state","playback":{"seq":2,"positionMs":2000},"serverMs":0}""")
        assertEquals(2L, fixture.session.playback.value?.seq)
        assertEquals(2000L, fixture.session.playback.value?.positionMs)

        fixture.socket.deliver("""{"type":"state","playback":{"seq":1,"positionMs":1000},"serverMs":0}""")
        fixture.socket.deliver("""{"type":"state","playback":{"seq":2,"positionMs":9999},"serverMs":0}""")
        assertEquals(2L, fixture.session.playback.value?.seq)
        assertEquals(2000L, fixture.session.playback.value?.positionMs)

        fixture.socket.deliver("""{"type":"state","playback":{"seq":3,"positionMs":3000},"serverMs":0}""")
        assertEquals(3L, fixture.session.playback.value?.seq)
    }

    @Test
    fun `an older queue frame is never applied`() = runTest {
        val fixture = startSession()
        fixture.socket.deliver("""{"type":"queue","queue":{"seq":2,"index":0,"items":[]},"serverMs":0}""")
        assertEquals(2L, fixture.session.queue.value.seq)
        fixture.socket.deliver("""{"type":"queue","queue":{"seq":1,"index":5,"items":[]},"serverMs":0}""")
        assertEquals(2L, fixture.session.queue.value.seq)
        assertEquals(0, fixture.session.queue.value.index)
    }

    @Test
    fun `unknown and malformed frames are ignored`() = runTest {
        val fixture = startSession()
        fixture.socket.deliver("""{"type":"future_frame","value":1}""")
        fixture.socket.deliver("""{"no":"type"}""")
        fixture.socket.deliver("not json at all")
        assertIs<ConnectionState.Connected>(fixture.session.connection.value)
        assertEquals(1, fixture.session.members.value.size)
    }

    @Test
    fun `activity and error frames reach the events flow`() = runTest {
        val fixture = startSession()
        val events = mutableListOf<SessionEvent>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            fixture.session.events.collect { events += it }
        }
        runCurrent()
        fixture.socket.deliver(
            """{"type":"activity","action":"play","by":"Alice","detail":"Started playback","atMs":0}""",
        )
        fixture.socket.deliver("""{"type":"error","error":"chat_empty","message":"Message is empty."}""")
        runCurrent()
        assertIs<SessionEvent.Activity>(events[0])
        val error = assertIs<SessionEvent.Error>(events[1])
        assertEquals("chat_empty", error.code)
        assertEquals("Message is empty.", error.message)
    }

    @Test
    fun `a kicked bye closes the session and does not reconnect`() = runTest {
        val fixture = startSession()
        val events = mutableListOf<SessionEvent>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            fixture.session.events.collect { events += it }
        }
        runCurrent()
        fixture.socket.deliver(
            """{"type":"bye","reason":"kicked","message":"The host removed you from this party."}""",
        )
        assertEquals(ConnectionState.Closed("kicked"), fixture.session.connection.value)
        assertIs<SessionEvent.Bye>(events.single())
        assertEquals(0, fixture.api.joinCalls)
        assertEquals(1000, fixture.socket.closeCall?.first)
    }

    @Test
    fun `a drop reconnects after the backoff and rejoins with the token`() = runTest {
        val fixture = startSession(retryDelay = { 1000L })
        fixture.api.joinResults += ApiResult.Success(joinResponse())
        fixture.socket.drop()
        runCurrent()
        assertEquals(ConnectionState.Reconnecting(1), fixture.session.connection.value)

        advanceTimeBy(1001)
        runCurrent()
        assertEquals(1, fixture.api.joinCalls)
        assertEquals("tok_a", fixture.api.lastJoinToken)
        assertEquals(2, fixture.factory.sockets.size)
        assertEquals("ws://localhost:8080/ws/parties/ABC123", fixture.factory.current.connectedUrl)

        fixture.factory.current.open()
        fixture.factory.current.deliver(welcome())
        assertIs<ConnectionState.Connected>(fixture.session.connection.value)
    }

    @Test
    fun `a missing party stops the retries`() = runTest {
        val fixture = startSession()
        fixture.api.joinResults += ApiResult.ApiError(404, "no_such_party", "No party with that code.")
        fixture.socket.drop()
        runCurrent()
        assertEquals(ConnectionState.Closed("party not found"), fixture.session.connection.value)
        assertEquals(1, fixture.api.joinCalls)
    }

    @Test
    fun `a bad token stops the retries`() = runTest {
        val fixture = startSession()
        fixture.api.joinResults += ApiResult.ApiError(401, "bad_token", "This device is not a member of that party.")
        fixture.socket.drop()
        runCurrent()
        assertEquals(ConnectionState.Closed("bad token"), fixture.session.connection.value)
    }

    @Test
    fun `the retry loop stops after the disconnect grace`() = runTest {
        val time = FakeTimeSource()
        val fixture = startSession(retryDelay = { 5000L }, timeSource = time, disconnectGraceMs = 1000)
        fixture.socket.drop()
        runCurrent()
        assertEquals(ConnectionState.Reconnecting(1), fixture.session.connection.value)

        time.advanceBy(2000)
        advanceTimeBy(5000)
        runCurrent()
        assertEquals(ConnectionState.Closed("disconnect grace passed"), fixture.session.connection.value)
    }

    @Test
    fun `leave calls the endpoint, closes the socket and ends the session`() = runTest {
        val fixture = startSession()
        fixture.session.leave()
        assertEquals(1, fixture.api.leaveCalls)
        assertEquals("tok_a", fixture.api.lastLeaveToken)
        assertEquals(1000 to "left", fixture.socket.closeCall)
        assertEquals(ConnectionState.Closed("left"), fixture.session.connection.value)
    }

    @Test
    fun `chat keeps only the newest 200 messages`() = runTest {
        val fixture = startSession()
        for (index in 1..205) {
            fixture.socket.deliver(
                """{"type":"chat","memberId":"m1","displayName":"Alice","text":"m$index","atMs":0}""",
            )
        }
        val chat = fixture.session.chat.value
        assertEquals(200, chat.size)
        assertEquals("m205", chat.last().text)
        assertEquals("m6", chat.first().text)
    }

    @Test
    fun `onForeground cancels a pending backoff and retries at once`() = runTest {
        val fixture = startSession(retryDelay = { 10_000L })
        fixture.api.joinResults += ApiResult.Success(joinResponse())
        fixture.socket.drop()
        runCurrent()
        assertEquals(ConnectionState.Reconnecting(1), fixture.session.connection.value)
        assertEquals(0, fixture.api.joinCalls)

        fixture.session.onForeground()
        runCurrent()

        assertEquals(1, fixture.api.joinCalls)
        assertEquals(2, fixture.factory.sockets.size)
    }

    @Test
    fun `a verification ping with a pong keeps the socket`() = runTest {
        val fixture = startSession()

        fixture.session.onForeground()
        runCurrent()
        assertEquals(1, fixture.socket.sent.count { it.contains("\"clientMs\":-1") })

        fixture.socket.deliver("""{"type":"pong","clientMs":-1,"serverMs":0}""")
        runCurrent()

        assertIs<ConnectionState.Connected>(fixture.session.connection.value)
        assertEquals(1, fixture.factory.sockets.size)
        assertEquals(null, fixture.socket.closeCall)
        assertEquals(0, fixture.api.joinCalls)
    }

    @Test
    fun `a verification ping without a pong forces an immediate reconnect`() = runTest {
        val fixture = startSession(retryDelay = { 10_000L }, verificationTimeoutMs = 3_000)
        fixture.api.joinResults += ApiResult.Success(joinResponse())
        val verified = fixture.socket

        fixture.session.onForeground()
        runCurrent()
        advanceTimeBy(3_001)
        runCurrent()

        assertEquals(
            PartySession.VERIFICATION_TIMEOUT_CLOSE to PartySession.VERIFICATION_TIMEOUT_REASON,
            verified.closeCall,
        )
        assertEquals(2, fixture.factory.sockets.size)
        assertEquals(1, fixture.api.joinCalls)
        assertEquals("tok_a", fixture.api.lastJoinToken)
    }

    @Test
    fun `repeated foreground calls do nothing extra`() = runTest {
        val fixture = startSession(retryDelay = { 10_000L })
        fixture.api.joinResults += ApiResult.Success(joinResponse())

        fixture.session.onForeground()
        fixture.session.onForeground()
        fixture.session.onNetworkChanged()
        runCurrent()
        assertEquals(1, fixture.socket.sent.count { it.contains("\"clientMs\":-1") })

        fixture.socket.drop()
        runCurrent()
        fixture.session.onForeground()
        fixture.session.onForeground()
        runCurrent()
        assertEquals(1, fixture.api.joinCalls)
    }

    @Test
    fun `a party that ended while away gets a clear reason`() = runTest {
        val fixture = startSession()
        fixture.api.joinResults += ApiResult.ApiError(404, "no_such_party", "No party with that code.")
        val events = mutableListOf<SessionEvent>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            fixture.session.events.collect { events += it }
        }
        runCurrent()
        fixture.socket.drop()
        runCurrent()
        assertEquals(ConnectionState.Closed("party not found"), fixture.session.connection.value)

        fixture.session.onForeground()
        runCurrent()

        assertEquals(
            ConnectionState.Closed(PartySession.PARTY_ENDED_AWAY_REASON),
            fixture.session.connection.value,
        )
        assertEquals("Party ended while you were away", PartySession.PARTY_ENDED_AWAY_REASON)
        assertTrue(events.any { it is SessionEvent.PartyEndedWhileAway })
    }

    @Test
    fun `a closed session with a recoverable reason is left alone`() = runTest {
        val fixture = startSession()
        fixture.session.leave()

        fixture.session.onForeground()
        runCurrent()

        assertEquals(ConnectionState.Closed("left"), fixture.session.connection.value)
        assertEquals(0, fixture.api.joinCalls)
    }

    @Test
    fun `the default backoff grows and adds up to 20 percent`() {
        val first = PartySession.defaultRetryDelay(1)
        assertTrue(first in 1000L..1200L, "first delay was $first")
        val fifth = PartySession.defaultRetryDelay(5)
        assertTrue(fifth in 15000L..18000L, "fifth delay was $fifth")
        val twentieth = PartySession.defaultRetryDelay(20)
        assertTrue(twentieth in 15000L..18000L, "later delays stay at 15 s: $twentieth")
        assertTrue(PartySession.MAX_GRACE_CEILING_MS <= 5.minutes.inWholeMilliseconds)
    }
}
