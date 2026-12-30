# android

A pure Kotlin/JVM client library for the hub protocol. It has no Android
imports, so the code can later be copied into an Android app unchanged.

Status: under construction. The protocol models, the frame codec, the clock and
playback helpers, the REST and socket layer, the session and the server pool
exist. See [app/README.md](app/README.md) for the Android test app that uses
them.

## Layout

```
android/
  settings.gradle.kts        Gradle settings, two modules (:hubclient, :app)
  build.gradle.kts           root build, plugins only
  gradle/libs.versions.toml  version catalog
  hubclient/                 Kotlin JVM library, package dev.listenhub.client
    src/main/kotlin/dev/listenhub/client/protocol/
      ProtocolJson.kt        shared Json configuration
      Models.kt              member, track, playback, queue, party snapshot
      ServerFrame.kt         server frames and decodeServerFrame
      ClientFrame.kt         client frames, ping/sync/report/chat
      ClientControlFrames.kt every control action with its payload
      RestModels.kt          create, join, preview and error bodies
    src/test/kotlin/dev/listenhub/client/protocol/
      ServerFrameTest.kt     one test per server frame type
      ClientFrameTest.kt     one test per client frame encoding
      VectorTest.kt          runs docs/protocol-vectors against the codec
  OPEN_QUESTIONS.md          spec questions and the answers used
```

## Clock, latency and playback

`PartySession` owns a `ClockSync`, a `PingScheduler` and a `Playhead`.

- `PingScheduler` sends a burst of 4 pings 300 ms apart after the welcome, then
  one ping every 15 s.
- `DriftController` seeks only after 2 consecutive readings over 1200 ms, with
  a 6 second cooldown. Nudging (rate changes) is off by default; pass
  `DriftController.Thresholds(nudgingEnabled = true)` to turn it on.

- `latencyMs: StateFlow<Long?>` is the median of the last five round-trip
times, or null before the first pong.
- `latencyLevel: StateFlow<LatencyLevel>` is `Disconnected` whenever the
connection is not `Connected`; otherwise it is `Good` under 100 ms, `Fair` up
to 250 ms and `Poor` above that.
- `clockSynced: StateFlow<Boolean>` turns true after the first pong.
- `playheadPositionMs(): Long?` is the shared position now, or null before the
first playback state.
- `adviceFor(player: PlayerPort): PlaybackAdvice` compares a real player with
the playhead and returns `None`, `Nudge(rate, forMs)` or `Seek(positionMs)`.

A UI can read the badge level like this:

```kotlin
lifecycleScope.launch {
    session.latencyLevel.collect { level ->
        badge.text = when (level) {
            LatencyLevel.Good -> "Good"
            LatencyLevel.Fair -> "Fair"
            LatencyLevel.Poor -> "Poor"
            LatencyLevel.Disconnected -> "Offline"
        }
    }
}
```

A player applies the advice on a timer:

```kotlin
val ticker = launch {
    while (isActive) {
        when (val advice = session.adviceFor(playerAdapter)) {
            is PlaybackAdvice.Seek -> playerAdapter.seekTo(advice.positionMs)
            is PlaybackAdvice.Nudge -> playerAdapter.playAtRate(advice.rate, advice.forMs)
            PlaybackAdvice.None -> Unit
        }
        delay(500)
    }
}
```

The library never starts, stops or seeks audio itself. `PlayerPort` only reads
the player's position and play state.

## Server pool

`ServerPool` keeps the user's list of servers that speak the same protocol,
probes their `GET /healthz` endpoint and creates a party on the best one.

A room lives on exactly one server. The pool falls back to another server only
when it creates a new room. Joining always uses the address from the invite.

```kotlin
val store = InMemoryServerListStore(listOf(
    ServerEntry(ServerAddress.parse("https://hub.example.test"), "Home"),
    ServerEntry(ServerAddress.parse("https://backup.example.test"), "Backup"),
))
val pool = ServerPool(scope, store, HubApi())

pool.refresh()

pool.servers.collect { list ->
    // A settings screen: the entry, its status and a LatencyLevel badge.
    list.forEach { screenRow(it.entry.label, it.status, it.level) }
}

when (val result = pool.createParty("Alice")) {
    is PoolCreateResult.Created -> useSession(result.session, result.entry)
    is PoolCreateResult.ClientError -> showError(result.error.message)
    is PoolCreateResult.AllServersFailed -> showUnreachable(result.reasons)
}
```

