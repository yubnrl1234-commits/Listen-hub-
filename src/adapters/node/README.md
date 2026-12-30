# Node adapter

A small Node.js server that exposes the room engine over HTTP and WebSocket, so
you can run the hub yourself. It holds no room logic: every request and frame
goes straight to the engine, and the adapter only moves bytes.

Requirements: Node.js 18 or newer.

## Run it

```sh
git clone https://github.com/yubnrl1234-commits/Listen-hub-.git
cd Listen-hub-
npm ci
npm run build
npm start
```

`npm start` reads the settings below and listens on `PORT`. A malformed value
prints the error and exits with code 1.

## Settings

The names and defaults come from the protocol settings table. The chat settings
are an extension of this repository and use the same `JAM_` prefix.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8788` | listen port |
| `HOST` | `0.0.0.0` | listen address |
| `TRUST_PROXY` | `off` | use the first `X-Forwarded-For` entry as the client IP for the per-IP creation limit |
| `JAM_MAX_MEMBERS` | `5` | devices per party when the request names none |
| `JAM_STATE_HEARTBEAT_MS` | `5000` | interval of the unsolicited `state` frame |
| `JAM_PLAY_LEAD_MS` | `350` | how far ahead a resume or seek is anchored |
| `JAM_DISCONNECT_GRACE_MS` | `45000` | how long a closed socket keeps its membership |
| `JAM_EMPTY_PARTY_TTL_MS` | `120000` | drop a party with no connected member after this |
| `JAM_PARTY_MAX_AGE_MS` | `43200000` | hard cap on a party's life |
| `JAM_CONTROL_RATE_PER_SECOND` | `25` | per-member control budget |
| `JAM_FRAME_RATE_PER_SECOND` | `30` | per-member frame budget |
| `JAM_MAX_UPCOMING_QUEUE` | `25` | songs waiting after the current one |
| `JAM_MAX_QUEUE_LENGTH` | `1 + max_upcoming` | hard queue cap for `setQueue` |
| `JAM_MAX_PARTIES` | `50` | service-wide party count, `0` is unlimited |
| `JAM_MAX_CONNECTIONS` | `0` | service-wide member records, `0` is unlimited |
| `JAM_SOFT_RATIO` | `0.75` | a create is refused at this share of a limit |
| `JAM_HARD_RATIO` | `0.9` | a join is refused at this share of `max_connections` |
| `JAM_CREATE_RATE_PER_MINUTE` | `2` | new parties per client IP per minute, `0` disables |
| `JAM_RATE_LIMIT_MAX_ENTRIES` | `10000` | IPs tracked by the creation limit |
| `JAM_REQUEST_MAX_BYTES` | `16384` | REST body limit |
| `JAM_WEBSOCKET_MAX_BYTES` | `16384` | incoming WebSocket message limit |
| `WS_MAX_BUFFERED_BYTES` | `524288` | per-connection send buffer cap, `65536..16777216` |
| `JAM_CONNECTION_IDLE_MS` | `900000` | socket idle timeout |
| `JAM_ALLOWED_ORIGINS` | none | comma-separated browser origins, exact match |
| `JAM_PUBLIC_ORIGIN` | none | origin written into invite links |
| `JAM_PRESENCE_INTERVAL_SEC` | `300` | presence settings, kept for parity and unused here |
| `JAM_PRESENCE_GRACE_SEC` | `90` | as above |
| `JAM_PRESENCE_MAX_ENTRIES` | `200000` | as above |
| `JAM_PRESENCE_PINGS_PER_MINUTE` | `20` | as above |
| `JAM_PRESENCE_RATE_LIMIT_MAX_IPS` | `100000` | as above |
| `JAM_TRUST_PROXY` | `off` | reference name for `TRUST_PROXY`; `TRUST_PROXY` wins |
| `JAM_CHAT_ENABLED` | `on` | room chat on or off |
| `JAM_CHAT_E2EE_ENABLED` | `on` | relay end-to-end encrypted chat frames |
| `JAM_CHAT_PLAINTEXT_ALLOWED` | `on` | allow the plaintext `chat` frame |
| `JAM_CHAT_E2EE_MAX_BYTES` | `1280` | largest decoded ciphertext, `64..16384` |
| `JAM_CHAT_MAX_LENGTH` | `300` | longest chat message, in Unicode code points |
| `JAM_CHAT_RATE_COUNT` | `5` | chat messages one member may send per window |
| `JAM_CHAT_RATE_WINDOW_MS` | `7000` | length of the chat rate window |

Example:

```sh
PORT=9000 JAM_ALLOWED_ORIGINS=https://app.example.org JAM_CHAT_MAX_LENGTH=500 npm start
```

## Slow readers

Each connection has a send buffer. The adapter reads `ws.bufferedAmount` before
every send. When a `chat` frame would go to a connection whose buffer is
already over `WS_MAX_BUFFERED_BYTES`, that frame is dropped for that connection
only. When any frame finds the buffer above four times the cap, the adapter
closes that connection with code `1013` and reason `slow consumer`. Effects for
other connections still run.

Every 60 s the process logs one summary line with counts only, no content, ids
or addresses:

```
request summary: requests=42 dropped_chat_frames=3 closed_slow_connections=1
```

## Encrypted chat

With `JAM_CHAT_E2EE_ENABLED=on` the hub also relays end-to-end encrypted chat.
The client sends an opaque nonce and ciphertext; the hub checks only the
encoding and the size, then sends the frame to the room. It never holds a key
and never sees plaintext. The exact frame and validation order are in
[docs/PROTOCOL.md](../../../docs/PROTOCOL.md) §13. With
`JAM_CHAT_PLAINTEXT_ALLOWED=off` the hub refuses plaintext chat, so a client must
encrypt everything.

## Capacity and reserve

Two optional limits keep spare capacity for joins. The limits apply only when
set; with `JAM_MAX_PARTIES=0` and `JAM_MAX_CONNECTIONS=0` nothing changes.

- `JAM_MAX_PARTIES` caps the party count. `JAM_MAX_CONNECTIONS` caps member
  records, measured across every party, whether or not a socket is open.
- A create is refused with the existing `503 server_full` once the party count
  reaches `JAM_SOFT_RATIO` of `max_parties`, or the connection count reaches
  `JAM_SOFT_RATIO` of `max_connections`. The default is 0.75.
- A join, and a rejoin with a token, is refused with `503 server_full` only once
  the connection count reaches `JAM_HARD_RATIO` of `max_connections`. The
  default is 0.9 and it must be at least `JAM_SOFT_RATIO`. Joins between the two
  ratios succeed, so a busy server still accepts its invitees.
- `/healthz` adds `load` when a limit is set: `rooms`, `connections`,
  `maxRooms`, `maxConnections` and `ratio`, the larger of the room and
  connection shares. Without a limit the body is unchanged.

A client can read `ratio` and create a new room on a server below its soft
ratio. The Android client does this: it shows a `Full` server and uses it only
when every other server failed.

```sh
JAM_MAX_PARTIES=40 JAM_MAX_CONNECTIONS=400 JAM_SOFT_RATIO=0.7 JAM_HARD_RATIO=0.9 npm start
```

## Behind a reverse proxy or tunnel

Point the proxy at the port above. If you use a tunnel or a proxy that adds
`X-Forwarded-For`, set `TRUST_PROXY=on`. Then each client address, not the
proxy, is counted by the per-IP creation limit. Leave it off when the server is
directly reachable, because a client can then fake its own address.

## On Termux (Android)

```sh
pkg install nodejs git
git clone https://github.com/yubnrl1234-commits/Listen-hub-.git
cd Listen-hub-
npm ci
npm run build
npm start
```

Run `termux-wake-lock` first so Android keeps the process alive. To stop it, run
`termux-wake-unlock`.

## Security

The hub stores nothing: chat text is relayed and dropped, and audio never
touches the server. A room is protected only by its code and each member's
token. Anyone who knows the address and a valid room code can try to join, so
keep the address private if that matters to you.
