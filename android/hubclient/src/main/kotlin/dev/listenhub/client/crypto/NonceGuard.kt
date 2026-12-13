package dev.listenhub.client.crypto

/**
 * Remembers the nonces of one session, so a replayed frame is dropped.
 *
 * The guard keeps the newest [capacity] nonces (1000 by default) and forgets the
 * oldest one first. It stores the nonce text only, never a key or a message.
 */
public class NonceGuard(public val capacity: Int = DEFAULT_CAPACITY) {

    init {
        require(capacity > 0) { "the capacity must be positive" }
    }

    private val seen = LinkedHashSet<String>()

    /** True and records the nonce when it is new; false when it was already seen. */
    public fun accept(nonce: String): Boolean {
        if (!seen.add(nonce)) return false
        if (seen.size > capacity) {
            val oldest = seen.iterator()
            oldest.next()
            oldest.remove()
        }
        return true
    }

    public fun clear() {
        seen.clear()
    }

    public companion object {
        public const val DEFAULT_CAPACITY: Int = 1000
    }
}
