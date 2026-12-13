package dev.listenhub.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.compose.runtime.collectAsState
import dev.listenhub.app.data.PartySessionPortImpl
import kotlinx.coroutines.flow.MutableStateFlow
import dev.listenhub.app.ui.ListenHubTheme
import dev.listenhub.app.ui.party.PartyScreen
import dev.listenhub.app.ui.party.PartyViewModel
import dev.listenhub.app.ui.servers.PartyReady
import dev.listenhub.app.ui.servers.ServersScreen
import dev.listenhub.app.ui.servers.ServersViewModel
import dev.listenhub.client.session.PartySession

class MainActivity : ComponentActivity() {
    /** An invite link that opened the app, for the Join form. */
    private val invite = MutableStateFlow<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        invite.value = intent?.dataString
        setContent {
            ListenHubTheme { AppRoot(invite) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        invite.value = intent.dataString
    }
}

@Composable
private fun AppRoot(invite: MutableStateFlow<String?>) {
    val context = LocalContext.current
    val graph = (context.applicationContext as ListenHubApp).graph
    val inviteLink by invite.collectAsState()
    var mode by rememberSaveable { mutableStateOf(MODE_SERVERS) }
    var partyLabel by rememberSaveable { mutableStateOf("") }
    var entryId by rememberSaveable { mutableIntStateOf(0) }

    if (mode == MODE_PARTY) {
        val session = graph.pendingSession
        if (session == null) {
            Text("The party session is gone. Go back to the servers screen.")
            TextButton(onClick = { mode = MODE_SERVERS }) { Text("Servers") }
            return
        }
        PartyRoute(
            session = session,
            serverLabel = partyLabel,
            entryId = entryId,
            onExit = { mode = MODE_SERVERS },
        )
    } else {
        ServersRoute(
            graph = graph,
            initialJoin = inviteLink,
            onInitialJoinUsed = { invite.value = null },
            onOpenParty = { ready ->
                graph.pendingSession = ready.session
                partyLabel = ready.label
                entryId += 1
                mode = MODE_PARTY
            },
        )
    }
}

@Composable
private fun ServersRoute(
    graph: AppGraph,
    initialJoin: String?,
    onInitialJoinUsed: () -> Unit,
    onOpenParty: (PartyReady) -> Unit,
) {
    val vm: ServersViewModel = viewModel(
        key = "servers",
        factory = viewModelFactory {
            initializer { ServersViewModel(graph.poolPort, graph.prefs, graph, keys = graph.keys) }
        },
    )
    val ui by vm.ui.collectAsState()
    LaunchedEffect(vm) {
        vm.partyReady.collect { ready ->
            if (ready != null) {
                vm.consumePartyReady()
                onOpenParty(ready)
            }
        }
    }
    ServersScreen(
        ui = ui,
        onAdd = vm::addServer,
        onRemove = vm::removeServer,
        onEnabled = vm::setEnabled,
        onMove = vm::move,
        onRefresh = vm::refresh,
        onNameChange = vm::setDisplayName,
        onEncrypted = vm::setEncrypted,
        onCreate = vm::createParty,
        onJoin = vm::join,
        initialJoin = initialJoin,
        onInitialJoinUsed = onInitialJoinUsed,
    )
}

@Composable
private fun PartyRoute(session: PartySession, serverLabel: String, entryId: Int, onExit: () -> Unit) {
    val context = LocalContext.current
    val vm: PartyViewModel = viewModel(
        key = "party-$entryId",
        factory = viewModelFactory {
            initializer {
                PartyViewModel(
                    session = PartySessionPortImpl(session),
                    serverLabel = serverLabel,
                    appLifecycle = (context.applicationContext as ListenHubApp).graph.lifecycleEvents,
                )
            }
        },
    )
    val ui by vm.ui.collectAsState()
    var confirmLeave by rememberSaveable { mutableStateOf(false) }

    BackHandler { confirmLeave = true }
    if (confirmLeave) {
        AlertDialog(
            onDismissRequest = { confirmLeave = false },
            title = { Text("Leave this party?") },
            confirmButton = {
                TextButton(onClick = {
                    confirmLeave = false
                    vm.leave()
                    onExit()
                }) { Text("Leave") }
            },
            dismissButton = { TextButton(onClick = { confirmLeave = false }) { Text("Stay") } },
        )
    }

    PartyScreen(
        ui = ui,
        snackbarMessages = vm.snackbar,
        onPlay = vm::play,
        onPause = vm::pause,
        onSeekBy = vm::seekBy,
        onSetTrack = vm::setTrack,
        onPrevious = vm::previous,
        onNext = vm::next,
        onKick = vm::kick,
        onSendChat = vm::sendChat,
        onAddKey = vm::addKey,
        onReconnect = vm::reconnectNow,
        onLeave = {
            vm.leave()
            onExit()
        },
        onBackToServers = {
            vm.leave()
            onExit()
        },
    )
}

private const val MODE_SERVERS = "servers"
private const val MODE_PARTY = "party"
