package dev.listenhub.client.net

import dev.listenhub.client.protocol.IdentityRequest

/** Identity bodies for tests that only care about a request URL. */
internal object TestIdentities {
    fun bob(): IdentityRequest = IdentityRequest(userId = "u_bob", deviceId = "d_bob", displayName = "Bob")
}
