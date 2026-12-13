package dev.listenhub.app.ui.servers

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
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
import dev.listenhub.app.data.ServerRow
import dev.listenhub.app.data.ServersUiState
import dev.listenhub.app.ui.ToneDot

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ServersScreen(
    ui: ServersUiState,
    onAdd: (label: String, address: String) -> Boolean,
    onRemove: (ServerRow) -> Unit,
    onEnabled: (ServerRow, Boolean) -> Unit,
    onMove: (ServerRow, Int) -> Unit,
    onRefresh: () -> Unit,
    onNameChange: (String) -> Unit,
    onEncrypted: (Boolean) -> Unit,
    onCreate: () -> Unit,
    onJoin: (code: String, address: String) -> Unit,
    /** A `listenhub://` or `bitchord://` link that opened the app. */
    initialJoin: String? = null,
    onInitialJoinUsed: () -> Unit = {},
) {
    var showAdd by rememberSaveable { mutableStateOf(false) }
    var code by rememberSaveable { mutableStateOf("") }
    var joinAddress by rememberSaveable { mutableStateOf("") }

    LaunchedEffect(initialJoin) {
        if (!initialJoin.isNullOrBlank()) {
            code = initialJoin
            onInitialJoinUsed()
        }
    }

    Column(Modifier.fillMaxSize().padding(16.dp)) {
        Text("Servers", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        Text(
            "Choose the hubs this app may use. Pull down to probe them again.",
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(bottom = 8.dp),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(bottom = 8.dp)) {
            Button(onClick = { showAdd = true }) { Text("Add server") }
            OutlinedButton(onClick = onRefresh, enabled = !ui.refreshing) {
                Text(if (ui.refreshing) "Refreshing…" else "Refresh")
            }
        }
        if (ui.plainHttpNote) {
            Text(
                ServersViewModel.PLAIN_HTTP_NOTE,
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(bottom = 4.dp),
            )
        }
        ui.message?.let { text ->
            Text(
                text,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(6.dp))
                    .padding(8.dp),
            )
        }

        PullToRefreshBox(
            isRefreshing = ui.refreshing,
            onRefresh = onRefresh,
            modifier = Modifier.weight(1f).fillMaxWidth(),
        ) {
            LazyColumn(Modifier.fillMaxSize()) {
                if (ui.isEmpty) {
                    item {
                        Text(
                            "No server yet. Add a hub address, for example http://192.168.1.10:8000.",
                            modifier = Modifier.padding(vertical = 24.dp),
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
                items(ui.servers, key = { it.addressText }) { row ->
                    ServerRowView(row, onRemove, onEnabled, onMove)
                }
                item {
                    HorizontalDivider(Modifier.padding(vertical = 16.dp))
                    StartPartySection(
                        displayName = ui.displayName,
                        busy = ui.busy,
                        best = ui.best,
                        encrypted = ui.encryptedChat,
                        code = code,
                        joinAddress = joinAddress,
                        onNameChange = onNameChange,
                        onEncrypted = onEncrypted,
                        onCodeChange = { code = it },
                        onAddressChange = { joinAddress = it },
                        onCreate = onCreate,
                        onJoin = { onJoin(code, joinAddress) },
                    )
                }
            }
        }
    }

    if (showAdd) {
        AddServerDialog(
            onDismiss = { showAdd = false },
            onAdd = { label, address ->
                if (onAdd(label, address)) showAdd = false
            },
        )
    }
}

@Composable
private fun ServerRowView(
    row: ServerRow,
    onRemove: (ServerRow) -> Unit,
    onEnabled: (ServerRow, Boolean) -> Unit,
    onMove: (ServerRow, Int) -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ToneDot(row.tone)
        Column(Modifier.weight(1f).padding(horizontal = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(row.label, fontWeight = FontWeight.Medium)
                if (row.isBest) {
                    Text(
                        "best",
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier
                            .padding(start = 6.dp)
                            .background(MaterialTheme.colorScheme.primaryContainer, RoundedCornerShape(4.dp))
                            .padding(horizontal = 4.dp),
                    )
                }
            }
            Text(row.addressText, style = MaterialTheme.typography.bodySmall)
            Text(row.detail, style = MaterialTheme.typography.labelSmall)
        }
        TextButton(onClick = { onMove(row, -1) }) { Text("↑") }
        TextButton(onClick = { onMove(row, 1) }) { Text("↓") }
        Switch(checked = row.enabled, onCheckedChange = { onEnabled(row, it) })
        TextButton(onClick = { menu = true }) { Text("⋯") }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            DropdownMenuItem(text = { Text("Remove") }, onClick = {
                menu = false
                onRemove(row)
            })
        }
    }
}

@Composable
private fun StartPartySection(
    displayName: String,
    busy: Boolean,
    best: String?,
    encrypted: Boolean,
    code: String,
    joinAddress: String,
    onNameChange: (String) -> Unit,
    onEncrypted: (Boolean) -> Unit,
    onCodeChange: (String) -> Unit,
    onAddressChange: (String) -> Unit,
    onCreate: () -> Unit,
    onJoin: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Start a party", style = MaterialTheme.typography.titleMedium)
        OutlinedTextField(
            value = displayName,
            onValueChange = onNameChange,
            label = { Text("Display name") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text("Encrypted chat", style = MaterialTheme.typography.bodyMedium)
                Text(
                    "Messages are encrypted on this device. The server relays ciphertext only.",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Switch(checked = encrypted, onCheckedChange = onEncrypted)
        }
        if (!encrypted) {
            Text(
                ServersUiState.PLAIN_CHAT_WARNING,
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        Button(onClick = onCreate, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
            Text(if (busy) "Working…" else "Create party on the best server")
        }
        HorizontalDivider(Modifier.padding(vertical = 8.dp))
        Text("Join a party", style = MaterialTheme.typography.titleMedium)
        OutlinedTextField(
            value = code,
            onValueChange = onCodeChange,
            label = { Text("Party code or invite link") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = joinAddress,
            onValueChange = onAddressChange,
            label = { Text("Server address (default: best server)") },
            supportingText = { Text(best?.let { "Best: $it" } ?: "No best server yet") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Button(onClick = onJoin, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("Join") }
    }
}

@Composable
private fun AddServerDialog(onDismiss: () -> Unit, onAdd: (String, String) -> Unit) {
    var label by rememberSaveable { mutableStateOf("") }
    var address by rememberSaveable { mutableStateOf("http://") }
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = { TextButton(onClick = { onAdd(label, address) }) { Text("Add") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
        title = { Text("Add server") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = label, onValueChange = { label = it }, label = { Text("Label") }, singleLine = true)
                OutlinedTextField(value = address, onValueChange = { address = it }, label = { Text("Address") }, singleLine = true)
                Text(
                    "Use http:// or https://, for example http://192.168.1.10:8000.",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        },
    )
}
