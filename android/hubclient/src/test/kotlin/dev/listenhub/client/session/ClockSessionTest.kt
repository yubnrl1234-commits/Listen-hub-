package dev.listenhub.client.session

import dev.listenhub.client.clock.LatencyLevel
import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.FakeHubSocket
import dev.listenhub.client.net.FakeHubSocketFactory
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.protocol.CreateResponse
import dev.listenhub.client.protocol.ProtocolJson
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

class ClockSessionTest {
    private fun member() =
        """{"memberId":"m1","userId":"u_alice","displayName":"Alice","avatarUrl":null,"isHost":true,"connected":true,"joinedAtMs":0,"lastSeenMs":0}"""

    private fun party() = """
        {"code":"ABC123","createdAtMs":0,"maxMembers":5,"hostOnlyControl":false,"members":[${member()}],
         "playback":{"seq":0,"track":null,"queueSeq":0,"queueIndex":-1,"queueLength":0,"isPlaying":false,
                     "positionMs":0,"anchorMs":0,"effectivePositionMs":0,"updatedBy":null,"startedBy":null,
                     "startedByName":null,"autoplayEnabled":false,"updatedAtMs":0},
         "queue":{"seq":0,"index":-1,"items":[]},"serverMs":1000}
    """.trimIndent()

    private fun body() =
        """{"code":"ABC123","token":"tok_a","you":${member()},"party":${party()}}"""

    private fun welcome() =
        """{"type":"welcome","you":${member()},"party":${party()},"serverMs":1000,"features":["chat"]}"""

    private suspend fun TestScope.startSession(time: FakeTimeSource): Pair<PartySession, FakeHubSocket> {
        val api = FakeHubApi().apply {
            createResult = ApiResult.Success(ProtocolJson.decodeFromString(CreateResponse.serializer(), body()))
        }
        val factory = FakeHubSocketFactory()
        val session = PartySession(backgroundScope, api, factory, timeSource = time, retryDelay = { 0L })
        assertIs<ApiResult.Success<PartySession>>(
            session.create(ServerAddress.parse("http://localhost:8080"), "Alice", deviceId = "d1"),
        )
        factory.current.open()
        factory.current.deliver(welcome())
        return session to factory.current
    }

    private fun pong(serverMs: Long = 1_000) = """{"type":"pong","clientMs":0,"serverMs":$serverMs}"""

    @Test
    fun `a pong updates latency and the level`() = runTest {
        val time = FakeTimeSource()
        val (session, socket) = startSession(time)
        assertNull(session.latencyMs.value)
        assertFalse(session.clockSynced.value)

        time.advanceBy(100)
        socket.deliver(pong())

        assertEquals(100L, session.latencyMs.value ?: -1L)
        assertEquals(LatencyLevel.Fair, session.latencyLevel.value)
        assertTrue(session.clockSynced.value)
    }

    @Test
    fun `a fast pong is Good`() = runTest {
        val time = FakeTimeSource()
        val (session, socket) = startSession(time)
        time.advanceBy(40)
        socket.deliver(pong())
        assertEquals(LatencyLevel.Good, session.latencyLevel.value)
    }

    @Test
    fun `a disconnect clears the samples and shows Disconnected`() = runTest {
        val time = FakeTimeSource()
        val (session, socket) = startSession(time)
        time.advanceBy(100)
        socket.deliver(pong())
        assertTrue(session.clockSynced.value)

        socket.drop()
        assertNull(session.latencyMs.value)
        assertEquals(LatencyLevel.Disconnected, session.latencyLevel.value)
        assertFalse(session.clockSynced.value)
    }

    @Test
    fun `the pings are sent through the socket after the welcome`() = runTest {
        val time = FakeTimeSource()
        val (session, socket) = startSession(time)
        advanceTimeBy(601)
        runCurrent()
        val pings = socket.sent.count { it.contains("\"type\":\"ping\"") }
        assertEquals(3, pings, "sent frames: ${socket.sent}")
        assertIs<ConnectionState.Connected>(session.connection.value)
    }

    @Test
    fun `the playhead uses the shared state`() = runTest {
        val time = FakeTimeSource()
        val (session, socket) = startSession(time)
        socket.deliver(
            """{"type":"state","playback":{"seq":1,"isPlaying":true,"positionMs":1000,"anchorMs":1000},"serverMs":1000}""",
        )
        time.advanceBy(2_000)
        // serverMs was 1000 at the welcome, 2000 ms of local time passed.
        assertEquals(3_000L, session.playheadPositionMs() ?: -1L)
    }
}
