package dev.listenhub.client.crypto

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class Base64UrlTest {

    @Test
    fun `encodes and decodes every tail length`() {
        for (size in 0..40) {
            val bytes = ByteArray(size) { (it * 7 + 3).toByte() }
            val text = Base64Url.encode(bytes)
            assertTrue(!text.contains('='), "padding in $text")
            assertTrue(!text.contains('+') && !text.contains('/'), "not url-safe: $text")
            assertContentEquals(bytes, Base64Url.decode(text), "round trip of $size bytes")
        }
    }

    @Test
    fun `uses the url-safe alphabet`() {
        val bytes = byteArrayOf(0xfb.toByte(), 0xff.toByte(), 0xbf.toByte())
        assertEquals("-_-_", Base64Url.encode(bytes))
    }

    @Test
    fun `rejects padding`() {
        assertNull(Base64Url.decode("AA=="))
        assertNull(Base64Url.decode("AA="))
        assertNull(Base64Url.decode("="))
    }

    @Test
    fun `rejects characters outside the alphabet`() {
        assertNull(Base64Url.decode("AA+A"))
        assertNull(Base64Url.decode("AA/A"))
        assertNull(Base64Url.decode("AA A"))
        assertNull(Base64Url.decode("AA.A"))
        assertNull(Base64Url.decode("AAé"))
    }

    @Test
    fun `rejects a length that base64 cannot produce`() {
        assertNull(Base64Url.decode("A"))
        assertNull(Base64Url.decode("AAAAA"))
        assertNull(Base64Url.decode("AAAAAAAAA"))
        // Seven characters are five bytes with two spare bits: a valid length.
        assertEquals(5, Base64Url.decode("AAAAAAA")?.size)
    }

    @Test
    fun `rejects non-zero trailing bits`() {
        // Two characters carry 4 spare bits; three carry 2.
        assertContentEquals(byteArrayOf(0), Base64Url.decode("AA"))
        assertNull(Base64Url.decode("AB"))
        assertContentEquals(byteArrayOf(0, 0), Base64Url.decode("AAA"))
        assertNull(Base64Url.decode("AAB"))
    }

    @Test
    fun `an empty text is an empty byte array`() {
        assertContentEquals(ByteArray(0), Base64Url.decode(""))
    }
}
