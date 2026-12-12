package dev.listenhub.client.playback

import dev.listenhub.client.clock.ClockSync
import dev.listenhub.client.protocol.Playback
import dev.listenhub.client.protocol.Track
import dev.listenhub.client.session.FakeTimeSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class PlayheadTest {
    private fun clock(time: FakeTimeSource, welcomeMs: Long = 0): ClockSync =
        ClockSync(time).also { it.onWelcome(welcomeMs) }

    @Test
    fun `returns null before a state and before a clock reference`() {
        val time = FakeTimeSource()
        val playhead = Playhead(ClockSync(time))
        assertNull(playhead.positionNowMs())

        val withWelcome = Playhead(clock(time))
        assertNull(withWelcome.positionNowMs())
    }

    @Test
    fun `playing adds the elapsed time since the anchor`() {
        val time = FakeTimeSource()
        val playhead = Playhead(clock(time))
        playhead.update(Playback(seq = 1, isPlaying = true, positionMs = 1_000, anchorMs = 0))
        time.advanceBy(2_500)
        assertEquals(3_500L, playhead.positionNowMs() ?: -1L)
    }

    @Test
    fun `paused keeps the stored position`() {
        val time = FakeTimeSource()
        val playhead = Playhead(clock(time))
        playhead.update(Playback(seq = 2, isPlaying = false, positionMs = 650, anchorMs = 0))
        time.advanceBy(10_000)
        assertEquals(650L, playhead.positionNowMs() ?: -1L)
    }

    @Test
    fun `seek anchors the new position`() {
        val time = FakeTimeSource()
        val playhead = Playhead(clock(time))
        playhead.update(Playback(seq = 4, isPlaying = true, positionMs = 90_000, anchorMs = 1_950))
        time.advanceBy(2_000)
        assertEquals(90_050L, playhead.positionNowMs() ?: -1L)
    }

    @Test
    fun `a future anchor holds the start position until the play lead passes`() {
        val time = FakeTimeSource()
        val playhead = Playhead(clock(time))
        playhead.update(Playback(seq = 1, isPlaying = true, positionMs = 0, anchorMs = 350))
        time.advanceBy(200)
        assertEquals(0L, playhead.positionNowMs() ?: -1L)
        time.advanceBy(300)
        assertEquals(150L, playhead.positionNowMs() ?: -1L)
    }

    @Test
    fun `the position stops at a known duration`() {
        val time = FakeTimeSource()
        val playhead = Playhead(clock(time))
        val track = Track(videoId = "v1", title = "Song", durationMs = 2_000)
        playhead.update(Playback(seq = 1, track = track, isPlaying = true, positionMs = 1_900, anchorMs = 0))
        time.advanceBy(500)
        assertEquals(2_000L, playhead.positionNowMs() ?: -1L)
    }
}
