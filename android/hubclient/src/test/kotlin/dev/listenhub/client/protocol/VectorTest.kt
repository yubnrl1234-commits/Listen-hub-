package dev.listenhub.client.protocol

import kotlin.test.Test
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/**
 * Drives the codec with docs/protocol-vectors. The files are subset
 * expectations, so a frame counts when the codec reproduces or accepts every
 * key the vector writes. Frames that cannot be parsed as a whole frame are
 * listed as skipped, with the reason.
 */
class VectorTest {
    /** Keys that only a complete frame has. A frame without them is a partial expectation. */
    private val requiredKeys = mapOf(
        "welcome" to listOf("you", "party"),
        "members" to listOf("members"),
        "state" to listOf("playback"),
        "queue" to listOf("queue"),
        "pong" to emptyList(),
        "error" to listOf("error"),
        "bye" to listOf("reason"),
        "activity" to listOf("action"),
        "chat" to emptyList(),
    )

    @Test
    fun `client send frames match a client frame that re-encodes`() {
        val files = vectorFiles()
        assertTrue(files.isNotEmpty(), "no vector files in ${vectorDirectory().absolutePath}")

        val problems = mutableListOf<String>()
        val skipped = mutableListOf<String>()
        var checked = 0

        for (file in files) {
            for ((index, step) in stepsOf(file).withIndex()) {
                if (step.stringOrNull("do") != "ws_send") continue
                val frame = step["frame"] as? JsonObject ?: continue
                val where = "${file.name} step ${index + 1}"
                val client = toClientFrame(frame)
                if (client == null) {
                    skipped += "$where: no client frame for $frame"
                    continue
                }
                checked++
                subsetMismatch(frame, parseJson(client.encode()))?.let { problems += "$where: $it" }
            }
        }

        println("vector client frames: $checked checked, ${skipped.size} skipped")
        skipped.forEach { println("  skipped $it") }
        assertTrue(problems.isEmpty(), problems.joinToString("\n"))
        assertTrue(checked > 50, "expected many client frames, checked $checked")
    }

    @Test
    fun `server expectation frames are accepted by the parser`() {
        val files = vectorFiles()
        assertTrue(files.isNotEmpty(), "no vector files in ${vectorDirectory().absolutePath}")

        val problems = mutableListOf<String>()
        val wildcardSkips = mutableListOf<String>()
        val partialSkips = mutableListOf<String>()
        var checked = 0

        for (file in files) {
            for ((index, step) in stepsOf(file).withIndex()) {
                if (step.stringOrNull("do") != "expect_frames") continue
                val frames = step["frames"] as? JsonArray ?: continue
                for ((frameIndex, element) in frames.withIndex()) {
                    val frame = element as? JsonObject ?: continue
                    val where = "${file.name} step ${index + 1} frame ${frameIndex + 1}"
                    if (hasAbsentMarker(frame)) {
                        wildcardSkips += "$where: <absent> marker"
                        continue
                    }
                    val type = frame.stringOrNull("type")
                    if (type != null && type !in requiredKeys) {
                        problems += "$where: unknown frame type $type"
                        continue
                    }
                    val decoded = decodeServerFrame(frame.toString())
                    if (decoded !is ServerFrame.Unknown) {
                        checked++
                        continue
                    }
                    val missingKeys = requiredKeys[type].orEmpty().filter { it !in frame }
                    if (missingKeys.isNotEmpty()) {
                        partialSkips += "$where: partial $type frame, no ${missingKeys.joinToString()}"
                    } else {
                        problems += "$where: parser returned Unknown for a complete $type frame"
                    }
                }
            }
        }

        val skipped = wildcardSkips.size + partialSkips.size
        println(
            "vector server frames: $checked decoded, $skipped skipped " +
                "(${wildcardSkips.size} with an <absent> marker, ${partialSkips.size} partial frames)",
        )
        wildcardSkips.forEach { println("  skipped $it") }
        partialSkips.forEach { println("  skipped $it") }
        assertTrue(problems.isEmpty(), problems.joinToString("\n"))
        assertTrue(checked > 100, "expected many server frames, checked $checked")
    }
}
