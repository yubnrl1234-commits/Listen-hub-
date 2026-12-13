package dev.listenhub.app.ui.party

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

@Composable
fun MembersTab(ui: PartyUiState, onKick: (String) -> Unit, modifier: Modifier = Modifier) {
    LazyColumn(modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        items(ui.members, key = { it.memberId }) { member ->
            Row(
                Modifier.fillMaxWidth().padding(vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        buildString {
                            append(member.name)
                            if (member.isYou) append(" (you)")
                        },
                        fontWeight = FontWeight.Medium,
                    )
                    Text(
                        buildString {
                            if (member.isHost) append("host · ")
                            append(if (member.connected) "connected" else "offline")
                        },
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                if (ui.isHost && !member.isYou) {
                    TextButton(onClick = { onKick(member.memberId) }) { Text("Kick") }
                }
            }
            HorizontalDivider()
        }
    }
}

@Composable
fun ChatTab(
    ui: PartyUiState,
    onSend: (String) -> Unit,
    onAddKey: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (!ui.chatAvailable) {
        Text(
            "This server does not support chat",
            modifier = modifier.fillMaxSize().padding(16.dp),
            style = MaterialTheme.typography.bodyMedium,
        )
        return
    }
    var text by rememberSaveable { mutableStateOf("") }
    val listState = rememberLazyListState()
    LaunchedEffect(ui.chat.size) {
        if (ui.chat.isNotEmpty()) listState.animateScrollToItem(ui.chat.lastIndex)
    }
    Column(modifier.fillMaxSize()) {
        if (ui.chatNeedsKey) {
            KeyBanner(onAddKey)
        }
        LazyColumn(state = listState, modifier = Modifier.weight(1f).fillMaxWidth()) {
            items(ui.chat) { message ->
                Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) {
                    Text(
                        if (message.encrypted) "🔒 ${message.author}" else message.author,
                        style = MaterialTheme.typography.labelSmall,
                    )
                    if (message.locked) {
                        Text(
                            message.text,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.error,
                        )
                    } else {
                        Text(message.text)
                    }
                }
            }
        }
        Row(
            Modifier.fillMaxWidth().padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                label = { Text("Message") },
                modifier = Modifier.weight(1f),
                singleLine = false,
            )
            Button(onClick = {
                onSend(text)
                text = ""
            }) { Text("Send") }
        }
    }
}

/** The Chat banner of a party whose key this device does not have yet. */
@Composable
private fun KeyBanner(onAddKey: (String) -> Unit) {
    var keyText by rememberSaveable { mutableStateOf("") }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            "This party is encrypted. Paste the invite link or key to read the chat.",
            style = MaterialTheme.typography.bodySmall,
        )
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedTextField(
                value = keyText,
                onValueChange = { keyText = it },
                label = { Text("Paste the invite link or key") },
                singleLine = true,
                modifier = Modifier.weight(1f),
            )
            Button(onClick = {
                onAddKey(keyText)
                keyText = ""
            }) { Text("Add key") }
        }
        HorizontalDivider()
    }
}

@Composable
fun PlaybackTab(
    ui: PartyUiState,
    onPlay: () -> Unit,
    onPause: () -> Unit,
    onSeekBy: (Long) -> Unit,
    onSetTrack: (String, String) -> Unit,
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var trackId by rememberSaveable { mutableStateOf("") }
    var trackTitle by rememberSaveable { mutableStateOf("") }
    Column(modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Fake player: no audio, it only follows the advice.", style = MaterialTheme.typography.bodySmall)
        OutlinedTextField(
            value = trackId,
            onValueChange = { trackId = it },
            label = { Text("Track id") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = trackTitle,
            onValueChange = { trackTitle = it },
            label = { Text("Track title") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onPlay) { Text("Play") }
            Button(onClick = onPause) { Text("Pause") }
            Button(onClick = { onSetTrack(trackId, trackTitle) }) { Text("Set track") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onPrevious) { Text("Previous") }
            Button(onClick = onNext) { Text("Next") }
            Button(onClick = { onSeekBy(-10_000) }) { Text("-10 s") }
            Button(onClick = { onSeekBy(10_000) }) { Text("+10 s") }
        }
        HorizontalDivider(Modifier.padding(vertical = 4.dp))
        PlaybackReadout(ui.playback)
    }
}

@Composable
private fun PlaybackReadout(playback: PlaybackUi) {
    val rows = listOf(
        "Track" to "${playback.trackTitle.ifBlank { "-" }} (${playback.trackId.ifBlank { "-" }})",
        "Player" to if (playback.playing) "playing" else "paused",
        "Server playhead" to ms(playback.serverPositionMs),
        "Fake player position" to ms(playback.playerPositionMs),
        "Drift" to (playback.driftMs?.let { "$it ms" } ?: "—"),
        "Advice" to playback.advice,
        "Clock synced" to if (playback.clockSynced) "yes" else "no",
        "Offset / RTT" to "${ms(playback.offsetMs)} / ${ms(playback.roundTripMs)}",
    )
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        rows.forEach { (label, value) ->
            Row(Modifier.fillMaxWidth()) {
                Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                Text(value, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium)
            }
        }
    }
}

private fun ms(value: Long?): String = value?.let { "$it ms" } ?: "—"

@Composable
fun LogTab(log: List<String>, modifier: Modifier = Modifier) {
    val listState = rememberLazyListState()
    LaunchedEffect(log.size) {
        if (log.isNotEmpty()) listState.animateScrollToItem(log.lastIndex)
    }
    LazyColumn(state = listState, modifier = modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        items(log) { line ->
            Text(line, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(vertical = 2.dp))
        }
    }
}
