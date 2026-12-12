package dev.listenhub.client.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

class ServerFrameTest {
    private val memberJson = """
        {"memberId":"ab12cd34ef56ab78","userId":"u_alice","displayName":"Alice",
         "avatarUrl":null,"isHost":true,"connected":true,"joinedAtMs":1234,"lastSeenMs":1234}
    """.trimIndent()

    @Test
    fun `welcome frame`() {
        val text = """
            {"type":"welcome","you":$memberJson,
             "party":{"code":"ABC123","createdAtMs":1234,"maxMembers":5,"hostOnlyControl":false,
                      "members":[$memberJson],
                      "playback":{"seq":0,"track":null,"queueSeq":0,"queueIndex":-1,"queueLength":0,
                                  "isPlaying":false,"positionMs":0,"anchorMs":1234,"effectivePositionMs":0,
                                  "updatedBy":null,"startedBy":null,"startedByName":null,
                                  "autoplayEnabled":false,"updatedAtMs":1234},
                      "queue":{"seq":0,"index":-1,"items":[]},"serverMs":1234},
             "serverMs":1234}
        """.trimIndent()
        val frame = assertIs<ServerFrame.Welcome>(decodeServerFrame(text))
        assertEquals("Alice", frame.you.displayName)
        assertEquals("ABC123", frame.party.code)
        assertEquals(1234L, frame.serverMs)
        assertNull(frame.you.avatarUrl)
        assertTrue(frame.features.isEmpty(), "features must default to empty when absent")
    }

    @Test
    fun `welcome frame with features`() {
        val text = """
            {"type":"welcome","you":$memberJson,
             "party":{"code":"ABC123","playback":{},"queue":{}},
             "serverMs":1000,"features":["chat"]}
        """.trimIndent()
        val frame = assertIs<ServerFrame.Welcome>(decodeServerFrame(text))
        assertEquals(setOf("chat"), frame.features)
    }

    @Test
    fun `members frame`() {
        val text = """
            {"type":"members","members":[$memberJson],"maxMembers":3,
             "hostOnlyControl":true,"serverMs":1234}
        """.trimIndent()
        val frame = assertIs<ServerFrame.Members>(decodeServerFrame(text))
        assertEquals(1, frame.members.size)
        assertEquals(3, frame.maxMembers)
        assertTrue(frame.hostOnlyControl)
        assertEquals(1234L, frame.serverMs)
    }

    @Test
    fun `state frame`() {
        val text = """
            {"type":"state","playback":{"seq":4,"track":{"videoId":"v1","title":"Song One",
             "artist":"Artist One","fromAutoplay":false},"queueSeq":1,"queueIndex":0,"queueLength":2,
             "isPlaying":true,"positionMs":90000,"anchorMs":1950,"effectivePositionMs":90000,
             "updatedBy":"ab12cd34ef56ab78","startedBy":null,"startedByName":null,
             "autoplayEnabled":false,"updatedAtMs":1600},"serverMs":1600}
        """.trimIndent()
        val frame = assertIs<ServerFrame.State>(decodeServerFrame(text))
        assertEquals(4L, frame.playback.seq)
        assertEquals("v1", frame.playback.track?.videoId)
        assertNull(frame.playback.track?.durationMs)
        assertEquals(1600L, frame.serverMs)
    }

    @Test
    fun `queue frame`() {
        val text = """
            {"type":"queue","queue":{"seq":2,"index":-1,"items":[
              {"videoId":"v2","title":"Song Two","artist":"A2","fromAutoplay":false}]},"serverMs":0}
        """.trimIndent()
        val frame = assertIs<ServerFrame.QueueFrame>(decodeServerFrame(text))
        assertEquals(2L, frame.queue.seq)
        assertEquals("Song Two", frame.queue.items.single().title)
    }

