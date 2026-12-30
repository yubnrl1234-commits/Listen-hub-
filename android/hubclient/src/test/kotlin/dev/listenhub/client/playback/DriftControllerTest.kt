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
        control: DriftController = controller,
    ): PlaybackAdvice = control.advise(player, playerPlaying, target, targetPlaying, now)

    @Test
    fun `no advice inside the dead zone`() {
        assertEquals(PlaybackAdvice.None, advise(player = 100, target = 100))
        assertEquals(PlaybackAdvice.None, advise(player = 150, target = 40))
        assertEquals(PlaybackAdvice.None, advise(player = 40, target = 150))
    }

    @Test
    fun `nudging is off by default so a moderate drift gets no advice`() {
        assertEquals(PlaybackAdvice.None, advise(player = 700, target = 1_000))
        assertEquals(PlaybackAdvice.None, advise(player = 1_000, target = 0))
        assertEquals(PlaybackAdvice.None, advise(player = 0, target = 1_200))
    }

    @Test
    fun `a large drift is seeked only after two readings in a row`() {
        assertEquals(PlaybackAdvice.None, advise(player = 0, target = 1_500, now = 0))
        val advice = assertIs<PlaybackAdvice.Seek>(advise(player = 0, target = 1_500, now = 100))
        assertEquals(1_500L, advice.positionMs)
    }

    @Test
    fun `a reading under the seek threshold resets the count`() {
        assertEquals(PlaybackAdvice.None, advise(player = 0, target = 1_500, now = 0))
        assertEquals(PlaybackAdvice.None, advise(player = 0, target = 500, now = 100))
        assertEquals(PlaybackAdvice.None, advise(player = 0, target = 1_500, now = 200))
        assertIs<PlaybackAdvice.Seek>(advise(player = 0, target = 1_500, now = 300))
    }

    @Test
    fun `a seek is followed by a six second cooldown`() {
        assertEquals(PlaybackAdvice.None, advise(player = 0, target = 2_000, now = 1_000))
        assertIs<PlaybackAdvice.Seek>(advise(player = 0, target = 2_000, now = 1_010))
        // Two more readings while the cooldown is active still give no seek.
        assertEquals(PlaybackAdvice.None, advise(player = 0, target = 2_000, now = 2_000))
        assertEquals(PlaybackAdvice.None, advise(player = 0, target = 2_000, now = 2_010))
        assertEquals(PlaybackAdvice.None, advise(player = 0, target = 2_000, now = 7_009))
        assertIs<PlaybackAdvice.Seek>(advise(player = 0, target = 2_000, now = 7_010))
    }

    @Test
    fun `a paused player that should play is seeked`() {
        val advice = assertIs<PlaybackAdvice.Seek>(
            advise(player = 500, playerPlaying = false, target = 500, targetPlaying = true),
        )
        assertEquals(500L, advice.positionMs)
    }

    @Test
    fun `the default thresholds are the documented constants`() {
        val thresholds = DriftController.Thresholds()
        assertEquals(120L, thresholds.deadZoneMs)
        assertEquals(1_200L, thresholds.seekMs)
        assertEquals(6_000L, thresholds.cooldownMs)
        assertEquals(2, thresholds.seekConfirmations)
        assertEquals(false, thresholds.nudgingEnabled)
        assertEquals(1.03, thresholds.behindRate)
        assertEquals(0.97, thresholds.aheadRate)
    }

    @Test
    fun `nudging can be turned on as an option`() {
        val nudging = DriftController(DriftController.Thresholds(nudgingEnabled = true))
        val behind = assertIs<PlaybackAdvice.Nudge>(advise(player = 700, target = 1_000, control = nudging))
        assertEquals(1.03, behind.rate)
        assertEquals(10_000L, behind.forMs)
        val ahead = assertIs<PlaybackAdvice.Nudge>(advise(player = 1_300, target = 1_000, control = nudging))
        assertEquals(0.97, ahead.rate)
        assertEquals(10_000L, ahead.forMs)
        assertIs<PlaybackAdvice.Nudge>(advise(player = 1_000, target = 0, control = nudging))
    }

    @Test
    fun `hysteresis keeps the nudge a little longer when nudging is on`() {
        val nudging = DriftController(DriftController.Thresholds(nudgingEnabled = true))
        assertIs<PlaybackAdvice.Nudge>(advise(player = 130, target = 0, now = 10_000, control = nudging))
        // 90 is under the normal dead zone but over the shrunken one.
        assertIs<PlaybackAdvice.Nudge>(advise(player = 90, target = 0, now = 10_000, control = nudging))
        assertEquals(PlaybackAdvice.None, advise(player = 70, target = 0, now = 10_000, control = nudging))
        assertEquals(PlaybackAdvice.None, advise(player = 60, target = 0, now = 10_000, control = nudging))
    }
}
