package dev.listenhub.client.crypto

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive

class ChatCipherTest {
    private val key = RoomKey.fromBytes(ByteArray(32) { it.toByte() })
    private val party = "ABC123"
    private val member = "m1"

    private fun encrypt(text: String, maxBytes: Int = ChatCipher.DEFAULT_MAX_BYTES): ChatCipher.EncryptResult =
        ChatCipher.encrypt(text, party, member, key, maxBytes)

    private fun ok(text: String, maxBytes: Int = ChatCipher.DEFAULT_MAX_BYTES): ChatCipher.EncryptResult.Ok =
        assertIs<ChatCipher.EncryptResult.Ok>(encrypt(text, maxBytes))

    private fun failure(nonce: String, ct: String, partyCode: String = party, memberId: String = member) =
        assertIs<ChatCipher.DecryptResult.Failure>(
            ChatCipher.decrypt(nonce, ct, partyCode, memberId, key),
        )

    @Test
    fun `round trip with ascii`() {
        val sealed = ok("  hello there  ")
        val nonceBytes = assertNotNull(Base64Url.decode(sealed.nonce))
        assertEquals(ChatCipher.NONCE_BYTES, nonceBytes.size)
        assertTrue(ChatCipher.decrypt(sealed.nonce, sealed.ct, party, member, key) == ChatCipher.DecryptResult.Ok("hello there"))
    }

    @Test
    fun `round trip with unicode and emoji`() {
        val text = "Grüße, 世界! 👋🏽 — ñ"
        val sealed = ok(text)
        assertEquals(ChatCipher.DecryptResult.Ok(text), ChatCipher.decrypt(sealed.nonce, sealed.ct, party, member, key))
    }

    @Test
    fun `the ciphertext is the plaintext plus a 16-byte tag`() {
        val sealed = ok("abc")
        val bytes = assertNotNull(Base64Url.decode(sealed.ct))
        assertEquals(3 + ChatCipher.TAG_BYTES, bytes.size)
    }

    @Test
    fun `each call uses a fresh nonce`() {
        val first = ok("same")
        val second = ok("same")
        assertTrue(first.nonce != second.nonce)
        assertTrue(first.ct != second.ct)
    }

    @Test
    fun `a nonce is 12 random bytes`() {
        val nonces = (1..32).map { ok("x").nonce }.toSet()
        assertEquals(32, nonces.size)
    }

    @Test
    fun `empty text is refused`() {
        assertEquals(ChatCipher.EncryptResult.Empty, encrypt(""))
        assertEquals(ChatCipher.EncryptResult.Empty, encrypt("   \n\t "))
    }

    @Test
    fun `exactly 300 code points is accepted and 301 is refused`() {
        assertIs<ChatCipher.EncryptResult.Ok>(encrypt("a".repeat(300)))
        assertEquals(ChatCipher.EncryptResult.TooLong, encrypt("a".repeat(301)))
        // A singleton emoji is one code point but four UTF-8 bytes.
        assertIs<ChatCipher.EncryptResult.Ok>(encrypt("👋".repeat(300)))
        assertEquals(ChatCipher.EncryptResult.TooLong, encrypt("👋".repeat(301)))
    }

    @Test
    fun `exactly the byte limit is accepted and one byte more is refused`() {
        // 48 bytes with a 16-byte tag means a 32-byte plaintext.
        assertIs<ChatCipher.EncryptResult.Ok>(encrypt("a".repeat(32), maxBytes = 48))
        assertEquals(ChatCipher.EncryptResult.TooLarge, encrypt("a".repeat(33), maxBytes = 48))
        assertEquals(ChatCipher.EncryptResult.TooLarge, encrypt("👋".repeat(9), maxBytes = 48))
        assertIs<ChatCipher.EncryptResult.Ok>(encrypt("👋".repeat(8), maxBytes = 48))
    }

    @Test
    fun `the default byte limit is the server default`() {
        assertEquals(1280, ChatCipher.DEFAULT_MAX_BYTES)
        // 300 four-byte emoji are 1200 bytes, so they fit under the default limit.
        assertIs<ChatCipher.EncryptResult.Ok>(encrypt("\uD83D\uDC4B".repeat(300)))
        // A smaller limit is refused even when the code point count is fine.
        assertEquals(ChatCipher.EncryptResult.TooLarge, encrypt("a", maxBytes = 16))
    }