    @Test
    fun `pong frame echoes any clientMs value`() {
        val number = assertIs<ServerFrame.Pong>(decodeServerFrame("""{"type":"pong","clientMs":111,"serverMs":1234}"""))
        assertEquals(JsonPrimitive(111), number.clientMs)
        assertEquals(1234L, number.serverMs)

        val objectEcho = assertIs<ServerFrame.Pong>(
            decodeServerFrame("""{"type":"pong","clientMs":{"sent":"now"},"serverMs":5}"""),
        )
        assertEquals("now", ((objectEcho.clientMs as JsonObject)["sent"] as JsonPrimitive).content)
    }

    @Test
    fun `error frame`() {
        val frame = assertIs<ServerFrame.Error>(
            decodeServerFrame("""{"type":"error","error":"missing_position","message":"seek requires positionMs"}"""),
        )
        assertEquals("missing_position", frame.error)
        assertEquals("seek requires positionMs", frame.message)
    }

    @Test
    fun `bye frame on leave has no message`() {
        val frame = assertIs<ServerFrame.Bye>(decodeServerFrame("""{"type":"bye","reason":"left"}"""))
        assertEquals("left", frame.reason)
        assertNull(frame.message)
    }

    @Test
    fun `bye frame on kick has a message`() {
        val frame = assertIs<ServerFrame.Bye>(
            decodeServerFrame("""{"type":"bye","reason":"kicked","message":"The host removed you from this party."}"""),
        )
        assertEquals("kicked", frame.reason)
        assertEquals("The host removed you from this party.", frame.message)
    }

    @Test
    fun `activity frame`() {
        val frame = assertIs<ServerFrame.Activity>(
            decodeServerFrame("""{"type":"activity","action":"play","by":"Alice","detail":"Started playback","atMs":0}"""),
        )
        assertEquals("play", frame.action)
        assertEquals("Alice", frame.by)
        assertEquals("Started playback", frame.detail)
        assertEquals(0L, frame.atMs)
    }

    @Test
    fun `chat frame`() {
        val frame = assertIs<ServerFrame.Chat>(
            decodeServerFrame(
                """{"type":"chat","memberId":"ab12cd34ef56ab78","displayName":"Alice","text":"Hello everyone","atMs":0}""",
            ),
        )
        assertEquals("ab12cd34ef56ab78", frame.memberId)
        assertEquals("Alice", frame.displayName)
        assertEquals("Hello everyone", frame.text)
        assertEquals(0L, frame.atMs)
    }

    @Test
    fun `unknown type returns Unknown with the raw text`() {
        val text = """{"type":"future_frame","value":1}"""
        val frame = assertIs<ServerFrame.Unknown>(decodeServerFrame(text))
        assertEquals("future_frame", frame.type)
        assertEquals(text, frame.raw)
    }

    @Test
    fun `missing type returns Unknown`() {
        val text = """{"clientMs":1}"""
        val frame = assertIs<ServerFrame.Unknown>(decodeServerFrame(text))
        assertNull(frame.type)
        assertEquals(text, frame.raw)
    }

    @Test
    fun `malformed JSON returns Unknown with the raw text`() {
        val text = """{"type":"state", "playback":"""
        val frame = assertIs<ServerFrame.Unknown>(decodeServerFrame(text))
        assertNull(frame.type)
        assertEquals(text, frame.raw)
    }

    @Test
    fun `non-object JSON returns Unknown`() {
        val frame = assertIs<ServerFrame.Unknown>(decodeServerFrame("""[1,2,3]"""))
        assertNull(frame.type)
    }

    @Test
    fun `unknown extra fields are ignored`() {
        val frame = assertIs<ServerFrame.Chat>(
            decodeServerFrame(
                """{"type":"chat","memberId":"ab12cd34ef56ab78","displayName":"Alice",
                   "text":"hi","atMs":7,"serverVersion":"2","nested":{"a":1}}""",
            ),
        )
        assertEquals("hi", frame.text)
        assertEquals(7L, frame.atMs)
    }
}
