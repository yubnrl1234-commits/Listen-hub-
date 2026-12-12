package dev.listenhub.client.session

import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.HubApi
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.protocol.CreateResponse
import dev.listenhub.client.protocol.IdentityRequest
import dev.listenhub.client.protocol.JoinResponse
import dev.listenhub.client.protocol.PreviewResponse
import java.io.IOException

/** A [HubApi] that answers from fields a test sets, with no network. */
public class FakeHubApi : HubApi() {
    public var createResult: ApiResult<CreateResponse> =
        ApiResult.NetworkFailure(IOException("create not configured"))

    /** Answers for join, in order. An empty queue is a network failure. */
    public val joinResults: ArrayDeque<ApiResult<JoinResponse>> = ArrayDeque()

    public var leaveResult: ApiResult<Unit> = ApiResult.Success(Unit)
    public var leaveCalls: Int = 0
        private set
    public var joinCalls: Int = 0
        private set
    public var lastJoinToken: String? = null
        private set
    public var lastLeaveToken: String? = null
        private set

    override suspend fun create(address: ServerAddress, identity: IdentityRequest): ApiResult<CreateResponse> =
        createResult

    override suspend fun join(
        address: ServerAddress,
        code: String,
        identity: IdentityRequest,
        token: String?,
    ): ApiResult<JoinResponse> {
        joinCalls++
        lastJoinToken = token
        return joinResults.removeFirstOrNull() ?: ApiResult.NetworkFailure(IOException("no join answer queued"))
    }

    override suspend fun preview(address: ServerAddress, code: String): ApiResult<PreviewResponse> =
        ApiResult.NetworkFailure(IOException("preview not configured"))

    override suspend fun leave(address: ServerAddress, code: String, token: String): ApiResult<Unit> {
        leaveCalls++
        lastLeaveToken = token
        return leaveResult
    }
}
