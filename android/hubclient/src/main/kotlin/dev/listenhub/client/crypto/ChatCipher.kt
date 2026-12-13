package dev.listenhub.client.crypto

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * AES-256-GCM for one chat message, as docs/PROTOCOL.md §13 describes it.
 *
 * The plaintext is the trimmed message. The associated data is the UTF-8 string
 * `"lh1|" + party code + "|" + sender member id`, so a ciphertext cannot move
 * to another party, another member or another protocol version. The frame
 * carries `ct` as the ciphertext followed by the 16-byte tag.
 *
 * Nothing here logs: a key, a nonce and a ciphertext stay out of log lines.
 */
public object ChatCipher {
    public const val DEFAULT_MAX_BYTES: Int = 1280
    public const val MAX_CODE_POINTS: Int = 300
    public const val NONCE_BYTES: Int = 12
    public const val TAG_BYTES: Int = 16
    public const val AAD_PREFIX: String = "lh1|"

    private const val TRANSFORMATION = "AES/GCM/NoPadding"

    /** The result of [encrypt]. */
    public sealed interface EncryptResult {
        /** The frame values: unpadded base64url, no key and no plaintext. */
        public data class Ok(public val nonce: String, public val ct: String) : EncryptResult

        /** The text is empty after trimming. */
        public data object Empty : EncryptResult

        /** The text is longer than [MAX_CODE_POINTS] Unicode code points. */
        public data object TooLong : EncryptResult

        /** The UTF-8 bytes plus the tag would exceed the server's byte limit. */
        public data object TooLarge : EncryptResult
    }

    /** Why a ciphertext could not be read. */
    public enum class FailureReason {
        /** A nonce or a ciphertext that is not unpadded base64url of the right size. */
        BadFormat,

        /** The tag did not verify: a wrong key, or a changed party code, member id or byte. */
        AuthFailed,
    }

    /** The result of [decrypt]. */
    public sealed interface DecryptResult {
        public data class Ok(public val text: String) : DecryptResult
        public data class Failure(public val reason: FailureReason) : DecryptResult
    }

    /**
     * Encrypts [text] for one party and one sender.
     *
     * @param maxBytes the server's `chat_e2ee_max_bytes`, tag included (default 1280).
     */
    public fun encrypt(
        text: String,
        partyCode: String,
        senderMemberId: String,
        key: RoomKey,
        maxBytes: Int = DEFAULT_MAX_BYTES,
        random: SecureRandom = SecureRandom(),
    ): EncryptResult {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return EncryptResult.Empty
        if (trimmed.codePointCount(0, trimmed.length) > MAX_CODE_POINTS) return EncryptResult.TooLong
        val plain = trimmed.toByteArray(StandardCharsets.UTF_8)
        if (plain.size + TAG_BYTES > maxBytes) return EncryptResult.TooLarge

        val nonce = ByteArray(NONCE_BYTES)
        random.nextBytes(nonce)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(
            Cipher.ENCRYPT_MODE,
            SecretKeySpec(key.copyBytes(), "AES"),
            GCMParameterSpec(TAG_BYTES * 8, nonce),
        )
        cipher.updateAAD(associatedData(partyCode, senderMemberId))
        val sealed = cipher.doFinal(plain)
        return EncryptResult.Ok(Base64Url.encode(nonce), Base64Url.encode(sealed))
    }

    /** Reads one frame. Never throws: bad input gives [DecryptResult.Failure]. */
    public fun decrypt(
        nonce: String,
        ct: String,
        partyCode: String,
        senderMemberId: String,
        key: RoomKey,
    ): DecryptResult {
        val nonceBytes = Base64Url.decode(nonce) ?: return badFormat()
        if (nonceBytes.size != NONCE_BYTES) return badFormat()
        val sealed = Base64Url.decode(ct) ?: return badFormat()
        if (sealed.size < TAG_BYTES) return badFormat()
        val cipher = try {
            Cipher.getInstance(TRANSFORMATION)
        } catch (error: Exception) {
            return badFormat()
        }
        val plain = try {
            cipher.init(
                Cipher.DECRYPT_MODE,
                SecretKeySpec(key.copyBytes(), "AES"),
                GCMParameterSpec(TAG_BYTES * 8, nonceBytes),
            )
            cipher.updateAAD(associatedData(partyCode, senderMemberId))
            cipher.doFinal(sealed)
        } catch (error: Exception) {
            // AEADBadTagException is the normal case; a provider error is no better.
            return DecryptResult.Failure(FailureReason.AuthFailed)
        }
        val text = utf8(plain) ?: return badFormat()
        return DecryptResult.Ok(text)
    }

    /** The UTF-8 associated data of one party and one sender. */
    public fun associatedData(partyCode: String, senderMemberId: String): ByteArray =
        "$AAD_PREFIX$partyCode|$senderMemberId".toByteArray(StandardCharsets.UTF_8)

    private fun badFormat(): DecryptResult.Failure =
        DecryptResult.Failure(FailureReason.BadFormat)

    private fun utf8(bytes: ByteArray): String? = try {
        StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(bytes))
            .toString()
    } catch (error: CharacterCodingException) {
        null
    }
}