- `best: StateFlow<ServerEntry?>` is the server the pool would use now.
- `refresh()` probes all enabled servers in parallel. `invalidate()` clears the
  cached results and probes again; call it when the network changes.
- A probe sends three requests over one connection, drops the first timing and
  uses the smaller of the two warm timings. A server that times out on the
  first request gets one wake-up request after 3 s; that request is not a
  latency sample.
- Another server must be faster by more than 50 ms to replace the preferred
  server or the previous best.
- Two consecutive failures skip a server for 60 s. Probe results are fresh for
  60 s; `createParty` probes first when they are older.
- `createParty` tries at most four servers. Network failures, timeouts, HTTP
  5xx and non-protocol answers fall back. Client errors such as validation or
  `create_rate_limited` go back to the caller unchanged. A `server_full` or
  `code_exhausted` 503 marks that server `Full` for 60 s and tries the next one.
- `/healthz` may carry the optional `load` object. A server with a ratio at or
  above 0.75 shows as `Full`: still reachable, and `createParty` skips it until
  every other server failed. `PoolServer.loadRatio` gives the share for a UI.
- The list lives in the `ServerListStore` the app supplies. The module stores
  nothing itself.
- `startAutoRefresh()` is optional and off by default; nothing polls until you
  call it.

## Capacity and reserve

The hub can reserve room for joins. `max_parties` and the optional
`max_connections` set a soft and a hard limit (see
[../docs/PROTOCOL.md §4a](../docs/PROTOCOL.md)).

- The pool reads the additive `load` field of `/healthz`. A server whose ratio
  is at or above `PoolOptions.softRatio` (0.75, the server default) is
  `ServerStatus.Full`. It is still reachable and still counts as the best
  server, but `createParty` puts it last and uses it only when every other
  server failed.
- A `503 server_full` or `503 code_exhausted` answer from create marks that
  server `Full` for 60 s (`PoolOptions.fullForMs`) and tries the next server.
  Other 5xx answers still mark a server down. No other client error changes.
- `PoolServer.loadRatio` is the last reported share, or null. The app shows it
  as a percentage.
- Joins are untouched: a join always uses the address from the invite.

## Encrypted chat

The client can send end-to-end encrypted chat, the extension in
[../docs/PROTOCOL.md §13](../docs/PROTOCOL.md). The hub relays opaque
ciphertext: it checks the encoding and the size, sends the frame to the party
and stores nothing.

How the key travels:

- The device that creates a party makes a 32-byte room key with `SecureRandom`
  and keeps it in the `KeyStore` the app supplies.
- The key goes only in the invite link fragment, `#k=<base64url>`. Browsers do
  not send a fragment, so the key never reaches the server.
- A joining device reads the key from the link, stores it under the same server
  and party code, and the new `PartySession` picks it up. `setKey` reads the
  messages that arrived without a key.
- The device never puts a key or a nonce in a REST URL, a socket URL, a header or
  a log line. `RoomKey.toString()` names the key and prints no bytes.

What the server can and cannot see:

- It sees member names, who is present, message timing and size, and the
  playback and queue state.
- It never sees a key or a message text. It checks the base64url and the size of
  each frame, so `chat_invalid`, `chat_empty` and `chat_too_long` reach the
  sender only.

Limits:

- No forward secrecy: the room key stays the same for the life of the room.
- A kicked member keeps the old key unless a new room is made with a new key.
- The server can drop or replay a frame. A client drops a nonce it already saw
  in the session (`NonceGuard`, newest 1000 nonces).
- Bidirectional override characters (U+202A to U+202E and U+2066 to U+2069) are
  removed from chat text before it is stored for display.

