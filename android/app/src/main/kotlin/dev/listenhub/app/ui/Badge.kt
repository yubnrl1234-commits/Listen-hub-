package dev.listenhub.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.listenhub.app.data.BadgeTone
import dev.listenhub.app.data.toneFor
import dev.listenhub.client.clock.LatencyLevel

/** The colour of one tone. Gray means unknown, down or disconnected. */
fun colorFor(tone: BadgeTone): Color = when (tone) {
    BadgeTone.Gray -> Color(0xFF8A8A8A)
    BadgeTone.Green -> Color(0xFF2E7D32)
    BadgeTone.Amber -> Color(0xFFE6A700)
    BadgeTone.Red -> Color(0xFFC62828)
    BadgeTone.Full -> Color(0xFF6A1B9A)
}

/** The text of the latency chip. */
fun badgeText(latencyMs: Long?, level: LatencyLevel): String =
    if (level == LatencyLevel.Disconnected || latencyMs == null) "— ms" else "$latencyMs ms"

/** A small rounded chip with the latency and its colour. */
@Composable
fun LatencyBadge(latencyMs: Long?, level: LatencyLevel, modifier: Modifier = Modifier) {
    val tone = toneFor(level)
    Text(
        text = badgeText(latencyMs, level),
        color = Color.White,
        fontSize = 12.sp,
        modifier = modifier
            .background(colorFor(tone), RoundedCornerShape(50))
            .padding(horizontal = 10.dp, vertical = 4.dp),
    )
}

/** A filled dot in the tone colour. */
@Composable
fun ToneDot(tone: BadgeTone, modifier: Modifier = Modifier) {
    Text(
        text = "●",
        color = colorFor(tone),
        fontSize = 14.sp,
        modifier = modifier,
    )
}
