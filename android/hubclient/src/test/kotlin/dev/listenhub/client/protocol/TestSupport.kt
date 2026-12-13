package dev.listenhub.client.protocol

import java.io.File
import kotlin.test.assertEquals
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement

internal fun parseJson(text: String): JsonElement = try {
    ProtocolJson.parseToJsonElement(text)
} catch (error: Exception) {
    error("test sample is not JSON: $text")
}

internal fun assertJsonEquals(expected: String, actual: String) {
    assertEquals(parseJson(expected), parseJson(actual), "actual was $actual")
}

internal fun assertEncodes(frame: ClientFrame, expected: String) {
    assertEquals(parseJson(expected), parseJson(frame.encode()), "frame encoded to ${frame.encode()}")
}

internal fun JsonObject.stringOrNull(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

internal fun JsonObject.longOrNull(key: String): Long? =
    (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toLongOrNull()

internal fun JsonObject.intOrNull(key: String): Int? =
    (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toIntOrNull()

internal fun JsonObject.booleanOrNull(key: String): Boolean? =
    (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toBooleanStrictOrNull()

internal fun JsonObject.trackOrNull(key: String): Track? =
    (this[key] as? JsonObject)?.let { ProtocolJson.decodeFromJsonElement<Track>(it) }

internal fun JsonObject.tracksOrNull(key: String): List<Track>? =
    (this[key] as? JsonArray)?.map { ProtocolJson.decodeFromJsonElement<Track>(it) }

internal fun vectorDirectory(): File = File("../docs/protocol-vectors")

internal fun vectorFiles(): List<File> =
    vectorDirectory().listFiles { file -> file.isFile && file.name.endsWith(".json") }
        ?.sortedBy { it.name }
        ?: emptyList()

internal fun stepsOf(file: File): List<JsonObject> {
    val scenario = parseJson(file.readText()) as? JsonObject ?: return emptyList()
    val steps = scenario["steps"] as? JsonArray ?: return emptyList()
    return steps.mapNotNull { it as? JsonObject }
}

/** True when any value is the `<absent>` marker, which no model can represent. */
internal fun hasAbsentMarker(element: JsonElement): Boolean = when (element) {
    is JsonObject -> element.values.any { hasAbsentMarker(it) }
    is JsonArray -> element.any { hasAbsentMarker(it) }
    is JsonPrimitive -> element.isString && element.content == "<absent>"
    else -> false
}

/** Every key of [expected] must exist in [actual] with an equal value. Arrays must match in full. */
internal fun subsetMismatch(
    expected: JsonElement,
    actual: JsonElement,
    path: String = "$",
): String? {
    if (expected is JsonObject && actual is JsonObject) {
        for ((key, value) in expected) {
            val other = actual[key] ?: return "$path.$key is missing"
            subsetMismatch(value, other, "$path.$key")?.let { return it }
        }
        return null
    }
    if (expected is JsonArray && actual is JsonArray) {
        if (expected.size != actual.size) {
            return "$path has ${actual.size} items, expected ${expected.size}"
        }
        for (index in expected.indices) {
            subsetMismatch(expected[index], actual[index], "$path[$index]")?.let { return it }
        }
        return null
    }
    return if (expected == actual) null else "$path is $actual, expected $expected"
}

/** Map one vector `ws_send` frame to the client frame that produces the same JSON. */
internal fun toClientFrame(frame: JsonObject): ClientFrame? = when (frame.stringOrNull("type")) {
    "ping" -> ClientFrame.Ping(frame["clientMs"] ?: JsonNull)
    "sync" -> ClientFrame.Sync
    "syncQueue" -> ClientFrame.SyncQueue
    "report" -> ClientFrame.Report(
        frame.longOrNull("positionMs") ?: 0L,
        frame.booleanOrNull("isPlaying") ?: false,
    )
    "chat" -> {
        val enc = frame["enc"] as? JsonPrimitive
        when {
            enc == null -> ClientFrame.Chat(frame.stringOrNull("text") ?: "")
            // A vector that sends `enc` 2 or a string `enc` is a deliberate bad
            // frame; the client can only produce the valid one, so it is skipped.
            enc.isString || enc.content != "1" -> null
            else -> ClientFrame.EncryptedChat(
                nonce = frame.stringOrNull("nonce") ?: "",
                ct = frame.stringOrNull("ct") ?: "",
            )
        }
    }
    "control" -> toControlFrame(frame)
    else -> null
}

private fun toControlFrame(frame: JsonObject): ClientFrame.Control? = when (frame.stringOrNull("action")) {
    "play" -> Play(frame.longOrNull("positionMs"))
    "pause" -> Pause(frame.longOrNull("positionMs"))
    "seek" -> Seek(frame.longOrNull("positionMs"))
    "setTrack" -> SetTrack(
        track = frame.trackOrNull("track"),
        positionMs = frame.longOrNull("positionMs"),
        isPlaying = frame.booleanOrNull("isPlaying"),
        queueIndex = frame.intOrNull("queueIndex"),
    )
    "setQueue" -> SetQueue(
        queue = frame.tracksOrNull("queue") ?: emptyList(),
        queueIndex = frame.intOrNull("queueIndex"),
    )
    "queueAdd" -> QueueAdd(
        track = frame.trackOrNull("track"),
        tracks = frame.tracksOrNull("tracks"),
        playNext = frame.booleanOrNull("playNext"),
    )
    "queueRemove" -> QueueRemove(
        videoId = frame.stringOrNull("videoId"),
        index = frame.intOrNull("index"),
    )
    "queueClear" -> QueueClear
    "queueMove" -> QueueMove(
        fromIndex = frame.intOrNull("fromIndex"),
        toIndex = frame.intOrNull("toIndex"),
        videoId = frame.stringOrNull("videoId"),
    )
    "next" -> Next
    "previous" -> Previous
    "setMaxMembers" -> SetMaxMembers(frame.intOrNull("maxMembers"))
    "setAutoplay" -> SetAutoplay(frame.booleanOrNull("enabled"))
    "setHostOnlyControl" -> SetHostOnlyControl(frame.booleanOrNull("enabled"))
    "kick" -> Kick(frame.stringOrNull("memberId") ?: "")
    else -> null
}
