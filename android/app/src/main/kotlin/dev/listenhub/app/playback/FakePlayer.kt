package dev.listenhub.app.playback

import dev.listenhub.client.playback.PlaybackAdvice
import dev.listenhub.client.playback.PlayerPort

/**
 * A player with no audio. It moves its position with real time while it plays,
 * and it applies the advice of the drift controller so the readout converges.
 */
class FakePlayer(private val nowMs: () -> Long = { System.nanoTime() / 1_000_000 }) : PlayerPort {

    private var anchorPositionMs: Long = 0
    private var anchorAtMs: Long = nowMs()
    private var playing: Boolean = false
    private var currentRate: Double = 1.0
    private var nudgeUntilMs: Long = 0

    override fun positionMs(): Long {
        settleRate()
        if (!playing) return anchorPositionMs
        val elapsed = (nowMs() - anchorAtMs).coerceAtLeast(0)
        return (anchorPositionMs + elapsed * currentRate).toLong().coerceAtLeast(0)
    }

    override fun isPlaying(): Boolean = playing

    /** The rate the position moves at now: 1.0 unless a nudge is active. */
    val rate: Double
        get() {
            settleRate()
            return if (playing) currentRate else 1.0
        }

    fun play() {
        if (!playing) {
            playing = true
            anchorAtMs = nowMs()
        }
        currentRate = 1.0
    }

    fun pause() {
        if (playing) {
            anchorPositionMs = positionMs()
            anchorAtMs = nowMs()
            playing = false
        }
        currentRate = 1.0
    }

    fun seekTo(positionMs: Long) {
        anchorPositionMs = positionMs.coerceAtLeast(0)
        anchorAtMs = nowMs()
        currentRate = 1.0
        nudgeUntilMs = 0
    }

    /** Follows the drift advice: seek jumps, nudge changes the rate for a while. */
    fun apply(advice: PlaybackAdvice) {
        when (advice) {
            PlaybackAdvice.None -> settleRate()
            is PlaybackAdvice.Nudge -> {
                settleRate()
                anchorPositionMs = positionMs()
                anchorAtMs = nowMs()
                currentRate = advice.rate
                nudgeUntilMs = nowMs() + advice.forMs
            }
            is PlaybackAdvice.Seek -> seekTo(advice.positionMs)
        }
    }

    /** Ends an active nudge at its deadline, without a jump. */
    private fun settleRate() {
        if (!playing || currentRate == 1.0) return
        val now = nowMs()
        if (now < nudgeUntilMs) return
        anchorPositionMs = (anchorPositionMs + (now - anchorAtMs) * currentRate).toLong()
        anchorAtMs = now
        currentRate = 1.0
        nudgeUntilMs = 0
    }
}
