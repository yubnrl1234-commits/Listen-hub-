# android test app

A small Android app that exercises the whole `hubclient` library. It is a test
harness, not a product: plain screens, no audio, no styling beyond Material 3.

What it covers: the server pool with fallback, create and join, members, chat,
a fake player that follows the drift advice, and a live latency badge.

## Build and install

```sh
cd android
ANDROID_HOME=/path/to/sdk ./gradlew :app:assembleDebug
```

The APK is `android/app/build/outputs/apk/debug/app-debug.apk`. It is signed
with the default debug key, which is enough to sideload it.

To install from the pre-release page:

1. Open the pre-release page tagged `android-test-latest` in the phone's
   browser.
2. Download `listen-hub-test.apk`.
3. Allow installs from the browser or the file manager when the phone asks.
4. Open the file and install it.

The workflow `android-app.yml` uploads the APK as the artifact
`listen-hub-test-apk` on every run (14 days), and replaces the asset in the
`android-test-latest` pre-release on a push to `main` and on a manual run.

## Screens

### Servers (start screen)

- A list of servers: label, address, a dot in the latency colour (gray for
  unknown or down, green under 100 ms, amber up to 250 ms, red above, purple for
  a full server), the latency in ms or the reason the server is down, the load
  percentage when the server reports it, and an enable switch.
- The best server is marked `best`.
- `Add server` opens a dialog with a label and an address. The address is
  checked with `ServerAddress`, so only `http://` and `https://` are accepted.
- `↑` and `↓` change the preference order. `⋯` removes a server.
- Pull down the list or press `Refresh` to probe the servers again. The pool
  also probes on start and when the network changes.
- When the list has an `http://` server, a line says: plain HTTP: use only on a
  trusted local network.
- Below the list: the display name (saved on the device, default `Tester`), an
  `Encrypted chat` switch (on by default) with a one-line warning when it is
  off, the `Create party on the best server` button, and a join section with a
  party code or invite link and an optional server address (default: the best
  server). After a create, the message says which server answered and which
  servers were tried first. After a join, the code, the server and the key come
  from the invite link when the text is a link.

### Party

- The top bar shows the party code, the server label, the connection state
  (`Connected`, `Connecting`, `Reconnecting n`, `Closed: reason`) and the latency
  badge.
- `Members`: names, the host marker, connected or offline, `(you)`. The host
  sees a `Kick` button on other members.
- `Chat`: shown only when the server lists the `chat` feature; otherwise the
  screen says so. Newest message is at the bottom and the list follows it. A
  locked row says `Can't read this message: no key` or `wrong key`. The server's
  chat error frames appear as a short snackbar. Bidirectional override characters
  are removed from the shown text.
- `Playback`: track id and title fields, `Play` and `Pause`, `Previous`, `Next`,
  `-10 s` and `+10 s`. The readout shows the server playhead, the fake player
  position, the drift in ms, the current advice, `clockSynced`, the clock offset
  and the round trip. The fake player moves with real time and applies the
  advice twice a second, so the drift shrinks while you watch. By default the
  advice is a seek after 2 readings over 1200 ms with a 6 second cooldown;
  nudging is off by default.
- `Log`: the last 100 events (activity frames, errors, bye).
- `Leave` leaves at once. The back button asks first.

The session lives in the party screen's ViewModel, so a rotation keeps it. The
app adds no foreground service. When the session closes, a banner names the
reason and offers a button back to the Servers screen.

## Capacity and reserve

The Servers screen shows a `Full` row in its own purple colour when a server
reports a load ratio at or above 0.75. The row also shows the ratio as a
percentage, for example `Full · 80%`. A full server is still reachable, but
`Create party` tries it only after every other server failed. A `server_full`
answer marks that server full for 60 s and the create falls back to the next
one. Joining always uses the address from the invite.

## Encrypted chat

