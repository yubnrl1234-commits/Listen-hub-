package dev.listenhub.client.net

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class HubApiTest {
    private class Recorded(
        val method: String,
        val path: String,
        val authorization: String?,
        val body: String,
    )

    private lateinit var server: HttpServer
    private val requests = mutableListOf<Recorded>()
    private var status = 200
    private var responseBody = "{}"
    private lateinit var api: HubApi
    private lateinit var base: ServerAddress

    @BeforeTest
    fun setUp() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange: HttpExchange ->
            requests += Recorded(
                exchange.requestMethod,
                exchange.requestURI.path,
                exchange.requestHeaders.getFirst("Authorization"),
                exchange.requestBody.readBytes().decodeToString(),
            )
            val bytes = responseBody.toByteArray()
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(status, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        base = ServerAddress.parse("http://127.0.0.1:${server.address.port}")
        api = HubApi()
    }

    @AfterTest
    fun tearDown() {
        server.stop(0)
    }

    private fun answer(status: Int, body: String) {
        this.status = status
        this.responseBody = body
    }

    private fun createResponse(token: String = "tok_a") = """
        {"code":"ABC123","token":"$token",
         "you":{"memberId":"m1","userId":"u_alice","displayName":"Alice","avatarUrl":null,
                "isHost":true,"connected":false,"joinedAtMs":0,"lastSeenMs":0},
         "party":{"code":"ABC123","createdAtMs":0,"maxMembers":5,"hostOnlyControl":false,
                  "members":[],"playback":{},"queue":{},"serverMs":0}}
    """.trimIndent()

    @Test
    fun `create posts the identity body`() = runTest {
        answer(201, createResponse())
        val result = api.create(
            base,
            dev.listenhub.client.protocol.IdentityRequest("u_alice", "d1", "  Alice  ", maxMembers = 3),
        )
        val success = assertIs<ApiResult.Success<*>>(result)
        assertTrue(success.value.toString().contains("ABC123"))
        val request = requests.single()
        assertEquals("POST", request.method)
        assertEquals("/api/parties", request.path)
        assertNull(request.authorization)
        assertTrue(request.body.contains("\"userId\":\"u_alice\""))
        assertTrue(request.body.contains("\"displayName\":\"Alice\""))
        assertTrue(request.body.contains("\"maxMembers\":3"))
    }

    @Test
    fun `join sends the bearer token and the join path`() = runTest {
        answer(200, createResponse("tok_b"))
        val result = api.join(
            base,
            "ABC123",
            dev.listenhub.client.protocol.IdentityRequest("u_bob", "d2", "Bob"),
            token = "tok_b",
        )
        assertIs<ApiResult.Success<*>>(result)
        val request = requests.single()
        assertEquals("POST", request.method)
        assertEquals("/api/parties/ABC123/join", request.path)
        assertEquals("Bearer tok_b", request.authorization)
    }

    @Test
    fun `preview is a GET without a token`() = runTest {
        answer(
            200,
            """{"code":"ABC123","hostName":"Alice","memberCount":1,"maxMembers":5,"isFull":false,"members":[]}""",
        )
        val result = api.preview(base, "ABC123")
        assertIs<ApiResult.Success<*>>(result)
        val request = requests.single()
        assertEquals("GET", request.method)
        assertEquals("/api/parties/ABC123/preview", request.path)
        assertNull(request.authorization)
    }

    @Test
    fun `leave posts with the bearer token`() = runTest {
        answer(200, """{"ok":true}""")
        val result = api.leave(base, "ABC123", "tok_a")
        assertIs<ApiResult.Success<Unit>>(result)
        val request = requests.single()
        assertEquals("POST", request.method)
        assertEquals("/api/parties/ABC123/leave", request.path)
        assertEquals("Bearer tok_a", request.authorization)
    }

    @Test
    fun `an error body becomes ApiError`() = runTest {
        answer(404, """{"error":"no_such_party","message":"No party with that code."}""")
        val result = api.preview(base, "ZZZZZZ")
        val error = assertIs<ApiResult.ApiError>(result)
        assertEquals(404, error.status)
        assertEquals("no_such_party", error.code)
        assertEquals("No party with that code.", error.message)
    }

    @Test
    fun `a rate limit keeps the spec message`() = runTest {
        answer(429, """{"error":"create_rate_limited","message":"Too many parties. Try again soon."}""")
        val result = api.create(
            base,
            dev.listenhub.client.protocol.IdentityRequest("u", "d", "Alice"),
        )
        val error = assertIs<ApiResult.ApiError>(result)
        assertEquals(429, error.status)
        assertEquals("create_rate_limited", error.code)
    }

    @Test
    fun `an empty identity is refused before any request`() = runTest {
        val result = api.create(
            base,
            dev.listenhub.client.protocol.IdentityRequest("   ", "d", "Alice"),
        )
        val error = assertIs<ApiResult.ApiError>(result)
        assertEquals(422, error.status)
        assertEquals("validation_error", error.code)
        assertEquals("userId must be between 1 and 128 characters", error.message)
        assertTrue(requests.isEmpty())
    }

    @Test
    fun `an out of range maxMembers is refused before any request`() = runTest {
        val result = api.create(
            base,
            dev.listenhub.client.protocol.IdentityRequest("u", "d", "Alice", maxMembers = 11),
        )
        val error = assertIs<ApiResult.ApiError>(result)
        assertEquals("maxMembers must be between 2 and 10", error.message)
        assertTrue(requests.isEmpty())
    }

    @Test
    fun `a non http avatar is refused`() = runTest {
        val result = api.join(
            base,
            "ABC123",
            dev.listenhub.client.protocol.IdentityRequest("u", "d", "Alice", avatarUrl = "ftp://x/y.png"),
        )
        val error = assertIs<ApiResult.ApiError>(result)
        assertEquals("avatarUrl must be an http(s) URL", error.message)
    }

    @Test
    fun `a closed server is a NetworkFailure`() = runTest {
        val port = server.address.port
        server.stop(0)
        val address = ServerAddress.parse("http://127.0.0.1:$port")
        val result = api.preview(address, "ABC123")
        assertIs<ApiResult.NetworkFailure>(result)
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.start()
    }

    @Test
    fun `a success body that is not the expected shape is an ApiError`() = runTest {
        answer(200, """{"unexpected":true}""")
        val result = api.preview(base, "ABC123")
        val error = assertIs<ApiResult.ApiError>(result)
        assertEquals(0, error.status)
        assertEquals("invalid_response", error.code)
    }
}
