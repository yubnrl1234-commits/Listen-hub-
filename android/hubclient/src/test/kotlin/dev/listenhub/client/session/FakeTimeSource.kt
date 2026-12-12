package dev.listenhub.client.session

import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource

/** A [TimeSource] that moves only when a test calls [advanceBy]. */
public class FakeTimeSource : TimeSource {
    private var nowMs: Long = 0

    public fun advanceBy(ms: Long) {
        nowMs += ms
    }

    override fun markNow(): TimeMark = Mark(nowMs)

    private inner class Mark(private val startedAt: Long) : TimeMark {
        override fun elapsedNow(): Duration = (nowMs - startedAt).milliseconds
    }
}
