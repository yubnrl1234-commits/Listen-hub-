package dev.listenhub.app

import dev.listenhub.app.data.BadgeTone
import dev.listenhub.app.data.toneFor
import dev.listenhub.app.ui.badgeText
import dev.listenhub.app.ui.party.ChatRow
import dev.listenhub.app.ui.party.adviceText
import dev.listenhub.app.ui.party.chatRows
import dev.listenhub.app.ui.party.connectionText
import dev.listenhub.app.ui.party.memberRows
import dev.listenhub.client.clock.LatencyLevel
import dev.listenhub.client.net.InviteLink
import dev.listenhub.client.net.InviteResult
import dev.listenhub.client.playback.PlaybackAdvice
import dev.listenhub.client.protocol.Member
import dev.listenhub.client.session.ChatKind
import dev.listenhub.client.session.ChatMessage
import dev.listenhub.client.session.ConnectionState
import dev.listenhub.client.session.UnreadableReason
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class UiMappingTest {

    @Test
    fun `every latency level has its tone`() {
        assertEquals(BadgeTone.Gray, toneFor(LatencyLevel.Disconnected))
        assertEquals(BadgeTone.Green, toneFor(LatencyLevel.Good))
        assertEquals(BadgeTone.Amber, toneFor(LatencyLevel.Fair))
        assertEquals(BadgeTone.Red, toneFor(LatencyLevel.Poor))
    }

    @Test
    fun `badge text shows the latency or a dash`() {
        assertEquals("120 ms", badgeText(120, LatencyLevel.Fair))
        assertEquals("— ms", badgeText(null, LatencyLevel.Disconnected))
    }

    @Test
    fun `connection text covers every state`() {
        assertEquals("Disconnected", connectionText(ConnectionState.Disconnected))
        assertEquals("Connecting", connectionText(ConnectionState.Connecting))
        assertEquals("Reconnecting 1", connectionText(ConnectionState.Reconnecting(1)))
        assertEquals("Closed: bye", connectionText(ConnectionState.Closed("bye")))
    }

    @Test
    fun `member rows mark host, you and presence`() {
        val you = Member("m1", "u1", "Me", isHost = true, connected = true)
        val other = Member("m2", "u2", "Other", isHost = false, connected = false)
        val rows = memberRows(listOf(you, other), you)
        assertTrue(rows[0].isYou)
        assertTrue(rows[0].isHost)
        assertEquals(false, rows[1].connected)
    }

    @Test
    fun `advice text explains each advice`() {
        assertEquals("None", adviceText(PlaybackAdvice.None))
        assertEquals("Seek to 10 ms", adviceText(PlaybackAdvice.Seek(10)))
        assertTrue(adviceText(PlaybackAdvice.Nudge(1.03, 33)).startsWith("Nudge x1.03"))
    }

    @Test
    fun `invite links give the code and the server`() {
        val parsed = InviteLink.parse("bitchord://party/ABC123?server=https%3A%2F%2Fhub.test")
        val link = assertIs<InviteResult.Ok>(parsed).link
        assertEquals("ABC123", link.code)
        assertEquals("https://hub.test", link.server?.httpBaseUrl)
    }

    @Test
    fun `intent invite links are read too`() {
        val parsed = InviteLink.parse("intent://party/oxyz12?server=http://192.168.1.5:8000#Intent;scheme=bitchord;end")
        val link = assertIs<InviteResult.Ok>(parsed).link
        assertEquals("0XYZ12", link.code)
        assertEquals("http://192.168.1.5:8000", link.server?.httpBaseUrl)
    }

    @Test
    fun `a plain code is a code-only invite`() {
        val link = assertIs<InviteResult.Ok>(InviteLink.parse("ABC123")).link
        assertEquals("ABC123", link.code)
        assertEquals(null, link.server)
        assertEquals(null, link.key)
        assertEquals("ABC123", InviteLink.normalizeCode(" abc-123 "))
    }

    @Test
    fun `chat rows mark a locked message and an encrypted message`() {
        val rows = chatRows(
            listOf(
                ChatMessage("m1", "Alice", 1, "hello", ChatKind.Plain),
                ChatMessage("m2", "Bob", 2, "secret", ChatKind.Encrypted),
                ChatMessage("m3", "Carol", 3, null, ChatKind.Unreadable(UnreadableReason.NoKey)),
                ChatMessage("m4", "Dave", 4, null, ChatKind.Unreadable(UnreadableReason.AuthFailed)),
            ),
        )
        assertFalse(rows[0].locked)
        assertFalse(rows[0].encrypted)
        assertEquals("hello", rows[0].text)
        assertTrue(rows[1].encrypted)
        assertEquals("secret", rows[1].text)
        assertTrue(rows[2].locked)
        assertEquals("Can't read this message: no key", rows[2].text)
        assertTrue(rows[3].locked)
        assertEquals("Can't read this message: wrong key", rows[3].text)
        assertEquals(ChatRow("Alice", "hello"), rows[0])
    }
}
