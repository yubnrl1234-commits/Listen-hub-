# Listen-together relay protocol

Status: extracted from the reference server as found in `backend/`. It describes
what that code does, not what it should do.

## 1. Overview and compatibility strings

The server relays a temporary room ("party") to up to a configured number of
devices. A room carries a member list, a playback state and a shared queue. All
state is in process memory; nothing is written to disk. Clients speak JSON over
HTTPS and WebSocket.

Wire strings that must be kept byte-for-byte for compatibility are listed here
once; the rest of this document refers to them generically.

| Kind | Literal |
|---|---|
| WebSocket subprotocol name | `bitchord.v1` |
| WebSocket token carrier prefix | `bitchord.token.` |
| Deep-link scheme, web invite | `bitchord://party/<code>?server=<origin>` |
| Android intent URI, web invite | `intent://party/<code>?server=<origin>#Intent;scheme=bitchord;end` |
| Service name in `GET /` | `bitchord-listen-together` |
| Setting: max devices | `JAM_MAX_MEMBERS` |
| Setting: state heartbeat | `JAM_STATE_HEARTBEAT_MS` |
| Setting: play lead | `JAM_PLAY_LEAD_MS` |
| Setting: disconnect grace | `JAM_DISCONNECT_GRACE_MS` |
| Setting: empty-party TTL | `JAM_EMPTY_PARTY_TTL_MS` |
| Setting: maximum party age | `JAM_PARTY_MAX_AGE_MS` |
| Setting: per-member control rate | `JAM_CONTROL_RATE_PER_SECOND` |
| Setting: per-member frame rate | `JAM_FRAME_RATE_PER_SECOND` |
| Setting: upcoming cap | `JAM_MAX_UPCOMING_QUEUE` |
| Setting: hard queue length | `JAM_MAX_QUEUE_LENGTH` |
| Setting: max parties | `JAM_MAX_PARTIES` |
| Setting: per-IP creation limit | `JAM_CREATE_RATE_PER_MINUTE` |
| Setting: rate-limit table cap | `JAM_RATE_LIMIT_MAX_ENTRIES` |
| Setting: REST body limit | `JAM_REQUEST_MAX_BYTES` |
| Setting: frame size limit | `JAM_WEBSOCKET_MAX_BYTES` |
| Setting: socket idle timeout | `JAM_CONNECTION_IDLE_MS` |
| Setting: origin allowlist | `JAM_ALLOWED_ORIGINS` |
| Setting: trust proxy | `JAM_TRUST_PROXY` |
| Setting: public origin | `JAM_PUBLIC_ORIGIN` |
| Setting: listen port | `PORT` |
| Setting: presence interval | `JAM_PRESENCE_INTERVAL_SEC` |
| Setting: presence grace | `JAM_PRESENCE_GRACE_SEC` |
| Setting: presence entries | `JAM_PRESENCE_MAX_ENTRIES` |
| Setting: presence pings | `JAM_PRESENCE_PINGS_PER_MINUTE` |
| Setting: presence limit IPs | `JAM_PRESENCE_RATE_LIMIT_MAX_IPS` |

## 2. Concepts

- **party** — one room, identified by a 6-character code. Holds members,
  playback state and queue. Lives in one process only.
- **member** — one device in a party. Has `memberId` (16 hex chars), `userId`,
  `deviceId`, `displayName`, `avatarUrl`, a secret `token`, `isHost`,
  `connected`, `joinedAtMs`, `lastSeenMs`.
- **host** — the member with `isHost: true`. Exactly one, except for a moment
  during removal. The first member to join is the host.
- **token** — 48 hex chars, issued once per membership, not rotated on rejoin.
  Required on every REST call and on the socket handshake. Not in URLs.
- **seq** — `playback.seq`, incremented by every playback mutation (play, pause,
  seek, setTrack, next, previous). Queue operations do not bump it.
- **queueSeq** — `playback.queueSeq`, incremented by every queue mutation
  (setQueue, queueAdd, queueRemove, queueClear, a move that actually moves).
- **anchorMs** — server time at which `positionMs` was true. Play and seek
  while playing set it `play_lead` ms in the future.
- **server clock** — milliseconds since process start, added to the wall clock
  read once at startup. It never steps backwards, so an NTP correction on the
  host cannot rewrite an anchor.

## 3. Configuration

No setting is validated beyond parsing: a malformed integer falls back to the
default, a negative or zero value is accepted. Values are read once at startup.

