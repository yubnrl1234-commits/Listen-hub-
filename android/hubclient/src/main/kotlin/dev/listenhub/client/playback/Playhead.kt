package dev.listenhub.client.playback

import dev.listenhub.client.clock.ClockSync
import dev.listenhub.client.protocol.Playback
import kotlin.math.max

/**
 * Computes the playhead of the shared playback with the formula of
 * docs/PROTOCOL.md §8:
 *
 * `position = positionMs + max(0, serverNow - anchorMs)`, capped at
 * `track.durationMs` when that is known and positive. While paused the
 * position is `positionMs`.
 *
 * While the anchor is in the future (the play lead does that) the playhead
 * stays at `positionMs` until the anchor passes.
 */
public class Playhead(private val clock: ClockSync) {
    private var state: Playback? = null

    /** The last accepted playback state, or null before the first one. */
    public fun snapshot(): Playback? = state

    /** Stores the newest accepted state. The caller keeps the seq order. */
    public fun update(playback: Playback) {
        state = playback
    }

    /** The position now, or null before a state and a clock reference. */
    public fun positionNowMs(): Long? {
        val playback = state ?: return null
        val serverNow = clock.serverNowMs() ?: return null
        return positionAt(playback, serverNow)
    }

    /** The position for one state at one server time. */
    public fun positionAt(playback: Playback, serverNowMs: Long): Long {
        if (!playback.isPlaying) return playback.positionMs.coerceAtLeast(0)
        val elapsed = max(0, serverNowMs - playback.anchorMs)
        val raw = playback.positionMs + elapsed
        val duration = playback.track?.durationMs
        return if (duration != null && duration > 0) raw.coerceAtMost(duration) else raw
    }
}
