# Protocol test vectors

One JSON file per scenario. Each describes a party server, a fake clock and an
ordered list of steps, so a second implementation can be driven and compared
frame by frame. The behaviour they describe is the reference server's, as
documented in [../PROTOCOL.md](../PROTOCOL.md).

## File format

```json
{
  "name": "short title",
  "description": "what the scenario proves",
  "config": { "settings overridden for this scenario": 0 },
  "clock": "fake, starts at 0 ms, advanced by steps",
  "steps": []
}
```

`config` uses the setting keys of the table in PROTOCOL.md §3 (for example
`state_heartbeat_ms`); unlisted settings keep their defaults. The clock starts at
0 ms and stands for the server clock. It drives `serverMs`, anchors, timestamps
and the background timers: the heartbeat ticker starts at 0, so the sweep and the
`state` resend happen on multiples of `state_heartbeat_ms`.

## Steps

| Step | Meaning |
|---|---|
| `{"do":"http","as":"A","method","path","headers","body","expect":{"status","body"}}` | one REST call as alias A |
| `{"do":"ws_connect","as":"A","party":"<code>"}` | open a socket; the member then receives `welcome` and one `members` frame, and already-connected members receive one `members` frame |
| `{"do":"ws_send","as":"A","frame":{...}}` | send one text frame |
| `{"do":"advance","ms":N}` | move the fake clock, firing any timer that falls due |
| `{"do":"expect_frames","to":"A","frames":[...]}` | the next frames on A's socket are exactly these, in this order |
| `{"do":"expect_no_frames","to":"A"}` | A's socket received nothing since the last expectation |
| `{"do":"ws_close","as":"A"}` | the client closes its socket |

Optional fields used by some scenarios:

- `ws_connect.token`: an explicit token or `""` for none. Default: the token of
  that alias.
- `ws_connect.protocols`: the offered subprotocols, in order. Used with
  `expect.subprotocol` (`null` when the server selects none).
- `ws_connect.expect.status`: `101` for an upgrade, `401` or `404` for a refused
  handshake. A refusal has no JSON body, only a plain-text status.
- `http.rawBody`: a string sent as the request body verbatim, in place of
  `body`. Used for malformed and doubled JSON.

`body` is sent as JSON. `headers` values may use the wildcards below.

## Matching

`expect.body` and each expected frame are **subset** matches: every key written
must exist with a matching value; keys not written are not checked. That keeps a
vector to the fields it is about. Arrays match in full, in order, so a member
list or queue is always written out completely. `expect_frames` compares the
whole list, so an extra frame that is not listed fails.

## Wildcard markers

Markers appear in expected values and in request fields.

| Marker | Matches or resolves to |
|---|---|
| `"<any>"` | any JSON value, including null |
| `"<string>"` | any string |
| `"<int>"` | any integer |
| `"<token>"` | a 48-character lower-case hex token |
| `"<code>"` | the 6-character party code issued by the create |
| `"<member-id>"` | a 16-character lower-case hex member id |
| `"<token:A>"` | the token issued to alias A |
| `"<member-id:A>"` | the member id issued to alias A |
| `"<absent>"` | the key must not be present in the object at all |

In a request field, `"<code>"`, `"<token:A>"` and `"<member-id:A>"` resolve to
the values the scenario has already learned. Every HTTP response is stored under
its alias, so `you.memberId` of alias A is `"<member-id:A>"`.

## Scenario list

