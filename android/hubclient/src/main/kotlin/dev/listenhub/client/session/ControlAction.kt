package dev.listenhub.client.session

import dev.listenhub.client.protocol.ClientFrame
import dev.listenhub.client.protocol.Track

/** Every control action of docs/PROTOCOL.md §7, sent with [PartySession.control]. */
public sealed interface ControlAction {
    public data class Play(public val positionMs: Long? = null) : ControlAction
    public data class Pause(public val positionMs: Long? = null) : ControlAction
    public data class Seek(public val positionMs: Long? = null) : ControlAction

    public data class SetTrack(
        public val track: Track? = null,
        public val positionMs: Long? = null,
        public val isPlaying: Boolean? = null,
        public val queueIndex: Int? = null,
    ) : ControlAction

    public data class SetQueue(
        public val queue: List<Track> = emptyList(),
        public val queueIndex: Int? = null,
    ) : ControlAction

    public data class QueueAdd(
        public val track: Track? = null,
        public val tracks: List<Track>? = null,
        public val playNext: Boolean? = null,
    ) : ControlAction

    public data class QueueRemove(
        public val videoId: String? = null,
        public val index: Int? = null,
    ) : ControlAction

    public data object QueueClear : ControlAction

    public data class QueueMove(
        public val fromIndex: Int? = null,
        public val toIndex: Int? = null,
        public val videoId: String? = null,
    ) : ControlAction

    public data object Next : ControlAction
    public data object Previous : ControlAction
    public data class SetMaxMembers(public val maxMembers: Int? = null) : ControlAction
    public data class SetAutoplay(public val enabled: Boolean? = null) : ControlAction
    public data class SetHostOnlyControl(public val enabled: Boolean? = null) : ControlAction
    public data class Kick(public val memberId: String) : ControlAction

    /** The protocol frame this action sends. */
    public fun toFrame(): ClientFrame.Control = when (this) {
        is Play -> dev.listenhub.client.protocol.Play(positionMs)
        is Pause -> dev.listenhub.client.protocol.Pause(positionMs)
        is Seek -> dev.listenhub.client.protocol.Seek(positionMs)
        is SetTrack -> dev.listenhub.client.protocol.SetTrack(track, positionMs, isPlaying, queueIndex)
        is SetQueue -> dev.listenhub.client.protocol.SetQueue(queue, queueIndex)
        is QueueAdd -> dev.listenhub.client.protocol.QueueAdd(track, tracks, playNext)
        is QueueRemove -> dev.listenhub.client.protocol.QueueRemove(videoId, index)
        QueueClear -> dev.listenhub.client.protocol.QueueClear
        is QueueMove -> dev.listenhub.client.protocol.QueueMove(fromIndex, toIndex, videoId)
        Next -> dev.listenhub.client.protocol.Next
        Previous -> dev.listenhub.client.protocol.Previous
        is SetMaxMembers -> dev.listenhub.client.protocol.SetMaxMembers(maxMembers)
        is SetAutoplay -> dev.listenhub.client.protocol.SetAutoplay(enabled)
        is SetHostOnlyControl -> dev.listenhub.client.protocol.SetHostOnlyControl(enabled)
        is Kick -> dev.listenhub.client.protocol.Kick(memberId)
    }
}
