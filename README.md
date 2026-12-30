# listen-hub

A relay server for temporary rooms. Each room carries chat and shared playback
state. Nothing is stored.

Status: engine, Node adapter and a protocol test runner. Early development.

## Layout

- `src/engine` — room logic as pure code, with no platform APIs
- `src/adapters/node` — Node HTTP and WebSocket server for self-hosting
- `src/adapters/cloudflare` — Cloudflare Workers adapter on Durable Objects
- `src/adapters/shared` — settings and route parsing used by both adapters
- `docs/PROTOCOL.md` — room protocol
- `docs/protocol-vectors` — protocol scenarios and their expected frames
- `test` — unit tests and the vector runner

## Self-hosting

The Node adapter runs the hub with `npm start`. It needs Node.js 18 or newer.
See [src/adapters/node/README.md](src/adapters/node/README.md) for the run
steps, the environment-variable table, proxy notes and a Termux note.

The Cloudflare Workers adapter runs the same engine in Durable Objects and can
be deployed from Git in the dashboard. See
[src/adapters/cloudflare/README.md](src/adapters/cloudflare/README.md).

```sh
npm ci
npm run build
npm start
```

## Capacity and reserve

A hub can keep spare room for joins. `max_parties` and the optional
`max_connections` have a soft and a hard share: a create is refused with
`server_full` at the soft share, and a join only at the hard share. With a
limit set, `/healthz` also reports the current load. See
[docs/PROTOCOL.md](docs/PROTOCOL.md) section 4a and the settings table for the
exact rules. The Android client shows a full server and creates on another one.

## Encrypted chat

The hub can relay end-to-end encrypted chat. A client sends `enc`, a 12-byte
nonce and opaque ciphertext; the hub checks the encoding and the size and sends
the frame to the room. It never holds a key and never sees plaintext, and it
stores neither. The frame, the validation order and the client guidance are in
[docs/PROTOCOL.md](docs/PROTOCOL.md) section 13. Key sharing for members who
join with only the room code is described in
[docs/KEY_SHARING.md](docs/KEY_SHARING.md). Replies, edits and deletes use a
plaintext message envelope inside the same encryption, described in
[docs/MESSAGE_ENVELOPE.md](docs/MESSAGE_ENVELOPE.md).

## Server registry

A signed list of hubs that an app can fetch and add to its server list. The
format, the rules and the client verification are in
[docs/REGISTRY.md](docs/REGISTRY.md). How to add a server, and how the maintainer
signs the list, is in [registry/README.md](registry/README.md).

Want to donate a server? [docs/DONATE_A_SERVER.md](docs/DONATE_A_SERVER.md) is a
phone-first guide: what a server does, how to run one, and how to submit it.

## Deploy kit

A ready-to-deploy container image, a compose file with automatic HTTPS, and an
installer for a fresh Ubuntu or Debian server, with updates, rollback and a
self-test. Start at [deploy/README.md](deploy/README.md).

## Live check

`scripts/live-check.mjs` checks a running hub end to end: health, party
creation, both WebSockets, chat, a play control, an empty chat, leave, and a
ping. It needs Node.js 22 or newer and nothing else: no install step, no
dependencies. Works the same against the Node adapter and a Cloudflare Worker.

From Termux:

```sh
node scripts/live-check.mjs https://YOUR-HUB-ADDRESS
```

Expected output for a hub that works:

```
PASS health: GET /healthz returned ok, serverMs 1234 then 3235 after 2 s
PASS create: party ABC123 created for member A
PASS connect A: welcome received, features ["chat"]
PASS join B: both sockets received a members frame with 2 members
PASS chat: both members received the chat frame with the right sender and text
PASS play: B received state with isPlaying true, seq 1
PASS empty chat: B got error chat_empty ("Message is empty.") and A got no chat
PASS latency: ping/pong round trip 2 ms
PASS leave A: B received a members frame with 1 member
PASS leave B: the party no longer accepts the old member token (401)
PASS live check: the hub is working
```

The code, the clock values and the round-trip time change from run to run. The
script asks `/healthz` twice, 2 seconds apart, and prints both `serverMs`
values. If they are equal, it prints a `WARN` line but keeps going. Each wait
gives up after 10 seconds, and the first failure exits with code 1. Tokens are
never printed. A hub can print one `NOTE` line after the leave step, because a party
that lost its last member is kept for `empty_party_ttl_ms` (120 s by default)
and a new join can still succeed in that time.

The ping/pong runs just before the leave step, because leaving detaches the
leaver's own socket.

## Android client

[android/](android/) holds a Kotlin/JVM client library for the protocol. It has
no Android imports, so it can later be copied into an Android app.

[android/app](android/app/) is a small Android test app that exercises the
library: server pool with fallback, create and join, members, chat, a fake
player that follows the drift advice, and a latency badge. See
[android/app/README.md](android/app/README.md) for the screens, the install
steps and a manual test checklist. A debug APK is published as the
pre-release `android-test-latest`.

## Development

```sh
npm install
npm test
npm run typecheck
npm run build
```
