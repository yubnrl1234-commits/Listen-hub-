package dev.listenhub.client.protocol

import kotlinx.serialization.json.Json

/**
 * One JSON configuration for every frame and REST body of the hub protocol.
 *
 * - unknown keys are ignored, so a newer server can add fields
 * - null values are never written
 * - default values are never written
 */
public val ProtocolJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = false
}
