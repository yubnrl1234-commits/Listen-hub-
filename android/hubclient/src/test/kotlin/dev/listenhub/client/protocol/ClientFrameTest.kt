package dev.listenhub.client.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.serialization.json.JsonPrimitive

class ClientFrameTest {
    @Test
    fun `ping`() {
        assertEncodes(ClientFrame.Ping(JsonPrimitive(111)), """{"type":"ping","clientMs":111}""")
        assertEncodes(ClientFrame.Ping(), """{"type":"ping","clientMs":null}""")
    }

    @Test
    fun `sync`() {
        assertEncodes(ClientFrame.Sync, """{"type":"sync"}""")
    }

    @Test
    fun `syncQueue`() {
        assertEncodes(ClientFrame.SyncQueue, """{"type":"syncQueue"}""")
    }

    @Test
    fun `report`() {
        assertEncodes(
            ClientFrame.Report(positionMs = 5000, isPlaying = true),
            """{"type":"report","positionMs":5000,"isPlaying":true}""",
        )
    }

    @Test
    fun `chat`() {
        assertEncodes(ClientFrame.Chat("Hello everyone"), """{"type":"chat","text":"Hello everyone"}""")
    }

    @Test
    fun `play with and without a position`() {
        assertEncodes(Play(), """{"type":"control","action":"play"}""")
        assertEncodes(Play(positionMs = 5000), """{"type":"control","action":"play","positionMs":5000}""")
    }

    @Test
    fun `pause`() {
        assertEncodes(Pause(), """{"type":"control","action":"pause"}""")
        assertEncodes(Pause(positionMs = 650), """{"type":"control","action":"pause","positionMs":650}""")
    }

    @Test
    fun `seek`() {
        assertEncodes(Seek(positionMs = 90000), """{"type":"control","action":"seek","positionMs":90000}""")
        assertEncodes(Seek(), """{"type":"control","action":"seek"}""")
    }

    @Test
    fun `setTrack`() {
        assertEncodes(
            SetTrack(
                track = Track(videoId = "v1", title = "Song One", artist = "Artist One", durationMs = 200000),
                positionMs = 0,
                isPlaying = true,
                queueIndex = 0,
            ),
            """{"type":"control","action":"setTrack","track":{"videoId":"v1","title":"Song One",
               "artist":"Artist One","durationMs":200000},"positionMs":0,"isPlaying":true,"queueIndex":0}""",
        )
    }

    @Test
    fun `setQueue`() {
        assertEncodes(
            SetQueue(
                queue = listOf(Track(videoId = "t0", title = "T0"), Track(videoId = "t1", title = "T1")),
                queueIndex = 0,
            ),
            """{"type":"control","action":"setQueue","queue":[{"videoId":"t0","title":"T0"},
               {"videoId":"t1","title":"T1"}],"queueIndex":0}""",
        )
    }

    @Test
    fun `queueAdd with a batch`() {
        assertEncodes(
            QueueAdd(
                tracks = listOf(Track(videoId = "v2", title = "Song Two", artist = "A2")),
                playNext = false,
            ),
            """{"type":"control","action":"queueAdd","tracks":[{"videoId":"v2","title":"Song Two",
               "artist":"A2"}],"playNext":false}""",
        )
    }

    @Test
    fun `queueAdd with a single track`() {
        assertEncodes(
            QueueAdd(track = Track(videoId = "v4", title = "Song Four")),
            """{"type":"control","action":"queueAdd","track":{"videoId":"v4","title":"Song Four"}}""",
        )
    }

    @Test
    fun `queueRemove by id and by index`() {
        assertEncodes(QueueRemove(videoId = "t0"), """{"type":"control","action":"queueRemove","videoId":"t0"}""")
        assertEncodes(QueueRemove(index = 2), """{"type":"control","action":"queueRemove","index":2}""")
        assertEncodes(QueueRemove(), """{"type":"control","action":"queueRemove"}""")
    }

    @Test
    fun `queueClear`() {
        assertEncodes(QueueClear, """{"type":"control","action":"queueClear"}""")
    }

    @Test
    fun `queueMove`() {
        assertEncodes(
            QueueMove(fromIndex = 1, toIndex = 2),
            """{"type":"control","action":"queueMove","fromIndex":1,"toIndex":2}""",
        )
        assertEncodes(
            QueueMove(videoId = "t2", toIndex = 1),
            """{"type":"control","action":"queueMove","videoId":"t2","toIndex":1}""",
        )
    }

    @Test
    fun `next and previous`() {
        assertEncodes(Next, """{"type":"control","action":"next"}""")
        assertEncodes(Previous, """{"type":"control","action":"previous"}""")
    }

    @Test
    fun `setMaxMembers`() {
        assertEncodes(SetMaxMembers(maxMembers = 4), """{"type":"control","action":"setMaxMembers","maxMembers":4}""")
        assertEncodes(SetMaxMembers(), """{"type":"control","action":"setMaxMembers"}""")
    }

    @Test
    fun `setAutoplay`() {
        assertEncodes(SetAutoplay(enabled = true), """{"type":"control","action":"setAutoplay","enabled":true}""")
        assertEncodes(SetAutoplay(), """{"type":"control","action":"setAutoplay"}""")
    }

    @Test
    fun `setHostOnlyControl`() {
        assertEncodes(
            SetHostOnlyControl(enabled = true),
            """{"type":"control","action":"setHostOnlyControl","enabled":true}""",
        )
    }

    @Test
    fun `kick`() {
        assertEncodes(Kick("ab12cd34ef56ab78"), """{"type":"control","action":"kick","memberId":"ab12cd34ef56ab78"}""")
    }

    @Test
    fun `every control frame carries type control and its action`() {
        val frames: List<ClientFrame.Control> = listOf(
            Play(), Pause(), Seek(1), SetTrack(), SetQueue(), QueueAdd(), QueueRemove(),
            QueueClear, QueueMove(), Next, Previous, SetMaxMembers(), SetAutoplay(),
            SetHostOnlyControl(), Kick("a"),
        )
        for (frame in frames) {
            val json = ProtocolJson.parseToJsonElement(frame.encode()) as kotlinx.serialization.json.JsonObject
            assertEquals("control", (json["type"] as JsonPrimitive).content)
            assertEquals(frame.action, (json["action"] as JsonPrimitive).content)
        }
    }
}