| File | Covers |
|---|---|
| 01-create-and-join | create, join, preview, snapshot, auth |
| 02-join-full | `party_full`, rejoin at capacity |
| 03-rejoin-token | rejoin with, without and with a wrong token; leave drops the token |
| 04-socket-auth | socket 401/404, header and subprotocol token |
| 05-ping-pong | pong echo, `serverMs`, sync, syncQueue, ignored frames |
| 06-play-pause-seek | anchors, play lead, seq, validation |
| 07-set-track | setTrack defaults, `queueIndex` with an empty queue |
| 08-queue-add | broadcast order, details, `no_tracks` |
| 09-queue-full | upcoming cap, clamping, `queue_full` |
| 10-queue-remove-move | remove and move restrictions, clear |
| 11-next-previous | stepping and both ends |
| 12-host-only-control | restriction on, every action refused, idempotent set |
| 13-kick | bye, double members frame, errors |
| 14-set-max-members | host only, range checks, value equal to the member count |
| 15-autoplay | setAutoplay, autoplay de-duplication, manual duplicate |
| 16-rate-limit | frame and control budgets |
| 17-leave-and-promotion | leave, bye, host promotion |
| 18-disconnect-grace | connects flag, grace sweep |
| 19-empty-party-ttl | empty party dropped |
| 20-max-party-age | hard 12 h style expiry, socket closed |
| 21-state-heartbeat | resend cadence |
| 22-validation-errors | identity, JSON and token errors |
| 23-chat-basic | chat on, `features: ["chat"]`, one message to both members |
| 24-chat-validation | trim, control characters, `chat_empty`, `chat_too_long`, exact limit |
| 25-chat-rate-limit | burst, refusal, recovery after the window, refusals uncounted |
| 26-chat-disabled | welcome without `features`, `chat` frame ignored |
| 27-chat-late-joiner | no chat history for a member that joins later |
| 28-chat-disconnected-member | a member with no socket gets no chat and cannot send |
| 29-capacity-create-soft | a create refused at the soft limit, `load` in `/healthz` |
| 30-capacity-soft-to-hard | creates stop at the soft limit, joins and rejoins continue to the hard limit |
| 31-capacity-join-hard | a join and a token rejoin refused at the hard limit |
| 32-capacity-unset | both limits at 0 keeps the old create, join and health bodies |
| 29-chat-e2ee-basic | welcome lists `chat` and `chat-e2ee`, one encrypted frame relayed unchanged, nothing stored |
| 30-chat-e2ee-validation | bad base64url, padding, 11- and 13-byte nonces, `enc` type and value, `chat_empty`, `chat_too_long`, exact limit |
| 31-chat-e2ee-rate-limit | plaintext and encrypted messages share one window |
| 32-chat-plaintext-refused | `chat_plaintext_allowed` false: `chat_plaintext_refused`, encrypted still works |
| 33-chat-e2ee-disabled | `chat_e2ee_enabled` false: welcome lists only `chat`, encrypted frames ignored |

Room chat is an extension of the reference protocol, described in
[§12 of PROTOCOL.md](../PROTOCOL.md#12-extension-chat-implemented-in-listen-hub-absent-from-the-reference-server).
Room chat and encrypted chat are extensions, described in
[§12](../PROTOCOL.md#12-extension-chat-implemented-in-listen-hub-absent-from-the-reference-server)
and [§13](../PROTOCOL.md#13-extension-end-to-end-encrypted-chat-implemented-in-listen-hub-absent-from-the-reference-server)
of PROTOCOL.md. The vector runner starts every scenario with `chat_enabled` and
`chat_e2ee_enabled` false, so the existing scenarios keep the reference welcome
frame without `features`. A scenario that sets either key in its own `config`
overrides that default; scenarios 23 to 28 and 29 to 33 do so.

The encrypted chat scenarios use the numbers 29 to 33, the same numbers as the
capacity scenarios. The file names differ, and the runner reads every file, so
both sets run.

## Provenance

The reference Go suite was run unchanged on branch `Devlopment` and passes
(`go test ./...`). Every scenario above was checked against that code, and
against a live run of the reference server driven from a script for the flows
the Go tests do not cover: create/join/preview, join full, rejoin with and
without a token, socket rejections with header and subprotocol tokens,
ping/pong, play/pause/seek, setTrack, queue add/remove/move/clear, next and
previous at both ends, host-only control, kick, setMaxMembers, setAutoplay and
autoplay de-duplication, frame and control rate limits, leave with host
promotion, disconnect grace, empty-party TTL, maximum party age, heartbeat
cadence and request validation.

No vector runner exists yet, so no scenario file was executed mechanically.
Two behaviours in this set cannot be compared by a value check and are stated in
the descriptions only: that a departed member rejoins as a new member with a new
token, and that the party is dropped and its socket closed at maximum age.
