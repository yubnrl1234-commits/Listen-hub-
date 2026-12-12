# android

A pure Kotlin/JVM client library for the hub protocol. It has no Android
imports, so the code can later be copied into an Android app unchanged.

Status: under construction. Only the protocol models and the frame codec exist.

## Layout

```
android/
  settings.gradle.kts        Gradle settings, one module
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

## Tests

The protocol source of truth is [../docs/PROTOCOL.md](../docs/PROTOCOL.md); the
scenarios are in [../docs/protocol-vectors](../docs/protocol-vectors).

## Run the tests

```sh
cd android
./gradlew :hubclient:test
```

The test `IntegrationTest` is tagged `integration`. It starts
`../dist/adapters/node/server.js` when that file exists and skips with a clear
message when it does not. Build the hub once with `npm ci && npm run build` in
the repository root to run it.

The vector test reads `../docs/protocol-vectors`, so it expects the repository
layout and the `android` directory as the working directory. The Gradle test
task sets that directory itself.

The toolchain is JDK 17. Gradle downloads its own distribution through the
wrapper on the first run.