```kotlin
// Create: a key is made and stored for you.
val session = (pool.createParty("Alice") as PoolCreateResult.Created).session
val link = session.inviteLink()!!            // listenhub://join?code=…&server=…#k=…

// Join: the app stored the key from the link first.
val join = session.join(address, code, "Bob")

session.roomKeyState.collect { state -> /* NoKey or HasKey */ }
session.chatMode.collect { mode -> /* Encrypted or Plain */ }
when (val result = session.sendChat("hello")) {
    ChatResult.Sent -> Unit
    ChatResult.ChatNeedsKey -> askForTheInviteLink()
    ChatResult.EncryptionUnavailable -> warnAboutTheServer()
    else -> Unit
}
```

`ChatCipher` uses AES-256-GCM with a fresh 12-byte nonce and the associated data
`"lh1|" + partyCode + "|" + memberId`, so a ciphertext cannot move to another
party or another sender. `Base64Url` is a small strict codec: no padding, only
`A-Z a-z 0-9 - _`, canonical lengths and zero trailing bits. The module does not
use `java.util.Base64`, because the app supports API 24.

[../docs/e2ee-test-vector.json](../docs/e2ee-test-vector.json) is one fixed
answer for the whole scheme. The Kotlin test and the Node test both reproduce
it, so the two implementations stay pinned together.

## Background behavior

Android freezes a background app. It may stop the app's timers, suspend its
threads and drop its sockets without a close frame. A socket can therefore look
open while the hub no longer answers. Long idle also makes cached probe results
untrue.

On return to the foreground the client now:

- `PartySession.onForeground()` cancels a pending reconnect backoff and retries
  the rejoin at once. When the state is `Connected`, it sends one verification
  ping and waits 3 s for the pong. Without a pong it closes the socket and
  rejoins at once with the stored token. Single calls while a retry or a check
  runs do nothing. A rejoin refused as `party not found` or `bad token` after
  the app was away gives the reason `Party ended while you were away`.
- `ServerPool.onForeground()` clears the cache and probes again when the last
  results are older than 30 s. A server in its first probe or its wake-up retry
  shows `Checking` ("Waking up…"), and `Down` only after the retry also fails.
  Results older than `FRESH_FOR_MS` (60 s) carry the `stale` flag.
- `PartySession.onNetworkChanged()` does the same as `onForeground()`; the app
  calls it from its network callback.

The 20 s OkHttp ping interval stays as it is. The verification ping is one extra
text frame, not a new transport setting.

This library does not keep a background app alive. A real app needs a foreground
service, for example its playback service, to stay connected while the app is in
the background.

## Tests

The protocol source of truth is [../docs/PROTOCOL.md](../docs/PROTOCOL.md); the
scenarios are in [../docs/protocol-vectors](../docs/protocol-vectors).

## Run the tests

```sh
cd android
./gradlew :hubclient:test
```

The tests `IntegrationTest` and `PoolIntegrationTest` are tagged `integration`.
They start `../dist/adapters/node/server.js` when that file exists and skip with
a clear message when it does not. Build the hub once with
`npm ci && npm run build` in the repository root to run them.

The vector test reads `../docs/protocol-vectors`, so it expects the repository
layout and the `android` directory as the working directory. The Gradle test
task sets that directory itself.

The toolchain is JDK 17. Gradle downloads its own distribution through the
wrapper on the first run.

## Android test app

`:app` is a small Android app that exercises the whole library: the server pool
with fallback, create and join, members, chat, a fake player that follows the
drift advice, and a live latency badge. It is a test harness, not a product.

```sh
cd android
ANDROID_HOME=/path/to/sdk ./gradlew :app:testDebugUnitTest :app:assembleDebug
```

The debug APK is `android/app/build/outputs/apk/debug/app-debug.apk`. The
workflow `android-app.yml` uploads it as the artifact `listen-hub-test-apk` and
replaces the asset in the `android-test-latest` pre-release on a push to `main`.
The screens, the install steps, the three ways to test and the manual checklist
are in [app/README.md](app/README.md).

`:app` needs the Android SDK with platform 37.2. The library module does not.
