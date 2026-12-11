# Open questions

Behaviour the spec does not settle. Each question below now has a decision. The
engine keeps the reference behaviour unless the decision says otherwise.

## 1. `max_devices` is not read by the create path

PROTOCOL.md §3 says `max_devices` is the devices-per-party value "when the
request names none". `handleCreateParty` hard-codes 5 and never reads
`config.MaxMembers`. The two agree at the reference defaults.

**Decision:** use `config.max_devices`, falling back to 5 when the value is
outside `2..10`. This follows the table in the spec. It only differs when the
setting is changed.

## 2. Invite landing page

PROTOCOL.md §4 lists `GET /invite/{code}`, which returns HTML. The engine has no
HTML and no template.

**Decision:** the invite page stays out of the engine; the engine answers 404 for
that path. Adapters may build the page from the party snapshot later.

## 3. Configuration validation

PROTOCOL.md §3 says nothing is validated beyond parsing. The engine rejects a
non-integer setting and raises `state_heartbeat_ms` to 1000.

**Decision:** the engine throws on an invalid setting. Adapters catch this and
fall back to the defaults with a logged warning. A Node adapter may instead exit
with a clear message.

## 4. Member order when two members join in the same millisecond

`Party.ToWire` sorts by `joinedAtMs`, and the reference `membersFrame` iterates
a hash map, so equal timestamps have no guaranteed order there.

**Decision:** the members array uses join order, with stable insertion order for
equal timestamps. This keeps the order deterministic and matches the vectors.
See divergence 5 in `docs/DIVERGENCES.md`.

## 5. Close codes

The spec says the server closes a kicked or replaced socket, but gives no close
code. The engine emits `1000`.

**Decision:** the close code stays `1000` with the reason `kicked`, `replaced`
or `expired`. Revisit after checking how the clients treat close codes.
