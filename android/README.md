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

The protocol source of truth is [../docs/PROTOCOL.md](../docs/PROTOCOL.md); the
scenarios are in [../docs/protocol-vectors](../docs/protocol-vectors).

## Run the tests

```sh
cd android
./gradlew :hubclient:test
```

The vector test reads `../docs/protocol-vectors`, so it expects the repository
layout and the `android` directory as the working directory. The Gradle test
task sets that directory itself.

The toolchain is JDK 17. Gradle downloads its own distribution through the
wrapper on the first run.
