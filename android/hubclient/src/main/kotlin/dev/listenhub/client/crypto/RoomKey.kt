package dev.listenhub.client.crypto

import java.security.SecureRandom

/**
 * The 32-byte room key of an encrypted party.
 *
 * The key never goes to the server: it travels only in the invite link fragment
 * (`#k=`). [toString] names the key and never prints its bytes, so a key cannot
 * reach a log line by accident.
 */
public class RoomKey private constructor(private val bytes: ByteArray) {

    init {
        require(bytes.size == SIZE) { "a room key is $SIZE bytes" }
    }

    /** The key as unpadded base64url, the form the invite link fragment carries. */
    public fun toBase64Url(): String = Base64Url.encode(bytes)

    /** A copy of the key bytes, for a cipher call. */
    internal fun copyBytes(): ByteArray = bytes.copyOf()

    override fun equals(other: Any?): Boolean = other is RoomKey && bytes.contentEquals(other.bytes)

    override fun hashCode(): Int = bytes.contentHashCode()

    override fun toString(): String = "RoomKey($SIZE bytes)"

    public companion object {
        public const val SIZE: Int = 32

        /** 32 random bytes from [random]. */
        public fun generate(random: SecureRandom = SecureRandom()): RoomKey {
            val bytes = ByteArray(SIZE)
            random.nextBytes(bytes)
            return RoomKey(bytes)
        }

        /** A key from exactly [SIZE] bytes. Throws when the size is wrong. */
        public fun fromBytes(bytes: ByteArray): RoomKey = RoomKey(bytes.copyOf())

        /** A key from unpadded base64url, or null when the text or the length is wrong. */
        public fun fromBase64Url(text: String): RoomKey? {
            val decoded = Base64Url.decode(text.trim()) ?: return null
            if (decoded.size != SIZE) return null
            return RoomKey(decoded)
        }
    }
}
