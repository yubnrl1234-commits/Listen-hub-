package dev.listenhub.app

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import dev.listenhub.app.data.AppPrefs
import dev.listenhub.app.data.PartyLauncher
import dev.listenhub.app.data.PoolPort
import dev.listenhub.app.data.PoolPortImpl
import dev.listenhub.client.net.ApiResult
import dev.listenhub.client.net.HubApi
import dev.listenhub.client.net.HubSocketFactory
import dev.listenhub.client.net.OkHttpHubSocketFactory
import dev.listenhub.client.net.ServerAddress
import dev.listenhub.client.pool.PoolCreateResult
import dev.listenhub.client.pool.ServerPool
import dev.listenhub.client.session.PartySession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** One place for the objects the app shares, and the pool's network hook. */
class AppGraph(context: Context) : PartyLauncher {

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val prefs = AppPrefs(context)
    private val api = HubApi()
    private val socketFactory: HubSocketFactory = OkHttpHubSocketFactory()
    private val pool = ServerPool(scope, prefs, api, socketFactory = socketFactory)

    val poolPort: PoolPort = PoolPortImpl(pool)

    /** The session that the party screen will take over. */
    var pendingSession: PartySession? = null

    init {
        scope.launch { pool.refresh() }
        runCatching {
            val manager = context.getSystemService(ConnectivityManager::class.java)
            manager?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    scope.launch { pool.invalidate() }
                }
            })
        }
    }

    override suspend fun create(displayName: String): PoolCreateResult = pool.createParty(displayName)

    override suspend fun join(address: ServerAddress, code: String, displayName: String): ApiResult<PartySession> {
        val session = PartySession(scope, api, socketFactory)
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
