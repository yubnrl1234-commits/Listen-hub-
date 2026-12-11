# Open questions

Behaviour the spec does not settle. The engine keeps the reference behaviour
unless noted, and each question is answered the way the code below says.

## 1. `max_devices` is not read by the create path

PROTOCOL.md §3 says `max_devices` is the devices-per-party value "when the
request names none". `handleCreateParty` hard-codes 5 and never reads
`config.MaxMembers`. The two agree at the reference defaults.

Engine choice: use `config.max_devices` (falling back to 5 outside `2..10`), as
the table says. This only differs when the setting is changed.

## 2. Invite landing page

PROTOCOL.md §4 lists `GET /invite/{code}`, which returns HTML. The engine has no
HTML and no template, so it answers 404 for that path.

Question: should the invite page stay out of the engine, with the HTTP adapter
building it from the party snapshot?

## 3. Configuration validation

PROTOCOL.md §3 says nothing is validated beyond parsing. The engine rejects a
non-integer setting and raises `state_heartbeat_ms` to 1000, as the task asked.

Question: should a bad value fall back to the default instead of throwing? The
engine throws so a typo is visible at construction.

## 4. Member order when two members join in the same millisecond

`Party.ToWire` sorts by `joinedAtMs`, and the reference `membersFrame` iterates
a hash map, so equal timestamps have no guaranteed order there. The engine uses
joined order (stable insertion order for equal timestamps). The vectors assume
this order.

Question: is member id a better tie-breaker for the members array, as it is for
host promotion?

## 5. Close codes

The spec says the server closes a kicked or replaced socket, but gives no close
code. The engine emits `1000` with the reason `kicked`, `replaced` or
`expired`. No vector checks a close frame.

Question: should these be application close codes (4000-range)?
