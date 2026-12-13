package dev.listenhub.client.crypto

import java.security.SecureRandom
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RoomKeyTest {

    @Test
    fun `generate gives 32 random bytes in two different keys`() {
        val first = RoomKey.generate()
        val second = RoomKey.generate()
        assertEquals(RoomKey.SIZE, first.copyBytes().size)
        assertNotEquals(first, second)
    }

    @Test
    fun `generate uses the injected random`() {
        val random = SecureRandom.getInstance("SHA1PRNG").apply { setSeed(42L) }
        val first = RoomKey.generate(random)
        val random2 = SecureRandom.getInstance("SHA1PRNG").apply { setSeed(42L) }
        val second = RoomKey.generate(random2)
        assertEquals(first, second)
    }

    @Test
    fun `equals is by content`() {
        val bytes = ByteArray(32) { it.toByte() }
        val first = RoomKey.fromBytes(bytes)
        val second = RoomKey.fromBytes(bytes.copyOf())
        assertEquals(first, second)
        assertEquals(first.hashCode(), second.hashCode())
        assertNotEquals(first, RoomKey.fromBytes(ByteArray(32) { (it + 1).toByte() }))
    }

    @Test
    fun `fromBytes copies the array`() {
        val bytes = ByteArray(32) { 0 }
        val key = RoomKey.fromBytes(bytes)
        bytes[0] = 9
        assertEquals(0, key.copyBytes()[0].toInt())
    }

    @Test
    fun `base64url round trip`() {
        val key = RoomKey.generate()
        val text = key.toBase64Url()
        assertTrue(!text.contains('='))
        assertEquals(key, RoomKey.fromBase64Url(text))
    }

    @Test
    fun `fromBase64Url rejects a truncated, padded or foreign key`() {
        val text = RoomKey.generate().toBase64Url()
        assertNull(RoomKey.fromBase64Url(text.dropLast(1)))
        assertNull(RoomKey.fromBase64Url("$text="))
        assertNull(RoomKey.fromBase64Url(text + "AA"))
        assertNull(RoomKey.fromBase64Url(""))
        assertNull(RoomKey.fromBase64Url("+".repeat(43)))
    }

    @Test
    fun `toString never prints the bytes`() {
        val text = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
        val key = RoomKey.fromBase64Url(text)!!
        val shown = key.toString()
        assertTrue(!shown.contains(text))
        assertTrue(!shown.contains("AAECAwQF"))
        assertEquals("RoomKey(32 bytes)", shown)
    }
}
