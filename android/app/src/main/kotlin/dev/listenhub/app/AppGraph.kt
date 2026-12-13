package dev.listenhub.app

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import dev.listenhub.app.data.AppPrefs
import dev.listenhub.app.data.PartyLauncher
import dev.listenhub.app.data.PoolPort
import dev.listenhub.app.data.PoolPortImpl
import dev.listenhub.app.data.PrefsKeyStore
import dev.listenhub.client.net.KeyStore
import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.HubApi
import dev.listenhub.client.net.HubSocketFactory
import dev.listenhub.client.net.OkHttpHubSocketFactory
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.pool.PoolCreateResult
import dev.listenhub.client.pool.ServerPool
import dev.listenhub.client.session.PartySession
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch

/** One place for the objects the app shares, and the pool's network hook. */
class AppGraph(context: Context) : PartyLauncher {

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val prefs = AppPrefs(context)
    /** Room keys in private preferences, purged of keys older than 24 h at start-up. */
    val keys: KeyStore = PrefsKeyStore(context)
    private val api = HubApi()
    private val socketFactory: HubSocketFactory = OkHttpHubSocketFactory()
    private val pool = ServerPool(scope, prefs, api, socketFactory = socketFactory, keyStore = keys)

    val poolPort: PoolPort = PoolPortImpl(pool)

    /** The session that the party screen will take over. */
    var pendingSession: PartySession? = null

    private val _lifecycleEvents = MutableSharedFlow<String>(
        extraBufferCapacity = 16,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )

    /** Log lines for the whole app, such as when it went to the background. */
    val lifecycleEvents: SharedFlow<String> = _lifecycleEvents.asSharedFlow()

    init {
        scope.launch { pool.refresh() }
        runCatching {
            val manager = context.getSystemService(ConnectivityManager::class.java)
            manager?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    pendingSession?.onNetworkChanged()
                    scope.launch { pool.invalidate() }
                }
            })
        }
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                _lifecycleEvents.tryEmit(EVENT_FOREGROUND)
                scope.launch { pool.onForeground() }
                pendingSession?.onForeground()
            }

            override fun onStop(owner: LifecycleOwner) {
                _lifecycleEvents.tryEmit(EVENT_BACKGROUND)
            }
        })
    }

    companion object {
        /** Log text for the Log tab when the app leaves the foreground. */
        const val EVENT_BACKGROUND: String = "app went to background"
        /** Log text for the Log tab when the app returns to the foreground. */
        const val EVENT_FOREGROUND: String = "app came to foreground"
    }

    override suspend fun create(displayName: String, plainChat: Boolean): PoolCreateResult =
        pool.createParty(displayName, plainChat = plainChat)

    override suspend fun join(address: ServerAddress, code: String, displayName: String): ApiResult<PartySession> {
        // The session reads the room key of the invite from the shared key store.
        val session = PartySession(scope, api, socketFactory, keyStore = keys)
        return session.join(address, code, displayName)
    }
}

class ListenHubApp : Application() {
    lateinit var graph: AppGraph
        private set

    override fun onCreate() {
        super.onCreate()
        graph = AppGraph(this)
    }
}
