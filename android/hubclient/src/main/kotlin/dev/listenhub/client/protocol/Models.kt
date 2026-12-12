package dev.listenhub.client.protocol

import kotlinx.serialization.Serializable

/** One device in a party, as it appears in frames and snapshots. */
@Serializable
public data class Member(
    public val memberId: String,
    public val userId: String,
    public val displayName: String,
    public val avatarUrl: String? = null,
    public val isHost: Boolean = false,
    public val connected: Boolean = false,
    public val joinedAtMs: Long = 0,
    public val lastSeenMs: Long = 0,
)

/** A song. A track without a videoId is dropped by the server. */
@Serializable
public data class Track(
    public val videoId: String = "",
    public val title: String = "",
    public val artist: String = "",
    public val thumbnailUrl: String? = null,
    public val durationMs: Long? = null,
    public val fromAutoplay: Boolean = false,
)

/** The shared playback state. The queue is not part of it. */
@Serializable
public data class Playback(
    public val seq: Long = 0,
    public val track: Track? = null,
    public val queueSeq: Long = 0,
    public val queueIndex: Int = -1,
    public val queueLength: Int = 0,
    public val isPlaying: Boolean = false,
    public val positionMs: Long = 0,
    public val anchorMs: Long = 0,
    public val effectivePositionMs: Long = 0,
    public val updatedBy: String? = null,
    public val startedBy: String? = null,
    public val startedByName: String? = null,
    public val autoplayEnabled: Boolean = false,
    public val updatedAtMs: Long = 0,
)

/** The shared queue. */
@Serializable
public data class Queue(
    public val seq: Long = 0,
    public val index: Int = -1,
    public val items: List<Track> = emptyList(),
)

/** The full party state sent in a welcome frame and by `GET /api/parties/{code}`. */
@Serializable
public data class PartySnapshot(
    public val code: String = "",
    public val createdAtMs: Long = 0,
    public val maxMembers: Int = 0,
    public val hostOnlyControl: Boolean = false,
    public val members: List<Member> = emptyList(),
    public val playback: Playback = Playback(),
    public val queue: Queue = Queue(),
    public val serverMs: Long = 0,
)
