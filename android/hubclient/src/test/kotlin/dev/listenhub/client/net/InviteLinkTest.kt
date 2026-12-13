package dev.listenhub.client.net

import dev.listenhub.client.crypto.RoomKey
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl
import okhttp3.OkHttpClient

class InviteLinkTest {
    private val key = RoomKey.fromBase64Url("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")!!
    private val address = ServerAddress.parse("https://hub.example.test/base")

    private fun ok(text: String): InviteLink {
        val result = InviteLink.parse(text)
        return assertIs<InviteResult.Ok>(result, "parse of $text gave $result").link
    }

    @Test
    fun `build writes the canonical form`() {
        val link = InviteLink("ABC123", address, key)
        assertEquals(
            "listenhub://join?code=ABC123&server=https%3A%2F%2Fhub.example.test%2Fbase#k=${key.toBase64Url()}",
            link.build(),
        )
    }

    @Test
    fun `build without a server or a key omits both`() {
        assertEquals("listenhub://join?code=ABC123", InviteLink("ABC123").build())
        assertEquals("listenhub://join?code=ABC123&server=https%3A%2F%2Fhub.example.test%2Fbase",
            InviteLink("ABC123", address).build())
    }

    @Test
    fun `the canonical form round trips through parse`() {
        val original = InviteLink("ABC123", address, key)
        val parsed = ok(original.build())
        assertEquals("ABC123", parsed.code)
        assertEquals(address.httpBaseUrl, parsed.server?.httpBaseUrl)
        assertEquals(key, parsed.key)
    }

    @Test
    fun `the older party link is still accepted`() {
        val parsed = ok("bitchord://party/abc-123?server=https%3A%2F%2Fhub.test")
        assertEquals("ABC123", parsed.code)
        assertEquals("https://hub.test", parsed.server?.httpBaseUrl)
        assertNull(parsed.key)
    }

    @Test
    fun `the intent form of the older link is accepted`() {
        val parsed = ok("intent://party/oxyz12?server=http://192.168.1.5:8000#Intent;scheme=bitchord;end")
        assertEquals("0XYZ12", parsed.code)
        assertEquals("http://192.168.1.5:8000", parsed.server?.httpBaseUrl)
    }

    @Test
    fun `a server invite path is accepted`() {
        val parsed = ok("https://hub.example.test/invite/ABC123#k=${key.toBase64Url()}")
        assertEquals("ABC123", parsed.code)
        assertEquals("https://hub.example.test", parsed.server?.httpBaseUrl)
        assertEquals(key, parsed.key)
    }

    @Test
    fun `a bare code is accepted and normalized`() {
        val parsed = ok(" abc-123 ")
        assertEquals("ABC123", parsed.code)
        assertNull(parsed.server)
        assertNull(parsed.key)
        assertEquals("1100", InviteLink.normalizeCode("i1o0"))
        assertEquals("ABC123", InviteLink.normalizeCode(" abc-123 "))
    }

    @Test
    fun `an invalid or truncated key is reported, not ignored`() {
        val text = key.toBase64Url()
        for (bad in listOf(text.dropLast(1), "$text=", "", "not a key", text + "AA")) {
            val result = InviteLink.parse("listenhub://join?code=ABC123#k=$bad")
            assertEquals(InviteResult.InviteKeyInvalid, result, "key [$bad]")
        }
        assertTrue(hasInvalidInviteKey("listenhub://join?code=ABC123#k=short"))
        assertFalse(hasInvalidInviteKey("listenhub://join?code=ABC123"))
    }

    @Test
    fun `text that is neither a code nor a link is not a link`() {
        assertEquals(InviteResult.NotALink, InviteLink.parse(""))
        assertEquals(InviteResult.NotALink, InviteLink.parse("https://hub.example.test/other"))
        assertEquals(InviteResult.NotALink, InviteLink.parse("two words"))
    }

    @Test
    fun `parseRoomKey reads a key from a link, a fragment and a bare key`() {
        val text = key.toBase64Url()
        assertEquals(key, parseRoomKey("listenhub://join?code=ABC123#k=$text"))
        assertEquals(key, parseRoomKey("#k=$text"))
        assertEquals(key, parseRoomKey("k=$text"))
        assertEquals(key, parseRoomKey(text))
        assertNull(parseRoomKey("ABC123"))
        assertNull(parseRoomKey("#k=broken"))
    }

    @Test
    fun `a link with a key keeps the key out of every REST and socket URL`() = runBlocking {
        val link = ok(InviteLink("ABC123", address, key).build())
        val server = assertNotNull(link.server)
        val keyText = key.toBase64Url()

        val restUrls = mutableListOf<HttpUrl>()
        val restClient = OkHttpClient.Builder()
            .addInterceptor { chain ->
                restUrls += chain.request().url
                chain.proceed(chain.request())
            }
            .build()
        val api = HubApi(restClient)
        // The calls fail to connect; only their URLs matter here.
        api.preview(server, link.code)
        api.join(server, link.code, TestIdentities.bob())

        val socketUrls = mutableListOf<HttpUrl>()
        val socketHeaders = mutableListOf<String>()
        val socketClient = OkHttpClient.Builder()
            .addInterceptor { chain ->
                socketUrls += chain.request().url
                socketHeaders += chain.request().header("Authorization").orEmpty()
                chain.proceed(chain.request())
            }
            .build()
        OkHttpHubSocketFactory(socketClient).create().connect(
            server.webSocketUrl(link.code),
            "tok_secret",
            object : HubSocket.Listener {
                override fun onOpen() = Unit
                override fun onMessage(text: String) = Unit
                override fun onClosed(code: Int, reason: String) = Unit
                override fun onFailure(cause: Throwable) = Unit
            },
        )

        // The WebSocket upgrade runs on the client's dispatcher.
        val deadline = System.currentTimeMillis() + 5_000
        while (socketUrls.isEmpty() && System.currentTimeMillis() < deadline) Thread.sleep(20)

        assertEquals(2, restUrls.size)
        assertEquals(1, socketUrls.size, "no WebSocket request was recorded")
        (restUrls + socketUrls).forEach { url ->
            assertNull(url.encodedFragment, "$url has a fragment")
            assertFalse(url.toString().contains(keyText), "$url carries the key")
            assertFalse(url.queryParameterNames.contains("k"), "$url carries a k parameter")
        }
        assertEquals("Bearer tok_secret", socketHeaders.single())
        assertFalse(socketHeaders.single().contains(keyText))
    }
}
