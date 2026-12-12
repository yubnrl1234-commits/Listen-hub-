package dev.listenhub.client.playback

import kotlin.math.abs
import kotlin.math.ceil

/** A real player, so the advice can be applied without this library touching audio. */
public interface PlayerPort {
    public fun positionMs(): Long
    public fun isPlaying(): Boolean
}

/** The advice for one player check. */
public sealed interface PlaybackAdvice {
    public data object None : PlaybackAdvice

    /** Play at [rate] for at most [forMs], enough to close the gap. */
    public data class Nudge(public val rate: Double, public val forMs: Long) : PlaybackAdvice

    /** Jump the local player to [positionMs]. */
    public data class Seek(public val positionMs: Long) : PlaybackAdvice
}

/**
 * Compares the local player with the playhead and returns one advice.
 *
 * - inside the dead zone: [PlaybackAdvice.None]
 * - between the dead zone and the seek threshold: a small rate nudge,
 *   1.03 when behind and 0.97 when ahead
 * - over the seek threshold: [PlaybackAdvice.Seek]
 * - a play/pause change: [PlaybackAdvice.Seek]
 *
 * A seek is followed by a cooldown, and the dead zone shrinks once a nudge is
 * active, so the advice does not oscillate around a threshold. The class holds
 * only those two small pieces of state and takes `nowMs` from the caller, so it
 * stays a pure function of its inputs.
 */
public class DriftController(public val thresholds: Thresholds = Thresholds()) {
    public data class Thresholds(
        public val deadZoneMs: Long = 120,
        public val seekMs: Long = 1_000,
        public val hysteresisMs: Long = 40,
        public val behindRate: Double = 1.03,
        public val aheadRate: Double = 0.97,
        public val cooldownMs: Long = 3_000,
    )

    private var lastSeekAtMs: Long? = null
    private var nudging: Boolean = false

    public fun advise(
        playerPositionMs: Long,
        playerIsPlaying: Boolean,
        targetPositionMs: Long,
        targetIsPlaying: Boolean,
        nowMs: Long,
    ): PlaybackAdvice {
        if (playerIsPlaying != targetIsPlaying) return seek(targetPositionMs, nowMs)

        val drift = playerPositionMs - targetPositionMs
        val distance = abs(drift)
        if (distance > thresholds.seekMs) return seek(targetPositionMs, nowMs)

        val deadZone = if (nudging) {
            (thresholds.deadZoneMs - thresholds.hysteresisMs).coerceAtLeast(0)
        } else {
            thresholds.deadZoneMs
        }
        if (distance < deadZone) {
            nudging = false
            return PlaybackAdvice.None
        }

        nudging = true
        val rate = if (drift < 0) thresholds.behindRate else thresholds.aheadRate
        val forMs = ceil(distance / abs(rate - 1.0)).toLong().coerceAtLeast(1)
        return PlaybackAdvice.Nudge(rate, forMs)
    }

    private fun seek(targetPositionMs: Long, nowMs: Long): PlaybackAdvice {
        nudging = false
        val last = lastSeekAtMs
        if (last != null && nowMs - last < thresholds.cooldownMs) return PlaybackAdvice.None
        lastSeekAtMs = nowMs
        return PlaybackAdvice.Seek(targetPositionMs)
    }
}
