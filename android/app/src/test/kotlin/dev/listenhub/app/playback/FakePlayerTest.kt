package dev.listenhub.app.playback

import dev.listenhub.client.playback.PlaybackAdvice
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class FakePlayerTest {

    private var now = 1_000L
    private val player = FakePlayer { now }

    @Test
    fun `position moves with time while playing`() {
        player.play()
        now += 2_000
        assertEquals(2_000, player.positionMs())
        assertTrue(player.isPlaying())
    }

    @Test
    fun `position stops when paused`() {
        player.play()
        now += 1_000
        player.pause()
        now += 1_000
        assertEquals(1_000, player.positionMs())
        assertFalse(player.isPlaying())
    }

    @Test
    fun `a nudge changes the rate and then returns to normal`() {
        player.play()
        player.apply(PlaybackAdvice.Nudge(rate = 1.03, forMs = 1_000))
        assertEquals(1.03, player.rate)
        now += 1_000
        player.positionMs()
        assertEquals(1.0, player.rate)
    }

    @Test
    fun `a seek jumps to the target`() {
        player.play()
        player.apply(PlaybackAdvice.Seek(positionMs = 7_500))
        assertEquals(7_500, player.positionMs())
        now += 1_000
        assertEquals(8_500, player.positionMs())
    }

    @Test
    fun `none leaves the position alone`() {
        player.play()
        now += 500
        player.apply(PlaybackAdvice.None)
        assertEquals(500, player.positionMs())
        assertEquals(1.0, player.rate)
    }
}