    @Test
    fun `tampering with the member id, the party code or one byte fails with AuthFailed`() {
        val sealed = ok("attack at dawn")
        assertEquals(ChatCipher.FailureReason.AuthFailed, failure(sealed.nonce, sealed.ct, memberId = "m2").reason)
        assertEquals(ChatCipher.FailureReason.AuthFailed, failure(sealed.nonce, sealed.ct, partyCode = "XYZ999").reason)

        val bytes = assertNotNull(Base64Url.decode(sealed.ct))
        for (index in bytes.indices) {
            val changed = bytes.copyOf()
            changed[index] = (changed[index].toInt() xor 0x01).toByte()
            assertEquals(
                ChatCipher.FailureReason.AuthFailed,
                failure(sealed.nonce, Base64Url.encode(changed)).reason,
                "byte $index",
            )
        }
    }

    @Test
    fun `tampering with the nonce fails with AuthFailed`() {
        val sealed = ok("hello")
        val nonce = assertNotNull(Base64Url.decode(sealed.nonce))
        nonce[0] = (nonce[0].toInt() xor 0x01).toByte()
        assertEquals(ChatCipher.FailureReason.AuthFailed, failure(Base64Url.encode(nonce), sealed.ct).reason)
    }

    @Test
    fun `a wrong key fails with AuthFailed`() {
        val sealed = ok("hello")
        val other = RoomKey.fromBytes(ByteArray(32) { 7 })
        val result = ChatCipher.decrypt(sealed.nonce, sealed.ct, party, member, other)
        assertEquals(ChatCipher.DecryptResult.Failure(ChatCipher.FailureReason.AuthFailed), result)
    }

    @Test
    fun `bad base64url, a wrong nonce size and a short ciphertext are BadFormat`() {
        val sealed = ok("hello")
        assertEquals(ChatCipher.FailureReason.BadFormat, failure("not base64!", sealed.ct).reason)
        assertEquals(ChatCipher.FailureReason.BadFormat, failure(sealed.nonce + "=", sealed.ct).reason)
        assertEquals(ChatCipher.FailureReason.BadFormat, failure(Base64Url.encode(ByteArray(11)), sealed.ct).reason)
        assertEquals(ChatCipher.FailureReason.BadFormat, failure(Base64Url.encode(ByteArray(13)), sealed.ct).reason)
        assertEquals(ChatCipher.FailureReason.BadFormat, failure(sealed.nonce, Base64Url.encode(ByteArray(15))).reason)
        assertEquals(ChatCipher.FailureReason.BadFormat, failure(sealed.nonce, "").reason)
    }

    @Test
    fun `decrypt never throws`() {
        assertIs<ChatCipher.DecryptResult.Failure>(ChatCipher.decrypt("", "", "", "", key))
        assertIs<ChatCipher.DecryptResult.Failure>(ChatCipher.decrypt("A", "A", party, member, key))
    }

    @Test
    fun `the associated data is the documented string`() {
        assertEquals("lh1|ABC123|m1", String(ChatCipher.associatedData(party, member), Charsets.UTF_8))
    }

    @Test
    fun `the shared vector from docs is reproduced`() {
        val file = File("../docs/e2ee-test-vector.json")
        assertTrue(file.isFile, "missing ${file.absolutePath}")
        val vector = Json.parseToJsonElement(file.readText()) as JsonObject
        fun field(name: String) = vector.getValue(name).jsonPrimitive.content

        val vectorKey = assertNotNull(RoomKey.fromBase64Url(field("key")))
        val fixed = object : java.security.SecureRandom() {
            override fun nextBytes(bytes: ByteArray) {
                val nonce = assertNotNull(Base64Url.decode(field("nonce")))
                nonce.copyInto(bytes)
            }
        }
        val sealed = assertIs<ChatCipher.EncryptResult.Ok>(
            ChatCipher.encrypt(
                text = field("plaintext"),
                partyCode = field("partyCode"),
                senderMemberId = field("memberId"),
                key = vectorKey,
                maxBytes = 1280,
                random = fixed,
            ),
        )
        assertEquals(field("nonce"), sealed.nonce)
        assertEquals(field("ct"), sealed.ct)
        assertEquals(
            ChatCipher.DecryptResult.Ok(field("plaintext")),
            ChatCipher.decrypt(field("nonce"), field("ct"), field("partyCode"), field("memberId"), vectorKey),
        )
    }
}
