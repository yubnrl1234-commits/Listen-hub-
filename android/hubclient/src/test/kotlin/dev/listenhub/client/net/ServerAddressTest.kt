package dev.listenhub.client.net

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class ServerAddressTest {
    @Test
    fun `keeps a plain https address`() {
        val address = ServerAddress.parse("https://hub.example.test")
        assertEquals("https", address.scheme)
        assertEquals("hub.example.test", address.authority)
        assertEquals("", address.basePath)
        assertEquals("https://hub.example.test", address.httpBaseUrl)
        assertEquals("wss://hub.example.test", address.webSocketBaseUrl)
    }

    @Test
    fun `accepts http and derives ws`() {
        val address = ServerAddress.parse("http://127.0.0.1:8080/")
        assertEquals("http://127.0.0.1:8080", address.httpBaseUrl)
        assertEquals("ws://127.0.0.1:8080", address.webSocketBaseUrl)
    }

    @Test
    fun `keeps a path without the trailing slash`() {
        val address = ServerAddress.parse("https://hub.example.test/listen/")
        assertEquals("https://hub.example.test/listen", address.httpBaseUrl)
        assertEquals("wss://hub.example.test/listen/ws/parties/ABC123", address.webSocketUrl("ABC123"))
    }

    @Test
    fun `trims spaces and lowercases the host`() {
        val address = ServerAddress.parse("  HTTPS://Hub.Example.TEST  ")
        assertEquals("hub.example.test", address.authority)
        assertEquals("https", address.scheme)
    }

    @Test
    fun `builds REST and socket URLs from the base path`() {
        val address = ServerAddress.parse("http://example.test:9000/app")
        assertEquals("http://example.test:9000/app/api/parties", address.restUrl("/api/parties"))
        assertEquals("ws://example.test:9000/app/ws/parties/XYZ789", address.webSocketUrl("XYZ789"))
    }

    @Test
    fun `rejects an empty address`() {
        val error = assertFailsWith<InvalidServerAddress> { ServerAddress.parse("   ") }
        assertTrue(error.message!!.contains("server address"))
    }

    @Test
    fun `rejects a missing scheme`() {
        assertFailsWith<InvalidServerAddress> { ServerAddress.parse("hub.example.test") }
    }

    @Test
    fun `rejects other schemes`() {
        assertFailsWith<InvalidServerAddress> { ServerAddress.parse("ws://hub.example.test") }
        assertFailsWith<InvalidServerAddress> { ServerAddress.parse("ftp://hub.example.test") }
        assertFailsWith<InvalidServerAddress> { ServerAddress.parse("bitchord://party/ABC123") }
    }

    @Test
    fun `rejects an empty host`() {
        assertFailsWith<InvalidServerAddress> { ServerAddress.parse("http://") }
        assertFailsWith<InvalidServerAddress> { ServerAddress.parse("https:///path") }
    }

    @Test
    fun `rejects a query and a fragment`() {
        assertFailsWith<InvalidServerAddress> { ServerAddress.parse("https://hub.example.test/?a=1") }
        assertFailsWith<InvalidServerAddress> { ServerAddress.parse("https://hub.example.test/#x") }
    }
}