| Setting | Default | Range / interaction | Meaning |
|---|---|---|---|
| max_devices | 5 | used as `2..10`; outside falls back to 5 per party | devices per party when the request names none |
| state_heartbeat_ms | 5000 | `< 1000` is raised to 1000 | interval of the unsolicited `state` resend, process-wide |
| play_lead_ms | 350 | any integer | how far ahead a resume/seek is anchored |
| disconnect_grace_ms | 45000 | any integer | a closed socket keeps its membership this long |
| empty_party_ttl_ms | 120000 | any integer | a party with no connected member is dropped after this |
| party_max_age_ms | 43200000 (12 h) | any integer | hard cap on a party's life, connected or not |
| control_rate_per_second | 25 | `<= 0` rejects every control | per-member control budget, refill per second |
| frame_rate_per_second | 30 | `<= 0` rejects every frame | per-member frame budget, refill per second |
| max_upcoming | 25 | any integer | songs waiting after the current one |
| max_queue_length | 1 + max_upcoming | any integer | hard cap applied by `setQueue` only |
| max_parties | 50 | `<= 0` means unlimited | service-wide party count |
| max_connections | 0 | `0..1000000`; `0` means unlimited; extension setting | service-wide member records |
| soft_ratio | 0.75 | `0.5..1.0`; extension setting | share of a limit at which a create is refused |
| hard_ratio | 0.9 | `soft_ratio..1.0`; extension setting | share of `max_connections` at which a join is refused |
| create_rate_per_minute | 2 | `<= 0` disables the limit | new parties per client IP per minute |
| rate_limit_max_entries | 10000 | any integer | IPs tracked before new creations are refused |
| request_max_bytes | 16384 | any integer | REST body limit |
| websocket_max_bytes | 16384 | any integer | incoming message limit |
| ws_max_buffered_bytes | 524288 | `65536..16777216`; Node adapter only, `WS_MAX_BUFFERED_BYTES` | send buffer cap per connection; `chat` frames over it are dropped, any frame over four times it closes with `1013` `slow consumer` |
| connection_idle_ms | 900000 (15 min) | any integer | socket read deadline, reset by every frame |
| allowed_origins | none | comma-separated, exact match, no wildcard | browser `Origin` allowlist |
| trust_proxy | false | boolean | read the nearest `X-Forwarded-For` hop for per-IP limits |
| public_origin | none | must parse as a bare `http(s)` origin | origin written into invite deep links |
| port | 8000 | any integer | listen port |
| presence_* | see compatibility table | — | out of scope: open-app counter |
| chat_enabled | true | boolean; extension setting | room chat on or off (§12) |
| chat_e2ee_enabled | true | boolean; extension setting | encrypted chat relay on or off (§13) |
| chat_plaintext_allowed | true | boolean; extension setting | when false a plaintext `chat` frame gets `chat_plaintext_refused` |
| chat_e2ee_max_bytes | 1280 | `64..16384`; extension setting | largest accepted decoded ciphertext, in bytes |
| chat_max_length | 300 | `1..2000`; extension setting | longest chat message, in Unicode code points |
| chat_rate_count | 5 | `1..100`; extension setting | chat messages one member may send per window |
| chat_rate_window_ms | 7000 | `1000..600000`; extension setting | length of the sliding chat window |

## 4. REST

All bodies are JSON, camelCase. `Authorization: Bearer <token>` where marked.
A body larger than `request_max_bytes` returns `413 request_too_large`. Broken
JSON, an empty body or a second JSON value returns `422 invalid_json`. Error
bodies are always `{"error": <code>, "message": <text>}`.

| Method and path | Auth | Request | Success |
|---|---|---|---|
| `GET /` | none | — | `200` `{"service": <literal>, "members": <int>, "parties": <int>, "serverMs": <int>}`. Other paths are `404`. |
| `GET /healthz` | none | — | `200` `{"ok": true, "serverMs": <int>}`; with a capacity limit it also has `load` (§4a) |
| `GET /api/time` | none | — | `200` `{"serverMs": <int>}` |
| `POST /api/parties` | none | identity body | `201` `{"code", "token", "you": member, "party": snapshot}` |
| `POST /api/parties/{code}/join` | optional bearer | identity body | `200` same shape as create |
| `GET /api/parties/{code}/preview` | none | — | `200` `{"code", "hostName", "memberCount", "maxMembers", "isFull", "members": [{"displayName", "avatarUrl", "isHost"}]}` |
| `GET /api/parties/{code}` | bearer | — | `200` party snapshot |
| `POST /api/parties/{code}/leave` | bearer | — | `200` `{"ok": true}` |
| `GET /invite/{code}` | none | — | `200` HTML; `400` bad code; `404` unknown |
| `POST /api/presence`, `GET /api/stats/live`, `GET /api/stats/live/badge.svg` | none | — | out of scope for this protocol |

