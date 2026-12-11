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
| `JAM_CREATE_RATE_PER_MINUTE` | `2` | new parties per client IP per minute, `0` disables |
| `JAM_RATE_LIMIT_MAX_ENTRIES` | `10000` | IPs tracked by the creation limit |
| `JAM_REQUEST_MAX_BYTES` | `16384` | REST body limit |
| `JAM_WEBSOCKET_MAX_BYTES` | `16384` | incoming WebSocket message limit |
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
| `JAM_CHAT_MAX_LENGTH` | `300` | longest chat message, in Unicode code points |
| `JAM_CHAT_RATE_COUNT` | `5` | chat messages one member may send per window |
| `JAM_CHAT_RATE_WINDOW_MS` | `10000` | length of the chat rate window |

Example:

```sh
PORT=9000 JAM_ALLOWED_ORIGINS=https://app.example.org JAM_CHAT_MAX_LENGTH=500 npm start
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
