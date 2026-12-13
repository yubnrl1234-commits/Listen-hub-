package dev.listenhub.app.ui.servers

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.listenhub.app.data.BadgeTone
import dev.listenhub.app.data.NameStore
import dev.listenhub.app.data.PartyLauncher
import dev.listenhub.app.data.PoolPort
import dev.listenhub.app.data.ServerRow
import dev.listenhub.app.data.ServersUiState
import dev.listenhub.app.data.toneFor
import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.InMemoryKeyStore
import dev.listenhub.client.net.InviteLink
import dev.listenhub.client.net.InviteResult
import dev.listenhub.client.net.KeyStore
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.pool.PoolCreateResult
import dev.listenhub.client.pool.PoolServer
import dev.listenhub.client.pool.ServerEntry
import dev.listenhub.client.pool.ServerStatus
import dev.listenhub.client.session.PartySession
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/** The session the party screen will take over. */
data class PartyReady(val session: PartySession, val code: String, val label: String)

class ServersViewModel(
    private val pool: PoolPort,
    private val prefs: NameStore,
    private val launcher: PartyLauncher,
    externalScope: CoroutineScope? = null,
    /** Where an invite key is stored before the join, for the new session to read. */
    private val keys: KeyStore = InMemoryKeyStore(),
) : ViewModel() {

    private val scope: CoroutineScope = externalScope ?: viewModelScope

    private val refreshing = MutableStateFlow(false)
    private val busy = MutableStateFlow(false)
    private val message = MutableStateFlow<String?>(null)
    private val name = MutableStateFlow(prefs.displayName)
    private val ready = MutableStateFlow<PartyReady?>(null)
    private val encrypted = MutableStateFlow(true)

    val partyReady: StateFlow<PartyReady?> = ready

    val ui: StateFlow<ServersUiState> = combine(
        pool.servers,
        pool.best,
        refreshing,
        busy,
        message,
    ) { servers, best, isRefreshing, isBusy, text ->
        ServersUiState(
            servers = rowsFor(servers, best),
            best = best?.address?.httpBaseUrl,
            refreshing = isRefreshing,
            busy = isBusy,
            message = text,
            plainHttpNote = servers.any { it.entry.address.scheme == "http" },
        )
    }
        .combine(name) { state, displayName -> state.copy(displayName = displayName) }
        .combine(encrypted) { state, encryptedChat -> state.copy(encryptedChat = encryptedChat) }
        .stateIn(scope, SharingStarted.Eagerly, ServersUiState(displayName = prefs.displayName))

    /** The “Encrypted chat” switch. Turning it off only affects the next party. */
    fun setEncrypted(value: Boolean) {
        encrypted.value = value
    }

    fun refresh() {
        if (refreshing.value) return
        scope.launch {
            refreshing.value = true
            runCatching { pool.refresh() }
            refreshing.value = false
        }
    }

    fun setDisplayName(value: String) {
        name.value = value
        prefs.displayName = value
    }

    fun addServer(label: String, rawAddress: String): Boolean {
        val address = try {
            ServerAddress.parse(rawAddress)
        } catch (error: IllegalArgumentException) {
            message.value = error.message
            return false
        }
        val current = pool.servers.value
        if (current.any { it.entry.address.httpBaseUrl == address.httpBaseUrl }) {
            message.value = "That server is already in the list."
            return false
        }
        val trimmed = label.trim().ifEmpty { address.authority }
        pool.add(ServerEntry(address, trimmed))
        message.value = if (address.scheme == "http") PLAIN_HTTP_NOTE else null
        refresh()
        return true
    }

    fun removeServer(row: ServerRow) = pool.remove(row.address)

    fun setEnabled(row: ServerRow, enabled: Boolean) = pool.setEnabled(row.address, enabled)

    fun move(row: ServerRow, delta: Int) {
        val order = pool.servers.value.map { it.entry.address }
        val from = order.indexOfFirst { it.httpBaseUrl == row.address.httpBaseUrl }
        val to = from + delta
        if (from < 0 || to !in order.indices) return
        val next = order.toMutableList().apply { add(to, removeAt(from)) }
        pool.reorder(next)
    }

    fun createParty() {
        if (busy.value) return
        val displayName = name.value.trim().ifEmpty { "Tester" }
        scope.launch {
            busy.value = true
            message.value = null
            when (val result = launcher.create(displayName, plainChat = !encrypted.value)) {
                is PoolCreateResult.Created -> {
                    val attempts = result.attemptedServers.map { it.label }
                    message.value = if (attempts.size > 1) {
                        "Fallback: tried ${attempts.joinToString(", ")}; party created on ${result.entry.label}."
                    } else {
                        "Party created on ${result.entry.label}."
                    }
                    ready.value = PartyReady(result.session, result.session.partyCode, result.entry.label)
                }
                is PoolCreateResult.ClientError ->
                    message.value = "Create failed: ${result.error.code} (${result.error.message})"
                is PoolCreateResult.AllServersFailed ->
                    message.value = if (result.reasons.isEmpty()) {
                        "No enabled server. Add a server first."
                    } else {
                        "Every server failed: " + result.reasons.joinToString("; ") { "${it.entry.label}: ${it.reason}" }
                    }
            }
            busy.value = false
        }
    }

    fun join(rawCode: String, rawAddress: String) {
        if (busy.value) return
        val parsed = InviteLink.parse(rawCode)
        val link = when (parsed) {
            is InviteResult.Ok -> parsed.link
            InviteResult.InviteKeyInvalid -> {
                message.value = "The invite link has an invalid key. Ask for a new link."
                return
            }
            InviteResult.NotALink -> InviteLink(InviteLink.normalizeCode(rawCode))
        }
        val code = link.code
        if (code.isEmpty()) {
            message.value = "Enter a party code or paste an invite link."
            return
        }
        val addressText = link.server?.httpBaseUrl?.takeIf { it.isNotBlank() } ?: rawAddress.trim().ifEmpty {
            pool.best.value?.address?.httpBaseUrl ?: ""
        }
        if (addressText.isEmpty()) {
            message.value = "Enter a server address or add a server first."
            return
        }
        val address = try {
            ServerAddress.parse(addressText)
        } catch (error: IllegalArgumentException) {
            message.value = error.message
            return
        }
        val displayName = name.value.trim().ifEmpty { "Tester" }
        // The key of the invite never leaves the device, and the new session reads
        // it from the same store before it opens the socket.
        link.key?.let { keys.put(address, code, it) }
        scope.launch {
            busy.value = true
            message.value = null
            when (val result = launcher.join(address, code, displayName)) {
                is ApiResult.Success -> {
                    val session = result.value
                    ready.value = PartyReady(session, session.partyCode, address.authority)
                }
                is ApiResult.ApiError ->
                    message.value = "Join failed: ${result.code} (${result.message})"
                is ApiResult.NetworkFailure ->
                    message.value = "Join failed: the server did not answer."
            }
            busy.value = false
        }
    }

    fun consumePartyReady() {
        ready.value = null
    }

    fun clearMessage() {
        message.value = null
    }

    companion object {
        const val PLAIN_HTTP_NOTE = "plain HTTP: use only on a trusted local network"
    }
}

/** Turns pool rows into drawable rows. Unknown, down and checking have no latency. */
fun rowsFor(servers: List<PoolServer>, best: ServerEntry?): List<ServerRow> = servers.map { server ->
    val status = server.status
    val load = server.loadRatio?.let { " · ${(it * 100).roundToInt()}%" } ?: ""
    val detail = when (status) {
        is ServerStatus.Up -> "${status.latencyMs} ms"
        is ServerStatus.Full -> "Full"
        is ServerStatus.Down -> status.reason
        ServerStatus.Unknown -> "unknown"
        ServerStatus.Checking -> "checking…"
    } + load + if (server.stale) " · stale" else ""
    ServerRow(
        address = server.entry.address,
        label = server.entry.label,
        addressText = server.entry.address.httpBaseUrl,
        enabled = server.entry.enabled,
        isBest = best != null && best.address.httpBaseUrl == server.entry.address.httpBaseUrl,
        tone = when (status) {
            is ServerStatus.Full -> BadgeTone.Full
            is ServerStatus.Up -> toneFor(server.level)
            else -> BadgeTone.Gray
        },
        detail = detail,
    )
}
