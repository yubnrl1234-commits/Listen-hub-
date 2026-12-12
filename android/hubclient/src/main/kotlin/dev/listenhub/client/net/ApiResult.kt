package dev.listenhub.client.net

/**
 * The outcome of one REST call.
 *
 * Tokens are never logged by this client and never appear in an error message.
 */
public sealed interface ApiResult<out T> {
    /** The call succeeded and the body parsed. */
    public data class Success<T>(public val value: T) : ApiResult<T>

    /** The server answered with an error status and the spec's error body. */
    public data class ApiError(
        public val status: Int,
        public val code: String,
        public val message: String,
    ) : ApiResult<Nothing>

    /** The call did not reach the server, or the connection broke. */
    public data class NetworkFailure(public val cause: Exception) : ApiResult<Nothing>
}
