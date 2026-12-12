package dev.listenhub.client.protocol

import kotlinx.serialization.Serializable

/** The identity body sent by `create` and `join`. `maxMembers` is ignored on join. */
@Serializable
public data class IdentityRequest(
    public val userId: String,
    public val deviceId: String,
    public val displayName: String,
    public val avatarUrl: String? = null,
    public val maxMembers: Int? = null,
    public val autoplayEnabled: Boolean? = null,
)

/** `201` body of `POST /api/parties`. */
@Serializable
public data class CreateResponse(
    public val code: String,
    public val token: String,
    public val you: Member,
    public val party: PartySnapshot,
)

/** `200` body of `POST /api/parties/{code}/join`. Same shape as create. */
@Serializable
public data class JoinResponse(
    public val code: String,
    public val token: String,
    public val you: Member,
    public val party: PartySnapshot,
)

/** `200` body of `GET /api/parties/{code}/preview`. */
@Serializable
public data class PreviewResponse(
    public val code: String,
    public val hostName: String = "",
    public val memberCount: Int = 0,
    public val maxMembers: Int = 0,
    public val isFull: Boolean = false,
    public val members: List<PreviewMember> = emptyList(),
)

/** One entry of the public preview member list. */
@Serializable
public data class PreviewMember(
    public val displayName: String,
    public val avatarUrl: String? = null,
    public val isHost: Boolean = false,
)

/** Every REST error body: `{"error": <code>, "message": <text>}`. */
@Serializable
public data class ErrorResponse(
    public val error: String,
    public val message: String = "",
)
