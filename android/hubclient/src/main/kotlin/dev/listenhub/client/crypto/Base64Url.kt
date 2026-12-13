package dev.listenhub.client.crypto

/**
 * Strict base64url with no padding, as the protocol writes keys and ciphertext.
 *
 * The app supports API 24, and `java.util.Base64` needs API 26, so the module
 * carries this small codec. [decode] accepts only the 64 url-safe characters,
 * rejects padding, rejects a length that base64 cannot produce and rejects a
 * final group with non-zero trailing bits.
 */
public object Base64Url {
    private const val ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

    private val REVERSE = IntArray(128) { -1 }.also { table ->
        ALPHABET.forEachIndexed { index, char -> table[char.code] = index }
    }

    /** The url-safe text of [bytes], without padding. */
    public fun encode(bytes: ByteArray): String {
        val out = StringBuilder((bytes.size * 4 + 2) / 3)
        var index = 0
        while (index + 2 < bytes.size) {
            val block = (bytes[index].toInt() and 0xff shl 16) or
                (bytes[index + 1].toInt() and 0xff shl 8) or
                (bytes[index + 2].toInt() and 0xff)
            out.append(ALPHABET[block shr 18 and 0x3f])
            out.append(ALPHABET[block shr 12 and 0x3f])
            out.append(ALPHABET[block shr 6 and 0x3f])
            out.append(ALPHABET[block and 0x3f])
            index += 3
        }
        when (bytes.size - index) {
            1 -> {
                val block = bytes[index].toInt() and 0xff shl 16
                out.append(ALPHABET[block shr 18 and 0x3f])
                out.append(ALPHABET[block shr 12 and 0x3f])
            }
            2 -> {
                val block = (bytes[index].toInt() and 0xff shl 16) or
                    (bytes[index + 1].toInt() and 0xff shl 8)
                out.append(ALPHABET[block shr 18 and 0x3f])
                out.append(ALPHABET[block shr 12 and 0x3f])
                out.append(ALPHABET[block shr 6 and 0x3f])
            }
        }
        return out.toString()
    }

    /** The bytes of [text], or null when [text] is not canonical unpadded base64url. */
    public fun decode(text: String): ByteArray? {
        if (text.length % 4 == 1) return null
        val values = IntArray(text.length)
        for (index in text.indices) {
            val char = text[index]
            if (char.code >= REVERSE.size) return null
            val value = REVERSE[char.code]
            if (value < 0) return null
            values[index] = value
        }
        when (text.length % 4) {
            // The last character carries 4 spare bits, which must all be zero.
            2 -> if (values[text.length - 1] and 0x0f != 0) return null
            // The last character carries 2 spare bits, which must all be zero.
            3 -> if (values[text.length - 1] and 0x03 != 0) return null
        }
        val out = ByteArray(text.length * 3 / 4)
        var source = 0
        var target = 0
        while (source + 3 < text.length) {
            val block = (values[source] shl 18) or
                (values[source + 1] shl 12) or
                (values[source + 2] shl 6) or
                values[source + 3]
            out[target] = (block shr 16 and 0xff).toByte()
            out[target + 1] = (block shr 8 and 0xff).toByte()
            out[target + 2] = (block and 0xff).toByte()
            source += 4
            target += 3
        }
        when (text.length - source) {
            2 -> out[target] = ((values[source] shl 2) or (values[source + 1] shr 4) and 0xff).toByte()
            3 -> {
                val block = (values[source] shl 10) or (values[source + 1] shl 4) or (values[source + 2] shr 2)
                out[target] = (block shr 8 and 0xff).toByte()
                out[target + 1] = (block and 0xff).toByte()
            }
        }
        return out
    }
}
