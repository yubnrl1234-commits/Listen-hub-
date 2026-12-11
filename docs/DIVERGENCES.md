# Divergences from the reference server

These are the five wire-compatible fixes the engine makes on purpose. Every
other behaviour, including all 24 "Known quirks" items, is copied exactly.

## 1. Host promotion order

**Reference behaviour:** when the host leaves or is kicked, a surviving member
is promoted by iterating a hash map, so the choice is arbitrary and can differ
between processes.

**New behaviour:** the member present the longest is promoted — the earliest
`joinedAtMs`, with the lowest member id breaking a tie. The hosts frame is
unchanged; only which member carries `isHost: true` changes.

**Why:** a promoted host that changes from run to run is hard to test and
surprising to users. The wire format cannot tell the difference.

**Vectors:** `17-leave-and-promotion.json` leaves one survivor, so it does not
distinguish the two rules; no override is needed.

## 2. Replaced socket close

**Reference behaviour:** when a member opens a second socket, the old socket is
closed, and its read loop then marks the member `connected: false` and
broadcasts `members`, even though the new socket is already attached.

**New behaviour:** the old socket is closed silently. The member stays
connected, and no `members` frame is sent.

**Why:** the reference frame is wrong: it shows the member away while their new
socket is live, and clients briefly drop the member.

**Vectors:** no scenario opens two sockets for one member, so no override is
needed.

## 3. Kick broadcasts members once

**Reference behaviour:** `kick` broadcasts `state`, `members` and `activity`,
and then the kicked socket's read loop ends and broadcasts `members` a second
time.

**New behaviour:** `kick` broadcasts `members` once, in the normal order.

**Why:** the second frame carries the same content and only adds traffic.

**Vectors:** `13-kick.json` lists the second frame in two steps. Those steps are
skipped in `test/vector-overrides.json`, with the reason recorded there.

## 4. Creation-limit message

**Reference behaviour:** the `429 create_rate_limited` message always says "You
can create up to two parties per minute", whatever `create_rate_per_minute` is
set to.

**New behaviour:** the message names the configured limit, for example "You can
create up to 5 parties per minute".

**Why:** the message contradicted the setting, and clients showed the wrong
number to users.

**Vectors:** no scenario reaches the creation limit, so no override is needed.

## 5. Member order for equal `joinedAtMs`

**Reference behaviour:** `Party.ToWire` sorts members by `joinedAtMs`, and the
`membersFrame` builder iterates a Go hash map. For equal timestamps the order is
undefined and can differ between runs.

**New behaviour:** members keep join order, and equal timestamps keep insertion
order. The result is deterministic.

**Why:** clients render the member list in the given order, and a list that
changes between runs is hard to test and confusing to users. The wire format
cannot tell the difference.

**Vectors:** most scenarios join every member at the same clock reading (`0`),
and their expected `members` frames already list members in insertion order.
The engine matches that order, so `test/vector-overrides.json` needs no line for
this divergence.
