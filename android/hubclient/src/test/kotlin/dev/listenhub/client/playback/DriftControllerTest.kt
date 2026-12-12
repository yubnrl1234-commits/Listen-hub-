package dev.listenhub.client.playback

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

class DriftControllerTest {
    private val controller = DriftController()

    private fun advise(
        player: Long,
        playerPlaying: Boolean = true,
        target: Long,
        targetPlaying: Boolean = true,
        now: Long = 0,
    ): PlaybackAdvice = controller.advise(player, playerPlaying, target, targetPlaying, now)

    @Test
    fun `no advice inside the dead zone`() {
        assertEquals(PlaybackAdvice.None, advise(player = 100, target = 100))
        assertEquals(PlaybackAdvice.None, advise(player = 150, target = 40))
        assertEquals(PlaybackAdvice.None, advise(player = 40, target = 150))
    }

    @Test
    fun `behind is a 1_03 nudge that lasts until the gap closes`() {
        val advice = assertIs<PlaybackAdvice.Nudge>(advise(player = 700, target = 1_000))
        assertEquals(1.03, advice.rate)
        assertEquals(10_000L, advice.forMs)
    }

    @Test
    fun `ahead is a 0_97 nudge`() {
        val advice = assertIs<PlaybackAdvice.Nudge>(advise(player = 1_300, target = 1_000))
        assertEquals(0.97, advice.rate)
        assertEquals(10_000L, advice.forMs)
    }

    @Test
    fun `a drift of exactly the seek threshold is still a nudge`() {
        assertIs<PlaybackAdvice.Nudge>(advise(player = 1_000, target = 0))
    }

    @Test
    fun `a large drift is a seek`() {
        val advice = assertIs<PlaybackAdvice.Seek>(advise(player = 0, target = 1_500))
        assertEquals(1_500L, advice.positionMs)
    }

    @Test
    fun `hysteresis keeps the nudge a little longer`() {
        assertIs<PlaybackAdvice.Nudge>(advise(player = 130, target = 0, now = 10_000))
        // 90 is under the normal dead zone but over the shrunken one.
        assertIs<PlaybackAdvice.Nudge>(advise(player = 90, target = 0, now = 10_000))
        assertEquals(PlaybackAdvice.None, advise(player = 70, target = 0, now = 10_000))
        assertEquals(PlaybackAdvice.None, advise(player = 60, target = 0, now = 10_000))
    }

    @Test
    fun `a seek is followed by a three second cooldown`() {
        assertIs<PlaybackAdvice.Seek>(advise(player = 0, target = 2_000, now = 1_000))
        assertEquals(PlaybackAdvice.None, advise(player = 0, target = 2_000, now = 2_000))
        assertEquals(PlaybackAdvice.None, advise(player = 0, target = 2_000, now = 3_999))
        assertIs<PlaybackAdvice.Seek>(advise(player = 0, target = 2_000, now = 4_000))
    }

    @Test
    fun `a paused player that should play is seeked`() {
        val advice = assertIs<PlaybackAdvice.Seek>(
            advise(player = 500, playerPlaying = false, target = 500, targetPlaying = true),
        )
        assertEquals(500L, advice.positionMs)
    }

    @Test
    fun `the thresholds are the documented constants`() {
        val thresholds = DriftController.Thresholds()
        assertEquals(120L, thresholds.deadZoneMs)
        assertEquals(1_000L, thresholds.seekMs)
        assertEquals(3_000L, thresholds.cooldownMs)
        assertEquals(1.03, thresholds.behindRate)
        assertEquals(0.97, thresholds.aheadRate)
    }
}
