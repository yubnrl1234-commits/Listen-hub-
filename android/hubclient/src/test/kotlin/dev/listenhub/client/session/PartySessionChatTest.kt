package dev.listenhub.client.session

import dev.listenhub.client.crypto.Base64Url
import dev.listenhub.client.crypto.ChatCipher
import dev.listenhub.client.crypto.RoomKey
import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.FakeHubSocket
import dev.listenhub.client.net.FakeHubSocketFactory
import dev.listenhub.client.net.InMemoryKeyStore
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.protocol.CreateResponse
import dev.listenhub.client.protocol.JoinResponse
import dev.listenhub.client.protocol.ProtocolJson
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive

/** The encrypted chat extension of docs/PROTOCOL.md §13, driven by the fake socket. */
class PartySessionChatTest {
    private val address = ServerAddress.parse("http://localhost:8080")
    private val code = "ABC123"
    private val memberId = "m1"

    private class Fixture(
        val api: FakeHubApi,
        val factory: FakeHubSocketFactory,
        val store: InMemoryKeyStore,
        val session: PartySession,
    ) {
        val socket: FakeHubSocket get() = factory.current
        val key: RoomKey? get() = session.inviteLink()?.key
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

    private fun welcome(features: String = """["chat","chat-e2ee"]"""): String =
        """{"type":"welcome","you":${member()},"party":${party()},"serverMs":0,"features":$features}"""

    private fun createResponse() = ProtocolJson.decodeFromString(CreateResponse.serializer(), sessionBody())

    private fun joinResponse() = ProtocolJson.decodeFromString(JoinResponse.serializer(), sessionBody())

    /** A party that this device created, so it holds a fresh room key. */
    private suspend fun TestScope.createSession(
        plainChat: Boolean = false,
        features: String = """["chat","chat-e2ee"]""",
    ): Fixture {
        val api = FakeHubApi().apply { createResult = ApiResult.Success(createResponse()) }
        val factory = FakeHubSocketFactory()
        val store = InMemoryKeyStore()
        val session = PartySession(backgroundScope, api, factory, keyStore = store)
        assertIs<ApiResult.Success<PartySession>>(
            session.create(address, "Alice", deviceId = "d1", plainChat = plainChat),
        )
        factory.current.open()
        factory.current.deliver(welcome(features))
        return Fixture(api, factory, store, session)
    }

    /** A party that this device joined; the app stored [key] from the invite before the join. */
    private suspend fun TestScope.joinSession(
        key: RoomKey? = null,
        features: String = """["chat","chat-e2ee"]""",
    ): Fixture {
        val api = FakeHubApi().apply { joinResults += ApiResult.Success(joinResponse()) }
        val factory = FakeHubSocketFactory()
        val store = InMemoryKeyStore()
        val session = PartySession(backgroundScope, api, factory, keyStore = store)
        if (key != null) store.put(address, code, key)
        assertIs<ApiResult.Success<PartySession>>(session.join(address, code, "Bob", deviceId = "d2"))
        factory.current.open()
        factory.current.deliver(welcome(features))
        return Fixture(api, factory, store, session)
    }

    private fun sealedFrame(
        key: RoomKey,
        text: String,
        from: String = "m1",
        party: String = "ABC123",
    ): String {
        val sealed = assertIs<ChatCipher.EncryptResult.Ok>(ChatCipher.encrypt(text, party, from, key))
        return """{"type":"chat","memberId":"$from","displayName":"Alice","enc":1,""" +
            """"nonce":"${sealed.nonce}","ct":"${sealed.ct}","atMs":7}"""
    }

    @Test
    fun `a created party makes a key and an invite link`() = runTest {
        val fixture = createSession()
        assertEquals(RoomKeyState.HasKey, fixture.session.roomKeyState.value)
        assertEquals(ChatMode.Encrypted, fixture.session.chatMode.value)
        val link = assertNotNull(fixture.session.inviteLink())
        assertEquals(code, link.code)
        assertEquals(address.httpBaseUrl, link.server?.httpBaseUrl)
        assertNotNull(link.key)
        assertTrue(link.build().contains("#k="))
    }

    @Test
    fun `an encrypted send uses the frame and never the text field`() = runTest {
        val fixture = createSession()
        assertEquals(ChatResult.Sent, fixture.session.sendChat("  hello 👋  "))
        val frame = fixture.socket.sent.last()
        assertFalse(frame.contains("\"text\""), frame)
        assertTrue(frame.contains("\"enc\":1"), frame)
        assertTrue(frame.contains("\"type\":\"chat\""), frame)

        val json = Json.parseToJsonElement(frame) as JsonObject
        val nonce = json.getValue("nonce").jsonPrimitive.content
        val ct = json.getValue("ct").jsonPrimitive.content
        assertEquals(12, assertNotNull(Base64Url.decode(nonce)).size)
        assertEquals(
            ChatCipher.DecryptResult.Ok("hello 👋"),
            ChatCipher.decrypt(nonce, ct, code, memberId, assertNotNull(fixture.key)),
        )
    }

    @Test
    fun `an encrypted message from another member is decrypted`() = runTest {
        val key = RoomKey.generate()
        val fixture = joinSession(key)
        fixture.socket.deliver(sealedFrame(key, "good evening"))
        val message = fixture.session.chat.value.single()
        assertEquals("good evening", message.text)
        assertEquals(ChatKind.Encrypted, message.kind)
        assertEquals("Alice", message.displayName)
        assertEquals(7L, message.atMs)
    }

    @Test
    fun `a plaintext message is flagged plain`() = runTest {
        val fixture = createSession()
        fixture.socket.deliver(
            """{"type":"chat","memberId":"m2","displayName":"Bob","text":"hello all","atMs":3}""",
        )
        val message = fixture.session.chat.value.single()
        assertEquals("hello all", message.text)
        assertEquals(ChatKind.Plain, message.kind)
        assertTrue(message.isPlain)
    }

    @Test
    fun `bidi override characters are removed from plain and encrypted text`() = runTest {
        val fixture = createSession()
        fixture.socket.deliver(
            "{\"type\":\"chat\",\"memberId\":\"m2\",\"displayName\":\"Bob\"," +
                "\"text\":\"a\u202Eb\u2066c\u2069d\u202Ae\u202Cf\u2067g\",\"atMs\":3}",
        )
        val key = assertNotNull(fixture.key)
        fixture.socket.deliver(sealedFrame(key, "se\u202Ecret\u2066 text"))
        val chat = fixture.session.chat.value
        assertEquals("abcdefg", chat[0].text)
        assertEquals("secret text", chat[1].text)
    }

    @Test
    fun `no key means ChatNeedsKey and nothing is sent`() = runTest {
        val fixture = joinSession(key = null)
        assertEquals(RoomKeyState.NoKey, fixture.session.roomKeyState.value)
        assertEquals(ChatResult.ChatNeedsKey, fixture.session.sendChat("hello"))
        assertTrue(fixture.socket.sent.isEmpty())
    }

    @Test
    fun `a server without chat-e2ee never gets a downgrade`() = runTest {
        val fixture = joinSession(RoomKey.generate(), features = """["chat"]""")
        assertEquals(ChatMode.Encrypted, fixture.session.chatMode.value)
        assertEquals(ChatResult.EncryptionUnavailable, fixture.session.sendChat("hello"))
        assertTrue(fixture.socket.sent.isEmpty())
    }

    @Test
    fun `plain mode sends the plaintext frame`() = runTest {
        val fixture = createSession(plainChat = true, features = """["chat"]""")
        assertEquals(RoomKeyState.NoKey, fixture.session.roomKeyState.value)
        assertEquals(ChatMode.Plain, fixture.session.chatMode.value)
        assertNull(fixture.session.inviteLink())
        assertEquals(ChatResult.Sent, fixture.session.sendChat("  plain hello  "))
        assertEquals("""{"type":"chat","text":"plain hello"}""", fixture.socket.sent.last())
    }

    @Test
    fun `without a key the text still passes the local checks`() = runTest {
        val fixture = joinSession(key = null)
        assertEquals(ChatResult.ChatEmpty, fixture.session.sendChat("   "))
        assertEquals(ChatResult.ChatTooLong, fixture.session.sendChat("a".repeat(301)))
    }

    @Test
    fun `an unreadable message is kept and setKey reads it`() = runTest {
        val key = RoomKey.generate()
        val fixture = joinSession(key = null)
        fixture.socket.deliver(sealedFrame(key, "later"))
        val waiting = fixture.session.chat.value.single()
        assertNull(waiting.text)
        assertEquals(ChatKind.Unreadable(UnreadableReason.NoKey), waiting.kind)

        fixture.session.setKey(key)
        runCurrent()

        assertEquals(RoomKeyState.HasKey, fixture.session.roomKeyState.value)
        assertEquals(ChatMode.Encrypted, fixture.session.chatMode.value)
        assertEquals(key, fixture.store.get(address, code))
        assertEquals("later", fixture.session.chat.value.single().text)
        assertEquals(ChatKind.Encrypted, fixture.session.chat.value.single().kind)
    }

    @Test
    fun `a wrong key shows AuthFailed and a later right key reads the message`() = runTest {
        val key = RoomKey.generate()
        val fixture = joinSession(RoomKey.generate())
        fixture.socket.deliver(sealedFrame(key, "hidden"))
        assertEquals(
            ChatKind.Unreadable(UnreadableReason.AuthFailed),
            fixture.session.chat.value.single().kind,
        )

        fixture.session.setKey(key)
        assertEquals("hidden", fixture.session.chat.value.single().text)
    }

    @Test
    fun `a malformed frame is BadFormat and never throws`() = runTest {
        val fixture = createSession()
        fixture.socket.deliver("""{"type":"chat","memberId":"m1","enc":1,"nonce":"x","ct":"y","atMs":1}""")
        fixture.socket.deliver("""{"type":"chat","memberId":"m1","enc":1,"atMs":2}""")
        val chat = fixture.session.chat.value
        assertEquals(2, chat.size)
        assertEquals(ChatKind.Unreadable(UnreadableReason.BadFormat), chat[0].kind)
        assertEquals(ChatKind.Unreadable(UnreadableReason.BadFormat), chat[1].kind)
    }

    @Test
    fun `a replayed frame is dropped`() = runTest {
        val key = RoomKey.generate()
        val fixture = joinSession(key)
        val frame = sealedFrame(key, "once")
        fixture.socket.deliver(frame)
        fixture.socket.deliver(frame)
        assertEquals(1, fixture.session.chat.value.size)
        assertEquals("once", fixture.session.chat.value.single().text)
    }

    @Test
    fun `an unreadable frame is also counted once`() = runTest {
        val fixture = joinSession(key = null)
        val frame = sealedFrame(RoomKey.generate(), "lost key")
        fixture.socket.deliver(frame)
        fixture.socket.deliver(frame)
        assertEquals(1, fixture.session.chat.value.size)
    }

    @Test
    fun `leaving removes the stored key`() = runTest {
        val fixture = createSession()
        assertNotNull(fixture.store.get(address, code))
        fixture.session.leave()
        runCurrent()
        assertNull(fixture.store.get(address, code))
        assertEquals(RoomKeyState.NoKey, fixture.session.roomKeyState.value)
    }

    @Test
    fun `the key survives a short network gap`() = runTest {
        val fixture = createSession()
        fixture.socket.drop()
        runCurrent()
        assertIs<ConnectionState.Reconnecting>(fixture.session.connection.value)
        assertNotNull(fixture.store.get(address, code))
    }

    @Test
    fun `clearKey forgets the key and older messages stay readable`() = runTest {
        val fixture = createSession()
        fixture.socket.deliver(sealedFrame(assertNotNull(fixture.key), "read already"))
        assertEquals("read already", fixture.session.chat.value.single().text)
        fixture.session.clearKey()
        assertEquals(RoomKeyState.NoKey, fixture.session.roomKeyState.value)
        assertEquals("read already", fixture.session.chat.value.single().text)
        assertEquals(ChatResult.ChatNeedsKey, fixture.session.sendChat("later"))
    }

    @Test
    fun `the new chat error frames surface like the other chat errors`() = runTest {
        val fixture = createSession()
        val events = mutableListOf<SessionEvent>()
        backgroundScope.launch(kotlinx.coroutines.test.UnconfinedTestDispatcher(testScheduler)) {
            fixture.session.events.collect { events += it }
        }
        runCurrent()
        fixture.socket.deliver("""{"type":"error","error":"chat_invalid","message":"Bad frame."}""")
        fixture.socket.deliver("""{"type":"error","error":"chat_plaintext_refused","message":"Plain chat is off."}""")
        runCurrent()
        val codes = events.filterIsInstance<SessionEvent.Error>().map { it.code }
        assertEquals(listOf("chat_invalid", "chat_plaintext_refused"), codes)
    }
}
