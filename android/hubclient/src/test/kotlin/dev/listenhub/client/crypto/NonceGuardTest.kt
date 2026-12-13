package dev.listenhub.client.crypto

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class NonceGuardTest {

    @Test
    fun `a new nonce is accepted and a repeat is dropped`() {
        val guard = NonceGuard()
        assertTrue(guard.accept("a"))
        assertFalse(guard.accept("a"))
        assertTrue(guard.accept("b"))
    }

    @Test
    fun `it keeps only the newest thousand nonces`() {
        val guard = NonceGuard()
        for (index in 0 until NonceGuard.DEFAULT_CAPACITY) assertTrue(guard.accept("n$index"))
        assertEquals(1000, NonceGuard.DEFAULT_CAPACITY)
        assertFalse(guard.accept("n0"))
        // The newest nonce pushes the oldest one out.
        assertTrue(guard.accept("n1000"))
        assertTrue(guard.accept("n0"), "n0 was forgotten")
        assertFalse(guard.accept("n1000"))
    }

    @Test
    fun `the capacity is configurable`() {
        val guard = NonceGuard(capacity = 2)
        assertTrue(guard.accept("a"))
        assertTrue(guard.accept("b"))
        assertTrue(guard.accept("c"))
        assertFalse(guard.accept("b"))
        assertTrue(guard.accept("a"))
    }

    @Test
    fun `clear forgets every nonce`() {
        val guard = NonceGuard()
        assertTrue(guard.accept("a"))
        guard.clear()
        assertTrue(guard.accept("a"))
    }
}