- The start-party section has an `Encrypted chat` switch, on by default. With
  the switch off the party is created with plain chat and the screen says that
  the server operator can read every message. The switch never downgrades a
  party that already has a key.
- The Party screen shows a lock when the session holds the room key, and
  `Share invite` builds the canonical link with the key fragment. It also offers
  `Copy` and the Android share sheet, with the note: Anyone with this link can
  read the chat. The server cannot.
- A link such as `listenhub://join?code=ABC123&server=…&… #k=…` opens the app
  through the `listenhub` intent filter and fills the Join field. The Join form
  reads the code, the server and the key from it.
- If the server lists `chat-e2ee` and this device has no key, the Chat tab shows
  a banner with `Paste the invite link or key` and an `Add key` button. Messages
  that arrive before the key stay in memory and become readable after the key
  is added.
- Room keys live in the app's private preferences (`PrefsKeyStore`). A key is
  removed when the user leaves and when the party ends. Keys older than 24 hours
  are purged at start-up. `android:allowBackup` is false, so a key never leaves
  the device in a cloud backup.
- What the server can still see: member names, who is present, message timing
  and size, and the playback state. It never sees a key or a message text.
- Limits: no forward secrecy, and a kicked member keeps the old key unless a new
  room is made with a new key.

## Background behavior

When the app goes to the background, Android may freeze it, stop its timers and
drop its sockets without a close frame. The socket can look open while the hub
no longer answers, and the cached server results can be hours old.

What the app does on return:

- A `ProcessLifecycleOwner` observer runs on `ON_START`. It calls
  `pool.onForeground()` and, when a party session exists, `session.onForeground()`.
- `session.onForeground()` retries a pending reconnect at once, or sends one
  verification ping when the socket says it is connected. No pong within 3 s
  closes the socket and rejoins at once.
- `pool.onForeground()` probes again only when the last results are older than
  30 s. A probe in its first attempt or wake-up retry shows `checking…`, and the
  app marks results older than 60 s as stale.
- The network callback calls `session.onNetworkChanged()` and `pool.invalidate()`.
- The party screen shows the state with its reason and a `Reconnect now` button
  while the state is not `Connected`. The Log tab records the app background and
  foreground moments, socket closes, reconnect attempts, verification pings and
  `Party ended while you were away`.

This test app has no foreground service. A real app needs one, for example its
playback service, to stay connected while it is in the background.

## Three ways to test

1. **A hosted hub.** Add its `https://` address and join or create a party.
2. **A hub on the same network.** Run the hub on a computer or in Termux, find
   the phone's LAN address of that machine (for example `192.168.1.10`), and add
   `http://192.168.1.10:8000`. Debug builds allow plain HTTP. Both devices must
   be on the same network.
3. **A server you start yourself on the phone.** Run the hub in Termux on the
   phone and use `http://127.0.0.1:8000` in the app.

## Manual test checklist

- [ ] Create a party on phone A; the message names the server, and the fallback
      message appears when a server was skipped.
- [ ] Join that code on phone B; both members are listed, the host is marked.
- [ ] Send chat from A and from B; both see both messages.
- [ ] Play and pause from the host; the other phone follows.
- [ ] Seek on the host; the other phone's drift readout converges.
- [ ] Turn on airplane mode on B for 10 seconds; B shows `Reconnecting n` and
      then `Connected` again.
- [ ] Kill the best server and press Create again; the party is created on the
      next server and the message lists the failed one.
- [ ] Leave a party; the session ends and the Servers screen returns.

## Tests

```sh
cd android
./gradlew :app:testDebugUnitTest
```

The JVM tests use fakes for the pool and the session: state to UI mapping, chat
gating by feature, badge colour mapping, invite links, and the fake player
applying advice. There are no instrumented tests.

## Limits

- No audio. The player is a position counter.
- No history. Chat and the log live in memory and are lost on restart.
- Settings kept on the device: the server list and the display name only.
