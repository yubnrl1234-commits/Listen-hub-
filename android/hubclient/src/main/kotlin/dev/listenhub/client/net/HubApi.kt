package dev.listenhub.client.net

import dev.listenhub.client.protocol.CreateResponse
import dev.listenhub.client.protocol.ErrorResponse
import dev.listenhub.client.protocol.IdentityRequest
import dev.listenhub.client.protocol.JoinResponse
import dev.listenhub.client.protocol.PreviewResponse
import dev.listenhub.client.protocol.ProtocolJson
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * REST calls of the hub protocol, exactly as docs/PROTOCOL.md §4 describes them.
 *
 * Every call has a 10 s timeout. The class has no logger and never puts a token
 * in a request body, a path or a log line; the token travels only in the
 * `Authorization` header.
 */
public open class HubApi(
    private val client: OkHttpClient = defaultClient(),
    private val json: Json = ProtocolJson,
) {
    /** `POST /api/parties`. */
    public open suspend fun create(
        address: ServerAddress,
        identity: IdentityRequest,
    ): ApiResult<CreateResponse> {
        identityError(identity, creating = true)?.let { return it }
        val request = requestBuilder(address.restUrl("/api/parties"), token = null)
            .post(json.encodeToString(IdentityRequest.serializer(), normalise(identity)).toRequestBody(JSON))
            .build()
        return when (val result = call(request)) {
            is ApiResult.Success -> decode(result.value) { json.decodeFromString(CreateResponse.serializer(), it) }
            is ApiResult.ApiError -> result
            is ApiResult.NetworkFailure -> result
        }
    }

    /** `POST /api/parties/{code}/join`. The bearer token is optional; rejoin needs it. */
    public open suspend fun join(
        address: ServerAddress,
        code: String,
        identity: IdentityRequest,
        token: String? = null,
    ): ApiResult<JoinResponse> {
        identityError(identity, creating = false)?.let { return it }
        val request = requestBuilder(address.restUrl("/api/parties/$code/join"), token)
            .post(json.encodeToString(IdentityRequest.serializer(), normalise(identity)).toRequestBody(JSON))
            .build()
        return when (val result = call(request)) {
            is ApiResult.Success -> decode(result.value) { json.decodeFromString(JoinResponse.serializer(), it) }
            is ApiResult.ApiError -> result
            is ApiResult.NetworkFailure -> result
        }
    }

    /** `GET /api/parties/{code}/preview`. No token. */
    public open suspend fun preview(address: ServerAddress, code: String): ApiResult<PreviewResponse> {
        val request = requestBuilder(address.restUrl("/api/parties/$code/preview"), token = null).get().build()
        return when (val result = call(request)) {
            is ApiResult.Success -> decode(result.value) { json.decodeFromString(PreviewResponse.serializer(), it) }
            is ApiResult.ApiError -> result
            is ApiResult.NetworkFailure -> result
        }
    }

    /** `POST /api/parties/{code}/leave`. */
    public open suspend fun leave(address: ServerAddress, code: String, token: String): ApiResult<Unit> {
        val request = requestBuilder(address.restUrl("/api/parties/$code/leave"), token)
            .post(EMPTY_BODY)
            .build()
        return when (val result = call(request)) {
            is ApiResult.Success -> ApiResult.Success(Unit)
            is ApiResult.ApiError -> result
            is ApiResult.NetworkFailure -> result
        }
    }

    private fun requestBuilder(url: String, token: String?): Request.Builder =
        Request.Builder().url(url).header("Accept", "application/json").apply {
            if (token != null) header("Authorization", "Bearer $token")
        }

    private suspend fun call(request: Request): ApiResult<String> = withContext(Dispatchers.IO) {
        try {
            client.newCall(request).execute().use { response ->
                val body = response.body?.string().orEmpty()
                if (response.isSuccessful) {
                    ApiResult.Success(body)
                } else {
                    ApiResult.ApiError(response.code, errorCode(body), errorMessage(body))
                }
            }
        } catch (error: IOException) {
            ApiResult.NetworkFailure(error)
        } catch (error: IllegalStateException) {
            ApiResult.NetworkFailure(error)
        }
    }

    private fun errorCode(body: String): String =
        runCatching { json.decodeFromString(ErrorResponse.serializer(), body).error }.getOrNull() ?: "http_error"

    private fun errorMessage(body: String): String =
        runCatching { json.decodeFromString(ErrorResponse.serializer(), body).message }.getOrNull().orEmpty()

    private fun <T> decode(body: String, parse: (String) -> T): ApiResult<T> = try {
        ApiResult.Success(parse(body))
    } catch (error: Exception) {
        ApiResult.ApiError(0, "invalid_response", "The server sent a body that is not a valid response.")
    }

    /** Trims the identity fields the way the spec does, and drops a blank avatar. */
    private fun normalise(identity: IdentityRequest): IdentityRequest = identity.copy(
        userId = identity.userId.trim(),
        deviceId = identity.deviceId.trim(),
        displayName = identity.displayName.trim(),
        avatarUrl = identity.avatarUrl?.trim()?.takeIf { it.isNotEmpty() },
    )

    /** The validation order and messages of docs/PROTOCOL.md §4. */
    private fun identityError(identity: IdentityRequest, creating: Boolean): ApiResult.ApiError? {
        val userId = identity.userId.trim()
        val deviceId = identity.deviceId.trim()
        val displayName = identity.displayName.trim()
        val avatar = identity.avatarUrl?.trim()?.takeIf { it.isNotEmpty() }
        if (userId.length !in 1..128) return validationError("userId must be between 1 and 128 characters")
        if (deviceId.length !in 1..128) return validationError("deviceId must be between 1 and 128 characters")
        if (displayName.length !in 1..80) return validationError("displayName must be between 1 and 80 characters")
        if (avatar != null && avatar.length > 1000) {
            return validationError("avatarUrl must not exceed 1000 characters")
        }
        if (avatar != null && !avatar.startsWith("http://") && !avatar.startsWith("https://")) {
            return validationError("avatarUrl must be an http(s) URL")
        }
        val maxMembers = identity.maxMembers
        if (creating && maxMembers != null && maxMembers !in 2..10) {
            return validationError("maxMembers must be between 2 and 10")
        }
        return null
    }

    private fun validationError(message: String): ApiResult.ApiError =
        ApiResult.ApiError(422, "validation_error", message)

    public companion object {
        private val JSON = "application/json; charset=utf-8".toMediaType()
        private val EMPTY_BODY = ByteArray(0).toRequestBody(JSON)

        /** A client with 10 s call, connect, read and write timeouts. */
        public fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .callTimeout(10, TimeUnit.SECONDS)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .writeTimeout(10, TimeUnit.SECONDS)
            .build()
    }
}
