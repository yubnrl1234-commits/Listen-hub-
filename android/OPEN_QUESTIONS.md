# Open questions

Questions about docs/PROTOCOL.md and docs/protocol-vectors that the client code
answers by following the vectors. Each answer is listed so it can be confirmed.

1. **`welcome.features` type.** The protocol shows `"features": ["chat"]` and
   never defines an order. The client models it as `Set<String>` and defaults to
   an empty set when the key is absent, per the task. An empty set means "no
   extension", not "no chat key".

2. **`Track.videoId` on a client send.** §6 says a track without a non-empty
   `videoId` is dropped, and vector 07 sends `{"track":{"title":"No id"}}` to
   prove that. The client model defaults `videoId` to `""` and omits empty
   fields when it encodes, so this exact invalid frame can be sent and tested.
   Is that the intended client behaviour, or should the client refuse to encode
   a track with no `videoId`?

3. **`Track.durationMs` on a client send.** The server keeps `durationMs` only
   when it is greater than 0. The client passes the value through unchanged and
   leaves the filtering to the server. Should the client drop non-positive
   values itself?

4. **`error.message`.** §6 lists `message` as always present on an `error`
   frame, so the model requires `error` and defaults `message` to `""`. Is the
   field guaranteed for every error code, including `server_error`?

5. **`bye.message`.** The spec says the message is sent on a kick only. The
   model makes `message` nullable. Confirm that `left` never carries it.

6. **Reconnect with a REST join.** §9 says a rejoin with the same `deviceId` and
   the matching token returns the same member. The session therefore calls
   `POST /api/parties/{code}/join` with the stored token before it opens the new
   socket. Confirm that this is the intended reconnect path and that the server
   does not send a `bye` for the replaced socket.

7. **Token transport.** §5 allows the token as a bearer header for native
   clients. The socket uses only that header and offers no subprotocol. Confirm
   that no server in use requires the `bitchord.v1` subprotocol for header
   clients.

8. **Chat limit.** The welcome frame lists `features` but not `chat_max_length`,
   so the client checks against the default 300 code points. The server stays
   the authority; a server with a smaller limit answers `chat_too_long`. Is a
   limit field planned?

9. **Offset sign.** The spec gives the server clock but not an offset
   convention. `ClockSync.offsetMs` is `serverMs - localMonotonicMs`, so
   `serverNowMs() = localNowMs + offsetMs`. Confirm that a negative offset on a
   server whose clock is behind the client is acceptable.

10. **Pong `clientMs`.** §6 says `clientMs` is any JSON value echoed unchanged.
    The scheduler sends a number, the local monotonic time in milliseconds. Will
    every server keep the JSON type and value as sent?

11. **Latency median with an even count.** The latency uses the last five
    round-trip times, so the median is always the middle one. `medianOf` returns
    the lower middle value for an even count if that ever changes.

12. **Rough start before the first pong.** Before any pong the client uses
    `welcome.serverMs` as the reference and reports `clockSynced = false`. Is a
    separate field or a documented tolerance expected?

13. **Wildcard sample frames.** The vector files use subset matching, so many
   `expect_frames` entries hold only `type` and a few keys. Those cannot be
   parsed as complete frames. The vector test decodes only full frames and
   lists the partial ones as skipped. No protocol change is implied.

14. **Health endpoint under a base path.** §4 lists `GET /healthz` at the root.
   The pool calls it under the server address the user typed, so a hub at
   `https://host/listen` is probed at `https://host/listen/healthz`. Is that
   path kept by the reverse proxy, or is the endpoint always at the origin
   root?

15. **Healthy body.** The pool treats a `200` as healthy only when the body has
   `"ok": true`, as §4 shows. Is any other body accepted as healthy?

16. **Probe timing.** The spec defines no probe. The pool sends three requests
   over one connection, drops the first timing (connection setup) and uses the
   smaller of the two warm timings. Confirm that this matches how the servers
   measure a healthy round trip.

17. **Wake-up of a sleeping host.** A free-tier host can sleep. The pool retries
   once after 3 s when the first health request times out, and that wake-up
   request is never a latency sample. Is a wake-up request the right signal, or
   does the server need a different path to start?

18. **`server_full` and `code_exhausted` on create.** Both are `503` and the
   protocol calls them errors, not client mistakes. The pool treats every 5xx
   as a server failure and tries the next server, so a full server does not
   block creation on another one. Confirm that this is intended.

19. **Invite link scheme.** §13 writes the key fragment but not the whole link.
   The client builds `listenhub://join?code=…&server=…#k=…` and also reads
   `https://host/invite/<CODE>#k=…`, a bare code and the older
   `bitchord://party/<CODE>?server=…` form. Confirm that this is the intended
   canonical form, and that the server never has to see a `listenhub://` link.

20. **`chat_e2ee_max_bytes` is not in the welcome frame.** The client checks the
   default 1280 bytes itself. A server with a smaller limit answers
   `chat_too_long`; the client maps that to its own `ChatTooLong`. Is a
   `chat_e2ee_max_bytes` field in `features` or in another welcome key planned?

21. **A plain party on a server with `chat-e2ee`.** A party created with the
   switch off has no key, so `PartySession` answers `ChatNeedsKey` until a key
   is added, and it never sends plaintext to a server that lists `chat-e2ee`.
   Confirm that a party without a key must stay silent rather than fall back.

22. **Key lifetime.** The client drops its stored key when the party ends and
   when the user leaves, and purges keys that are 24 hours old at start-up. A
   kicked member still knows the old key, as §13 says. Confirm that re-keying is
   a new party, not a frame of this extension.
