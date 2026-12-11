# Vector fixes

The scenario files were written from the protocol and from the reference code,
but no file had been run mechanically before. Building the runner exposed
expected values that the reference server cannot produce. Each fix below is
checked against `backend/party/party.go` or `backend/main.go` and against the
live probe output saved from the earlier session.

The engine was not changed to fit a vector; the vector was changed to fit the
reference behaviour.

## Values copied from generator defaults

Many expected frames were built with a template whose defaults are
`track: null`, `isPlaying: false`, `anchorMs: 0`, `updatedBy: null`,
`startedBy: null` and a placeholder title `"T0"`. The fixes replace those with
the values the reference produces.

- **05-ping-pong.json** — the `welcome.you` member had `joinedAtMs` and
  `lastSeenMs` 0, but the party is created at 1234 ms, and the same file already
  used 1234 in the members frame.
- **06-play-pause-seek.json** — `play` and `seek` states showed
  `updatedBy: null`. `PlaybackState.touch` always sets `updatedBy` to the sender.
- **07-set-track.json** — same `updatedBy` fix. `setTrack` also sets
  `startedBy`/`startedByName`.
- **08-queue-add.json** — `setTrack` state lacked `updatedBy`, `startedBy` and
  `startedByName`; the queue after the second add had placeholder titles "T0";
  the state after a `queueAdd` still carries the playing track, with
  `isPlaying: true` and its anchor.
- **09-queue-full.json** — `setTrack` defaults to playing: track title, flag,
  anchor, sender fields, and `queueLength` 1 after the first add (one track in
  the queue, not two).
- **10-queue-remove-move.json** — `setTrack` state is playing; `setQueue` keeps
  the track and its anchor; placeholder titles "T0" became "T1"/"T2"; the
  states after `queueMove` and `queueRemove` keep the track, the anchor and the
  sender name.
- **11-next-previous.json** — `setQueue` keeps the playing track and anchor;
  `next` and `previous` set `updatedBy` and `startedBy` to the sender.
- **12-host-only-control.json** — the first members frame listed only the host,
  although the guest had already joined by REST; the guest was shown
  `connected: false` while its socket was open; the second `play` state was
  attributed to `null` instead of the guest; `setHostOnlyControl` does not reset
  the anchor or stop playback.
- **13-kick.json** — members frames at connect showed the new member
  `connected: false`, and the frame after the second socket connect left out a
  member who had joined by REST.
- **14-set-max-members.json** — the guest was shown disconnected while its
  socket was open.
- **15-autoplay.json** — `setAutoplay` sets `updatedBy`; `setTrack` is playing;
  after the first socket connect the first members frame is correct, but the
  states after the queue adds kept `isPlaying: false`, `track: null` and
  placeholder titles, and they lost the `autoplayEnabled: true` that the
  earlier `setAutoplay` had set.
- **16-rate-limit.json** — `pause` states showed `updatedBy: null`; the
  reference sets it to the sender.
- **17-leave-and-promotion.json** — the members frames after the first socket
  connect listed only the host, and the frame after the second socket connect
  left out the member who had joined by REST without a socket.
- **18-disconnect-grace.json** — the members frame at connect showed the new
  member `connected: false`; the reference marks the member connected before
  that broadcast.
- **22-validation-errors.json** — six creates arrive from one address, so the
  default limit of two per minute stopped the scenario at the third create with
  `429`. The scenario is about validation, so it now sets
  `create_rate_per_minute: 1000`.

## Divergence handling

`13-kick.json` steps 20 and 21 expect the reference's second `members` frame
after a kick. They are skipped in `test/vector-overrides.json` because the
engine applies the documented divergence and broadcasts once. The reason is
stored with each override.

## Notes

- No scenario is in `test/known-failures.json`: every vector runs.
- The provenance paragraph of `docs/protocol-vectors/README.md` still says no
  runner exists. That was true when it was written; the runner is
  `test/vectors.test.ts`.
