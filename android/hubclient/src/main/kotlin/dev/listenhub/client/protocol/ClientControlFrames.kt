package dev.listenhub.client.protocol

import kotlinx.serialization.json.put

/** Play, or resume from an optional position. */
public data class Play(
    public val positionMs: Long? = null,
) : ClientFrame.Control() {
    override val action: String get() = "play"
    override fun encode(): String = encodeControl {
        positionMs?.let { put("positionMs", it) }
    }
}

/** Pause at an optional position; without one the server uses the current position. */
public data class Pause(
    public val positionMs: Long? = null,
) : ClientFrame.Control() {
    override val action: String get() = "pause"
    override fun encode(): String = encodeControl {
        positionMs?.let { put("positionMs", it) }
    }
}

/** Seek. The server refuses a seek without a position with `missing_position`. */
public data class Seek(
    public val positionMs: Long? = null,
) : ClientFrame.Control() {
    override val action: String get() = "seek"
    override fun encode(): String = encodeControl {
        positionMs?.let { put("positionMs", it) }
    }
}

/** Change the playing song. `queueIndex` only locates the track. */
public data class SetTrack(
    public val track: Track? = null,
    public val positionMs: Long? = null,
    public val isPlaying: Boolean? = null,
    public val queueIndex: Int? = null,
) : ClientFrame.Control() {
    override val action: String get() = "setTrack"
    override fun encode(): String = encodeControl {
        track?.let { put("track", it.toJsonObject()) }
        positionMs?.let { put("positionMs", it) }
        isPlaying?.let { put("isPlaying", it) }
        queueIndex?.let { put("queueIndex", it) }
    }
}

/** Replace the whole queue. */
public data class SetQueue(
    public val queue: List<Track> = emptyList(),
    public val queueIndex: Int? = null,
) : ClientFrame.Control() {
    override val action: String get() = "setQueue"
    override fun encode(): String = encodeControl {
        put("queue", kotlinx.serialization.json.JsonArray(queue.map { it.toJsonObject() }))
        queueIndex?.let { put("queueIndex", it) }
    }
}

/** Add one track or a batch. `playNext` puts it after the current track at once. */
public data class QueueAdd(
    public val track: Track? = null,
    public val tracks: List<Track>? = null,
    public val playNext: Boolean? = null,
) : ClientFrame.Control() {
    override val action: String get() = "queueAdd"
    override fun encode(): String = encodeControl {
        track?.let { put("track", it.toJsonObject()) }
        tracks?.let { list ->
            put("tracks", kotlinx.serialization.json.JsonArray(list.map { it.toJsonObject() }))
        }
        playNext?.let { put("playNext", it) }
    }
}

/** Remove the first copy of a track, by id or by index. */
public data class QueueRemove(
    public val videoId: String? = null,
    public val index: Int? = null,
) : ClientFrame.Control() {
    override val action: String get() = "queueRemove"
    override fun encode(): String = encodeControl {
        videoId?.let { put("videoId", it) }
        index?.let { put("index", it) }
    }
}

/** Drop everything after the current index. */
public object QueueClear : ClientFrame.Control() {
    override val action: String get() = "queueClear"
    override fun encode(): String = encodeControl { }
}

/** Move an upcoming item. `videoId` replaces `fromIndex`. */
public data class QueueMove(
    public val fromIndex: Int? = null,
    public val toIndex: Int? = null,
    public val videoId: String? = null,
) : ClientFrame.Control() {
    override val action: String get() = "queueMove"
    override fun encode(): String = encodeControl {
        fromIndex?.let { put("fromIndex", it) }
        toIndex?.let { put("toIndex", it) }
        videoId?.let { put("videoId", it) }
    }
}

/** Play the next queue entry. */
public object Next : ClientFrame.Control() {
    override val action: String get() = "next"
    override fun encode(): String = encodeControl { }
}

/** Play the previous queue entry. */
public object Previous : ClientFrame.Control() {
    override val action: String get() = "previous"
    override fun encode(): String = encodeControl { }
}

/** Host only: change the party size. */
public data class SetMaxMembers(
    public val maxMembers: Int? = null,
) : ClientFrame.Control() {
    override val action: String get() = "setMaxMembers"
    override fun encode(): String = encodeControl {
        maxMembers?.let { put("maxMembers", it) }
    }
}

/** Turn AutoPlay on or off. */
public data class SetAutoplay(
    public val enabled: Boolean? = null,
) : ClientFrame.Control() {
    override val action: String get() = "setAutoplay"
    override fun encode(): String = encodeControl {
        enabled?.let { put("enabled", it) }
    }
}

/** Host only: restrict playback and queue control to the host. */
public data class SetHostOnlyControl(
    public val enabled: Boolean? = null,
) : ClientFrame.Control() {
    override val action: String get() = "setHostOnlyControl"
    override fun encode(): String = encodeControl {
        enabled?.let { put("enabled", it) }
    }
}

/** Host only: remove a listener. */
public data class Kick(
    public val memberId: String,
) : ClientFrame.Control() {
    override val action: String get() = "kick"
    override fun encode(): String = encodeControl {
        put("memberId", memberId)
    }
}