**Identity body** (`create` and `join`):

| Field | Type | Required | Validation |
|---|---|---|---|
| `userId` | string | yes | trimmed; 1..128 chars |
| `deviceId` | string | yes | trimmed; 1..128 chars; identifies one membership in one party |
| `displayName` | string | yes | trimmed; 1..80 chars |
| `avatarUrl` | string | no | trimmed; empty becomes absent; max 1000; must start `http://` or `https://` |
| `maxMembers` | int | no | `2..10`, else `422 validation_error`. Create only; ignored on join |
| `autoplayEnabled` | bool | no | applied after creation on create only |

Validation messages are plain text, in the order of the checks: `userId must be
between 1 and 128 characters`, `deviceId must be between 1 and 128 characters`,
`displayName must be between 1 and 80 characters`, `avatarUrl must not exceed
1000 characters`, `avatarUrl must be an http(s) URL`, `maxMembers must be
between 2 and 10`.

`{code}` is normalised before lookup (§9). A code of the wrong length, or one
with characters outside the alphabet, simply misses and returns `404`.

| Error code | HTTP | When |
|---|---|---|
| `validation_error` | 422 | identity body fails a check |
| `invalid_json` | 422 | malformed or multiple JSON values |
| `request_too_large` | 413 | body over the limit |
| `create_rate_limited` | 429 | per-IP creation limit; message names two per minute regardless of the setting |
| `server_full` | 503 | a capacity limit is reached: a create at `soft_ratio`, a join at `hard_ratio` (§4a) |
| `code_exhausted` | 503 | 12 code draws all collided |
| `no_such_party` | 404 | unknown code |
| `party_full` | 409 | join with `max_devices` members already present |
| `rejoin_denied` | 401 | `deviceId` already present with a wrong or missing token |
| `bad_token` | 401 | bearer token matches no member of that party |
| `unauthorized` | 401 | no bearer token where one is required |
| `server_error` | 500 | join failed after creation |

CORS: an allowed `Origin` gets `Access-Control-Allow-Origin` and methods
`GET, POST, OPTIONS`. `OPTIONS` from an unlisted origin is `403`; from a listed
origin `204`.

### 4a. Extension: capacity limits

This repository adds three settings to the reference table. They apply only
when a limit is set, that is when `max_parties > 0` or `max_connections > 0`.
With both limits at `0` the server behaves exactly as before.

A connection is one member record, whether its socket is open or inside
`disconnect_grace_ms`.

- `POST /api/parties` answers `503 server_full` once the party count reaches
  `soft_ratio * max_parties`, or the connection count reaches
  `soft_ratio * max_connections`. The error body and status are unchanged.
- `POST /api/parties/{code}/join` answers `503 server_full` only once the
  connection count reaches `hard_ratio * max_connections`. This includes a
  rejoin with a valid token, so the hard limit also stops rejoins. Between the
  soft and the hard limit creates stop but joins and rejoins still succeed.
- `GET /healthz` keeps its old body without a limit. With a limit it adds one
  field:

  ```json
  {"load": {"rooms": 1, "connections": 12, "maxRooms": 20, "maxConnections": 100, "ratio": 0.12}}
  ```

  `ratio` is the larger of `rooms / maxRooms` and
  `connections / maxConnections`; a dimension with no limit is left out of the
  comparison. The field is additive, so a client that ignores it still works.

A client may use `ratio` to pick a server for a new room. A server at or above
the soft ratio is still reachable, and a join to it is still allowed.

The Node adapter reports `load`. The Cloudflare adapter does not: each party
lives in its own Durable Object and the per-object counts are not service-wide,
so its `/healthz` body stays `{"ok": true, "serverMs": <int>}`. Its
`JAM_MAX_CONNECTIONS`, `JAM_SOFT_RATIO` and `JAM_HARD_RATIO` settings are read
per object and are not a global cap.

## 5. WebSocket

- URL: `GET /ws/parties/{code}` with a WebSocket upgrade.
- Token delivery: `Authorization: Bearer <token>` (native clients), or the
  token carrier subprotocol `<prefix><token>` offered together with the
  subprotocol name (browsers, which cannot set headers). The server answers with
  the subprotocol name alone and never echoes the token. If the client offers
  only the token carrier, the upgrade succeeds but the server selects no
  subprotocol.
