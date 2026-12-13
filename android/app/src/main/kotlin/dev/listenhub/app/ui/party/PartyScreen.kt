package dev.listenhub.app.ui.party

import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import dev.listenhub.app.ui.LatencyBadge
import kotlinx.coroutines.flow.SharedFlow

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PartyScreen(
    ui: PartyUiState,
    snackbarMessages: SharedFlow<String>,
    onPlay: () -> Unit,
    onPause: () -> Unit,
    onSeekBy: (Long) -> Unit,
    onSetTrack: (String, String) -> Unit,
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    onKick: (String) -> Unit,
    onSendChat: (String) -> Unit,
    onAddKey: (String) -> Unit,
    onReconnect: () -> Unit,
    onLeave: () -> Unit,
    onBackToServers: () -> Unit,
) {
    val hostState = remember { SnackbarHostState() }
    LaunchedEffect(snackbarMessages) {
        snackbarMessages.collect { text -> hostState.showSnackbar(text) }
    }
    var tab by rememberSaveable { mutableIntStateOf(0) }
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current

    Scaffold(
        snackbarHost = { SnackbarHost(hostState) },
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(ui.code.ifEmpty { "Party" }, style = MaterialTheme.typography.titleMedium)
                        Text(ui.serverLabel, style = MaterialTheme.typography.labelSmall)
                    }
                },
                actions = {
                    if (ui.encrypted) {
                        Text("🔒", modifier = Modifier.padding(end = 4.dp))
                    }
                    LatencyBadge(ui.latencyMs, ui.level, Modifier.padding(end = 4.dp))
                    TextButton(onClick = onLeave) { Text("Leave") }
                },
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(ui.connectionText, style = MaterialTheme.typography.bodyMedium)
                    ui.closedReason?.let { reason ->
                        Text("Reason: $reason", style = MaterialTheme.typography.bodySmall)
                    }
                }
                if (ui.canReconnect) {
                    Button(onClick = onReconnect) { Text("Reconnect now") }
                }
            }
            if (ui.encrypted) {
                Text(
                    "Encrypted chat: the server relays ciphertext only.",
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp),
                )
            }
            ui.inviteLink?.let { link ->
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedButton(onClick = {
                        clipboard.setText(AnnotatedString(link))
                        val send = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, link)
                        }
                        context.startActivity(Intent.createChooser(send, "Share invite"))
                    }) { Text("Share invite") }
                    TextButton(onClick = {
                        clipboard.setText(AnnotatedString(link))
                    }) { Text("Copy") }
                }
                Text(
                    ui.shareNote,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp),
                )
            }
            if (ui.closedReason != null) {
                ClosedBanner(ui.closedReason, onBackToServers)
            }
            TabRow(selectedTabIndex = tab) {
                TABS.forEachIndexed { index, title ->
                    Tab(selected = tab == index, onClick = { tab = index }, text = { Text(title) })
                }
            }
            when (tab) {
                0 -> MembersTab(ui, onKick, Modifier.weight(1f))
                1 -> ChatTab(ui, onSendChat, onAddKey, Modifier.weight(1f))
                2 -> PlaybackTab(ui, onPlay, onPause, onSeekBy, onSetTrack, onPrevious, onNext, Modifier.weight(1f))
                else -> LogTab(ui.log, Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun ClosedBanner(reason: String, onBackToServers: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(Modifier.weight(1f)) {
            Text("Session closed", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.error)
            Text("Reason: $reason", style = MaterialTheme.typography.bodySmall)
        }
        Button(onClick = onBackToServers) { Text("Servers") }
    }
}

private val TABS = listOf("Members", "Chat", "Playback", "Log")