- Rejections happen before the upgrade, as plain text with no JSON body:
  missing token `401`, unknown party `404`, bad token `401`.
- Origin policy: no `Origin` header is accepted (native). A browser must send an
  exact allowlisted origin, otherwise the upgrade is refused `403`.
- Limits: incoming messages are capped at `websocket_max_bytes`; a larger one
  makes the library close the connection. A `report` frame is accepted and only
  logged; a frame with no `type`, or an unknown `type`, is ignored silently and
  costs no budget.
- Idle timeout: the read deadline is `connection_idle_ms` and is pushed forward
  after every frame. No message for that long closes the socket.
- One socket per member: a second socket for the same member closes the previous
  one.
- Closing: the server does not send a close frame on party expiry, only on
  kick (after `bye`) and on a replaced socket. A client that stops reading is
  written to with a 5 s write deadline; a failed write is ignored.

## 6. Frames

Every frame is one JSON object with `type`. Fields marked `*` are always present
in server frames (a null value is present and null).

Member object: `memberId`, `userId`, `displayName`, `avatarUrl*`, `isHost`,
`connected`, `joinedAtMs`, `lastSeenMs`.

Track object: `videoId` (required, string, truncated to 128 chars), `title`,
`artist` (truncated to 300), `thumbnailUrl` (optional, truncated to 1000),
`durationMs` (optional, number, kept only when `> 0`), `fromAutoplay` (bool,
default false). A track without a non-empty `videoId` is dropped.

Playback object: `seq`, `track*`, `queueSeq`, `queueIndex`, `queueLength`,
`isPlaying`, `positionMs`, `anchorMs`, `effectivePositionMs`, `updatedBy*`,
`startedBy*`, `startedByName*`, `autoplayEnabled`, `updatedAtMs`.

Queue object: `seq`, `index`, `items`.

### Client to server

| Frame | Fields |
|---|---|
| `ping` | `clientMs` (any JSON value, echoed unchanged) |
| `sync` | — ; replies with `state` to the sender |
| `syncQueue` | — ; replies with `queue` to the sender |
| `report` | `positionMs` (number), `isPlaying` (bool) — logged only |
| `control` | `action` (string, required) plus the action's fields (§7) |
| `chat` | `text` (string), or `enc`, `nonce`, `ct` — extension only (§12, §13) |

### Server to client

| Frame | Fields |
|---|---|
| `welcome` | `type`, `you` (member), `party` (snapshot), `serverMs` |
| `state` | `type`, `playback`, `serverMs` |
| `queue` | `type`, `queue`, `serverMs` |
| `members` | `type`, `members` (array, joined order), `maxMembers`, `hostOnlyControl`, `serverMs` |
| `pong` | `type`, `clientMs` (echoed as received), `serverMs` |
| `error` | `type`, `error`, `message` — sender only |
| `bye` | `type`, `reason` (`left` or `kicked`), `message` (kick only) |
| `activity` | `type`, `action`, `by` (display name), `detail`, `atMs` |
| `chat` | `type`, `memberId`, `displayName`, `text`, `atMs` — or `enc`, `nonce`, `ct` instead of `text` (§12, §13) |

Party snapshot: `code`, `createdAtMs`, `maxMembers`, `hostOnlyControl`,
`members` (joined order), `playback`, `queue`, `serverMs`.

## 7. Control dispatch

On receipt the server charges the frame budget, stamps `lastSeenMs`, then:

1. If `action` is one of the twelve playback/queue actions and the party has
   `hostOnlyControl` on and the sender is not the host: `error host_only`,
   "Only the host can control the music in this party."
2. Otherwise runs the action. On failure only the sender gets `error`.
3. On success it touches the party and broadcasts, in this exact order, to every
   connected member including the sender:
   - `queue` — only if `queueSeq` changed;
   - `state` — always;
   - `members` — only for `kick`, `setMaxMembers`, `setHostOnlyControl`;
   - `activity` — always.

`ControlActions` (restricted by host-only mode): `play`, `pause`, `seek`,
`setTrack`, `setQueue`, `queueAdd`, `queueRemove`, `queueClear`, `queueMove`,
`next`, `previous`, `setAutoplay`. `kick`, `setMaxMembers` and
`setHostOnlyControl` are host-only unconditionally.

| Action | Preconditions and state change | Errors |
|---|---|---|
| `play` | `positionMs` optional. Position = given, else `PositionAt(now)`; clamped `>= 0`. `isPlaying = true`, `anchorMs = now + play_lead`, `seq+1`. | — |
| `pause` | `positionMs` optional, same position rule. `isPlaying = false`, `anchorMs = now`, `seq+1`. | — |
| `seek` | `positionMs` required and numeric. Position clamped `>= 0`. `anchorMs = now + (play_lead if playing else 0)`, `seq+1`. | `missing_position` |
| `setTrack` | `track` object with `videoId`. `positionMs` default 0 (clamped), `isPlaying` default true, `queueIndex` optional. Sets `track`, `isPlaying = isPlaying && track != null`, anchor as for seek, `startedBy`/`startedByName` = sender, `seq+1`. `queueIndex` is only used to locate the track; the queue is not changed. | `invalid_track` |
| `setQueue` | `queue` array; items without `videoId` dropped. `queueIndex` default `-1`. Replaces the queue (see §8), sets `queueIndex`, `queueSeq+1`, `seq` unchanged. | — |
| `queueAdd` | `track` (single) or `tracks` (array). `playNext` bool, default false. Adds after the current track, or at once when `playNext` and a current index exists. `queueSeq+1` unless the batch is entirely deduplicated. | `queue_full`, `no_tracks` |
| `queueRemove` | `videoId`, else `index` (converted to that item's `videoId`). Removes the first copy. `queueSeq+1`. | `missing_track`, `not_found` |
| `queueClear` | Drops everything after the current index, or the whole queue when there is no current index. `queueSeq+1`. | `no_upcoming` |
| `queueMove` | `fromIndex`, `toIndex` (both numbers). Optional `videoId` replaces `fromIndex`. Both indices must be in range and greater than `queueIndex`. A same-index move succeeds without a change. | `missing_indices`, `invalid_move` |
| `next` | Target = `queueIndex + 1`; must be in range. Sets that track at position 0, playing, `seq+1`. | `end_of_queue` |
| `previous` | Target = `queueIndex - 1`; must be in range. Same state change. | `start_of_queue` |
| `setMaxMembers` | Host only. `maxMembers` number in `2..10` and not below the current member count. Then `members` is broadcast. | `host_only`, `invalid_capacity`, `party_too_small` |
| `setAutoplay` | `enabled` bool. Stored on playback; a no-op if unchanged (no `seq` bump). Broadcast happens anyway. | `invalid_autoplay` |
| `setHostOnlyControl` | Host only. `enabled` bool. Stored on the party; a no-op if unchanged. Broadcast happens anyway. | `host_only`, `invalid_control_policy` |
| `kick` | Host only. `memberId` required, must not be the host. Removes the membership, promotes a survivor if the host left, sends `bye` with reason `kicked` to the target, closes the target socket, then broadcasts. | `host_only`, `invalid_member`, `not_found` |
| anything else | — | `unknown_action`, "Unknown control action '<action>'" |

Activity `detail` per action; any action without a case shows the raw action
name (`setHostOnlyControl` shows exactly that).

| Action | `detail` |
|---|---|
| `setTrack` | `Changed the song to "<title>"` (raw action when the title is empty) |
| `queueAdd` | `Added "<first title>" to the queue`, or `Added "<first title>" and N more to the queue`; raw action if the batch came as a single `track` or has no title |
| `setQueue` | `Replaced the queue with N tracks` (N counts the sent array) |
| `queueRemove` | `Removed a track from the queue` |
| `queueClear` | `Cleared upcoming tracks` |
| `queueMove` | `Reordered the upcoming queue` |
| `next` | `Skipped to the next song` |
| `previous` | `Went back to the previous song` |
| `play` | `Started playback` |
| `pause` | `Paused playback` |
| `seek` | `Changed the playback position` |
| `kick` | `Removed a listener from the party` |
| `setMaxMembers` | `Changed the party size` |
| `setAutoplay` | `Changed AutoPlay` |
| `setHostOnlyControl` | `setHostOnlyControl` |

## 8. Sync model

While playing: `position = positionMs + max(0, serverNow - anchorMs)`, capped at
`track.durationMs` when that is known and positive. While paused:
`position = positionMs`.

- `seq` orders playback state. A client must drop any `state` whose `seq` is not
  greater than the last one it applied. Broadcasts go to the sender too.
- `queueSeq` orders the queue. A `state` whose `queueSeq` differs from the
  client's queue copy means the client should send `syncQueue`.
- Play lead: `play`, and `seek`/`setTrack` while playing, anchor `play_lead`
  ahead, so `max(0, ...)` holds the playhead at `positionMs` until then.
- Heartbeat: one process-wide ticker sends `state` to every party with at least
  one connected socket, each `state_heartbeat_ms`, regardless of changes. The
  first beat after a connect can be sooner than the interval because the ticker
  is not per party. `effectivePositionMs` is computed a few ms after `serverMs`.
- Queue rules:
  - At most `max_upcoming` items after the current one. `queueAdd` refuses with
    `queue_full` when no slots are left, otherwise truncates to the slots left.
  - `setQueue`: when the sent `queueIndex` names the playing track, the queue is
    `history + current + next max_upcoming`; otherwise the queue starts at
    `queueIndex` and is cut at `max_queue_length`.
  - `queueIndex` resolution: the sent index wins when it names the playing
    track; otherwise the copy right after the current index, then the one
    before, then the nearest copy (behind costs twice as much as ahead).
  - History is kept, so one track can appear twice. `queueRemove` and
    `queueMove` act on the first copy by `videoId`, and `queueRemove` refuses the
    current item.
  - `queueAdd` with `fromAutoplay` drops a track already waiting after the
    current one and a repeat inside the batch. Hand-queued duplicates are kept.
    A batch that is entirely dropped still returns success (no queue frame, but
    `state` and `activity` go out).
- A late joiner gets `welcome` with the full snapshot (members, playback, queue)
  and then a `members` frame broadcast. It never receives history of chat-like
  events; `activity` is broadcast live only.

## 9. Lifecycle

- Codes: 6 characters from `0123456789ABCDEFGHJKMNPQRSTUVWXYZ` (no I, L, O),
  drawn with a cryptographic RNG, 12 attempts before `code_exhausted`.
- Normalisation: trim, upper-case, drop every non-letter and non-digit, map `I`
  and `L` to `1`, `O` to `0`. `abc-def` becomes `ABCDEF`; a lower-case or
  spaced code therefore joins the same party.
- First member is host. The host is privileged only when `hostOnlyControl` is
  on.
- Host promotion: on removal of the host, one remaining member is promoted — an
  arbitrary one, because the members are held in a hash map. The setting travels
  with the party, so the new host is not locked out.
- Disconnect grace: a socket closing marks the member `connected: false` at once
  and broadcasts `members`. The membership survives `disconnect_grace_ms`. The
  sweep runs inside the heartbeat pass and removes members whose
  `now - lastSeenMs > grace`, then broadcasts `members`.
- Rejoin: `join` with the same `deviceId` and the matching token returns the
  same member, keeps the token and the host flag, and updates name, avatar and
  userId. Without a matching token it is refused `rejoin_denied` and nothing
  changes. A membership that was left or kicked is gone, so the old token is
  invalid and rejoining creates a new member with a new token.
- Expiry sweep, each heartbeat pass: a party is dropped when no member has been
  connected for `empty_party_ttl_ms`, or when `now - createdAtMs > max_age`.
  Dropping closes every socket in it without a `bye`; later REST calls get `404`.
  Empty-since is the moment the last socket closed, and also the creation time.
- Kick: as `kick` in §7; the target may join again immediately.

## 10. Rate limiting

| Limit | Budget | Enforcement | Response |
|---|---|---|---|
| per-member frames | `frame_rate_per_second`, starts full, refills continuously, capped at the rate | every frame with a `type`, before dispatch | `error rate_limited`, "Too many messages at once."; frame dropped, socket kept |
| per-member controls | `control_rate_per_second`, same bucket | after the frame check, before dispatch | `error rate_limited`, "Too many controls at once."; control dropped |
| per-IP party creation | `create_rate_per_minute` per fixed one-minute window per IP | before reading the body | `429 create_rate_limited` |
| per-IP presence | separate limiter, out of scope | — | `429 rate_limited` |

Both member buckets are spent even by a rejected action (the frame is charged
first). The IP limiter is a fixed window starting at the first request from that
address, keeps at most `rate_limit_max_entries` addresses, and refuses a new
address while the table is full even if that address would be under its limit.
The client IP is the socket address unless `trust_proxy` is on, in which case
the nearest `X-Forwarded-For` hop is used, and only if it parses as an address.

## 11. Known quirks (reference behaviour)

Each item is how the reference server behaves. An implementer may copy or fix
it, but wire compatibility needs the frames to match.

1. Host promotion order is arbitrary (hash-map iteration), not "first joined".
2. `setHostOnlyControl` with the current value still broadcasts `state`,
   `members` and `activity`.
3. `setAutoplay` with the current value still broadcasts `state` and `activity`
   with a detail, although `seq` and `updatedAtMs` do not change.
4. A fully deduplicated `queueAdd` reports success and broadcasts the
   "Added ..." activity although the queue and `queueSeq` did not change.
5. `queueAdd` activity looks only at `tracks`; the single `track` form shows the
   raw action name as its detail.
6. `queueMove` with equal indices succeeds without touching the queue, and still
   broadcasts `state` and `activity`.
7. Kick broadcasts `members` twice: once for the control, once when the kicked
   socket's read loop ends and marks the member disconnected.
8. Leave (`POST .../leave`) sends `bye` only to the leaving member, broadcasts
   `members` to the others, and sends no `activity`.
9. A replaced socket makes the old socket's handler mark the member
   `connected: false` and broadcast `members`, even though the new socket is
   already attached.
10. `state` never carries the queue; `queueIndex` can be `-1` while a track is
    playing (setTrack with no matching queue entry).
11. `effectivePositionMs` and `serverMs` are read from the clock separately, so
    they can differ by a few ms.
12. `max_queue_length` applies only to `setQueue`; `queueAdd` is bounded by
    `max_upcoming`.
13. A disconnected member still counts for `party_full` and `party_too_small`
    until the grace sweep removes it.
14. Rejections before the upgrade are plain text (`missing token`, `no such
    party`, `bad token`), not JSON, and carry no error code.
15. `host_only` is a `403` in the party layer but reaches WebSocket clients as an
    `error` frame with no status. `party_full` is a REST error only.
16. WS `invalid_capacity` has two messages: missing field "Choose a party size
    between 2 and 10.", out of range "Party size must be between 2 and 10.".
17. `party_max_age_ms` is a hard 12 h default; expiry closes sockets with no
    `bye`, and is detected up to one heartbeat interval late.
18. The creation-limit message says "two parties per minute" whatever the
    setting is.
19. `state_heartbeat_ms` is clamped to at least 1000 ms; the ticker is
    process-wide, so parties join the beat at a shared phase.
20. A frame with no `type` or an unknown `type` is ignored without an error and
    without spending the frame budget.
21. `report` frames are validated only for logging; nothing is corrected.
22. `avatarUrl: null`, a blank string and an absent field are equivalent.
23. `GET /api/parties/{code}` accepts any member token of that party, not just
    the host's.
24. Presence endpoints ignore party state entirely and are separate from this
    protocol.

## 12. Extension: chat (implemented in listen-hub; absent from the reference server)

The reference server has no chat. This section is the exact behaviour of the
listen-hub engine, which is additive: every frame above is unchanged when the
setting `chat_enabled` is `false`, and the extension adds nothing to REST, to
snapshots or to the activity feed.

### Settings

| Setting | Default | Range | Meaning |
|---|---|---|---|
| `chat_enabled` | `true` | boolean | when `false` a `chat` frame is ignored like an unknown type: no error, no budget spent |
| `chat_max_length` | `300` | `1..2000` | longest accepted message, counted in Unicode code points |
| `chat_rate_count` | `5` | `1..100` | messages one member may send inside one window |
| `chat_rate_window_ms` | `7000` | `1000..600000` | length of the sliding window |

An invalid value is rejected at construction, like every other setting.

### Client frame

`{"type":"chat","text":"<string>"}`. The engine handles it in this order:

1. The sender must be a connected member of the party. A frame from a socket
   with no live membership is ignored.
2. The normal per-member frame budget applies (`frame_rate_per_second`, §10). A
   frame over the budget gets `error rate_limited`.
3. The text is trimmed, then every control character except newline (`\n`) is
   removed.
4. Empty after that is `error chat_empty`, "Message is empty."
5. Longer than `chat_max_length` code points is `error chat_too_long`, "Message
   is too long.". Truncating is not allowed.
6. The member's own limit: if `chat_rate_count` messages were already sent
   within the last `chat_rate_window_ms`, it is `error chat_rate_limited`, "Too
   many chat messages at once.". A rejected message never counts toward the
   limit.

Every rejection uses the existing `error` frame and goes to the sender only. The
socket stays open.

### Server frame

On success every connected member of the party, the sender included, receives:

```json
{"type":"chat","memberId":"<sender id>","displayName":"<sender's current display name>","text":"<cleaned text>","atMs":<server clock now>}
```

There is no sequence number, no party state change and no `activity` frame.

### Welcome frame

When `chat_enabled` is true the `welcome` frame gains one additive key,
`"features": ["chat"]`. When encrypted chat is on too, the array is
`["chat", "chat-e2ee"]`, in that order. When chat is false the frame is exactly
as in §6. Any future extension adds its own name to the array.

### Storage

Chat is never stored. There is no history, no backlog and no persistence: a late
joiner receives only messages sent after its socket connected, and party
snapshots never include chat text. The only chat data kept is the list of recent
send times per member, used for the rate limit, and that list is part of the
plain snapshot data.

### Client guidance

Show the chat user interface only when the `welcome` frame lists `"chat"` in
`features`. A server without the key does not support chat: it ignores `chat`
frames, so a client must not offer them there.

## 13. Extension: end-to-end encrypted chat (implemented in listen-hub; absent from the reference server)

The hub relays opaque ciphertext. It never holds a room key and never sees
plaintext. It checks the encoding and the size, then sends the frame to the
party once. Nothing is stored.

### Settings

| Setting | Default | Range | Meaning |
|---|---|---|---|
| `chat_e2ee_enabled` | `true` | boolean | when `false` an encrypted `chat` frame is ignored like an unknown type: no error, no budget spent |
| `chat_plaintext_allowed` | `true` | boolean | when `false` a plaintext `chat` frame gets `error chat_plaintext_refused`, to the sender only |
| `chat_e2ee_max_bytes` | `1280` | `64..16384` | largest accepted decoded ciphertext, tag included, in bytes |

An invalid value is rejected at construction, like every other setting. These
settings apply only when `chat_enabled` is true.

### Wire format

Client to server:

```json
{"type":"chat","enc":1,"nonce":"<base64url, no padding, exactly 12 bytes>","ct":"<base64url, no padding>"}
```

A `chat` frame with no `enc` field is the plaintext frame of §12. On success
every connected member of the party, the sender included, receives:

```json
{"type":"chat","memberId":"<sender id>","displayName":"<sender's current name>","enc":1,"nonce":"<same>","ct":"<same>","atMs":<server clock now>}
```

There is no `text` field, no sequence number, no party state change, no
`activity` frame and no storage. The nonce and ciphertext are never logged and
never appear in a snapshot or in REST responses.

### Validation order

1. The sender must be a connected member of the party. A frame from a socket
   with no live membership is ignored.
2. The normal per-member frame budget applies (§10).
3. `enc` must be the number `1`, and `nonce` and `ct` must be strings of
   base64url characters with no padding. `nonce` must decode to exactly 12
   bytes. Anything else is `error chat_invalid`.
4. A `ct` that decodes to fewer than 17 bytes is `error chat_empty`: a
   ciphertext of 16 bytes or less carries no message once the 16-byte tag is
   taken off.
5. A `ct` longer than `chat_e2ee_max_bytes` decoded bytes is `error
   chat_too_long`.
6. The per-member chat rate limit applies, with the same window and count as
   plaintext chat and one shared list of send times. Over the limit is `error
   chat_rate_limited`.

Every rejection uses the existing `error` frame, goes to the sender only and
leaves the socket open. A rejected message is never counted toward the rate
limit. `base64url` is decoded strictly: padding, characters outside
`A-Z a-z 0-9 - _`, a length that cannot be produced by base64 and a non-zero
trailing bit group are all rejected.

`chat-e2ee` is a feature name only: a client offers encrypted chat when the
`welcome` frame lists it, and `chat` when it lists `chat`.

### Client guidance (documentation only; the hub does not enforce it)

The room key is 32 random bytes made by the creator. It is never sent to the
server. It travels only in the invite link fragment as `#k=<base64url, no
padding>`, which browsers do not send. The cipher is AES-256-GCM with a fresh
random 12-byte nonce per message. The plaintext is the trimmed UTF-8 message.
The associated data is the UTF-8 string `"lh1|" + party code + "|" + sender
member id`. `ct` is the ciphertext followed by the 16-byte tag. A client must
drop a message whose nonce it has already seen in the session. Key sharing for
members who join with only the room code is described in
[docs/KEY_SHARING.md](KEY_SHARING.md); it needs `chat_e2ee_max_bytes` of at
least 256 on the server, and below that the client falls back to the invite
link. Replies, edits and deletes use a plaintext message envelope inside the
same encryption, described in [docs/MESSAGE_ENVELOPE.md](MESSAGE_ENVELOPE.md).

### What the server can still see

- member names and who is present;
- message timing and size;
- playback and queue state.

### Limits

- No forward secrecy: the room key stays the same for the room's life.
- A kicked member keeps the old key unless the room is re-keyed.
- The server can replay or drop messages.
