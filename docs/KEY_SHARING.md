# Key sharing for encrypted rooms

Status: specification and deterministic reference implementation. The room key
and the encrypted chat format of `docs/PROTOCOL.md` §13 do not change. Key
sharing needs no server change and no extra server state.

A member with only the 6-character room code gets the room key from the host
inside ordinary encrypted chat frames. Every frame is still broadcast by the
hub to every connected member. The host's distribution policy (AUTO, ASK,
PRIVATE) travels in a POLICY message so a new host keeps it across host changes.

## 1. Carrier

Key-sharing messages travel in the existing encrypted chat frame:

```json
{"type":"chat","enc":1,"nonce":"<base64url, 12 bytes>","ct":"<base64url, >= 17 bytes>"}
```

- `nonce` is 12 bytes: offset 0..3 are the magic bytes `4C 48 4B 53` ("LHKS"),
  offset 4..11 are 8 random bytes.
- `ct` is the binary message described in §3. It is at least 17 bytes so it
  passes the hub's encrypted chat check. Its decoded size must not exceed
  `chat_e2ee_max_bytes` (default 1280).
- Key sharing needs `chat_e2ee_max_bytes` of at least **256**. A hub with a
  lower limit answers `chat_too_long` to a HELLO; the session then emits
  `ServerLimitTooLow`, stops key sharing and the application falls back to the
  invite link.
- A receiver that sees the magic tries to parse and verify the frame as a
  key-sharing message. If parsing fails, or a proof does not verify, it treats
  the frame as ordinary chat ciphertext.
- Ordinary chat senders must not use the magic. They regenerate the 12-byte
  chat nonce until the first four bytes are not `LHKS`.

The hub relays the frame unchanged to every member, stamps `memberId` and
`displayName`, and applies its normal frame validation and chat rate limit.

## 2. Primitives

- P-256 ECDH, one ephemeral key pair per room membership. It is made when the
  member joins, kept in memory only and discarded on leave. Public keys are
  65-byte uncompressed points (offset 0 is `04`).
- HKDF-SHA256, HMAC-SHA256, AES-256-GCM (12-byte nonce, 16-byte tag).
- `node:crypto` only. Randomness and the clock are injected into the session
  so tests and the reference implementation are deterministic.

## 3. Binary messages

All integers are one byte. All multi-byte fields are big-endian. The first two
bytes are the protocol version (`1`) and the message type.

| Type | Name | Layout | Size |
|---|---|---|---|
| 1 | HELLO | `[0]` version=1, `[1]` type=1, `[2..66]` public key (65), `[67]` key version, `[68..99]` proof (32) | 100 |
| 2 | KEY | header then entries (below) | 69 + entries |
| 3 | HELLO_REQUEST | `[0]` version=1, `[1]` type=3, `[2..16]` zero padding | 17 |
| 4 | REFUSE | `[0]` version=1, `[1]` type=4, `[2]` reason, `[3..16]` zero padding | 17 |
| 5 | POLICY | `[0]` version=1, `[1]` type=5, `[2]` policy, `[3..4]` policySeq (uint16 BE), `[5..16]` zero padding | 17 |

HELLO_REQUEST is 2 bytes in meaning, REFUSE is 3 and POLICY is 5. All are
padded with zero bytes to the 17-byte hub minimum. Decoders ignore trailing
bytes after the last defined field.

REFUSE reason bytes: `1` = private room, invite link required; `2` = host
declined; `3` = other.

POLICY policy bytes: `0` = AUTO, `1` = ASK, `2` = PRIVATE. `policySeq` is an
unsigned 16-bit integer (0..65535), big-endian.

**Unknown message types (forward compatibility).** A frame with the carrier
magic, a valid version byte `1` and a type byte this client does not know is
consumed and ignored: not shown as chat and not tried as chat ciphertext.
Older clients that do not know type 5 will show a POLICY frame as an unreadable
chat row until they are updated.

### HELLO

- `publicKey` (65 bytes): the sender's membership ECDH public key.
- `keyVersion` (1 byte):
  - `1..255`: the version the sender holds;
  - `0` with an all-zero `proof`: no key (keyless joiner);
  - `0` with a non-zero `proof`: the sender holds a key but does not know its
    version (invite link joiner; the link carries no version).
- `proof` (32 bytes): all zero for a keyless joiner, otherwise:

```text
proof = HMAC-SHA256(
  key  = HKDF-SHA256(roomKey, salt = empty, info = "lh1-hello-key", length = 32),
  data = "hello|" + partyCode + "|" + senderMemberId + "|" + base64url(senderPublicKey)
)
```

`base64url` is unpadded base64url of the 65-byte public key.

### KEY

Header:

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | version = 1 |
| 1 | 1 | type = 2 |
| 2 | 1 | key version (1..255) |
| 3 | 65 | distributor's fresh ephemeral public key (uncompressed P-256) |
| 68 | 1 | entry count (1..255) |

Then `entry count` entries, repeated from offset 69:

| Size | Field |
|---|---|
| 1 | recipient member id length `n` (1..255) |
| n | recipient member id, UTF-8 |
| 12 | entry nonce |
| 48 | wrapped key: 32 bytes ciphertext + 16-byte tag |

One entry is `61 + n` bytes. The distributor member id is not in the message:
it is the server-stamped `memberId` of the frame.

The distributor makes a fresh ephemeral key pair for each KEY frame. For each
entry:

```text
shared = ECDH(distributorEphemeralPrivateKey, recipientPublicKey)
salt   = SHA-256("lh1-ks|" + partyCode)
kek    = HKDF-SHA256(shared, salt,
                     info = "wrap|" + keyVersion + "|" + distributorMemberId + "|" + recipientMemberId,
                     length = 32)
aad    = "lh1|ks|" + partyCode + "|" + keyVersion + "|" + distributorMemberId + "|" + recipientMemberId
wrapped = AES-256-GCM(kek, entryNonce, roomKey, aad)
```

`keyVersion` is the decimal byte value written as text (for example `"2"`).
Unwrapping uses the recipient's membership private key, the distributor
public key from the KEY message, and the same values. Any authentication or
input failure returns no key.

## 4. Safety code

```text
digits = uint32_be(HKDF-SHA256(roomKey, salt = empty,
                  info = "lh1-safety|" + partyCode + "|" + keyVersion, length = 4)) % 1_000_000
display = zero-padded 6 digits split 3+3, for example "509 470"
```

Two members compare the code in person or over another trusted channel. A link
joiner learns the version (and so the safety code) from the first KEY frame.

## 5. Constants

Every timing constant lives in one options object (`timing` on the session,
`DEFAULT_TIMING` in `session.ts`). Defaults:

| Constant | Default |
|---|---|
| protocol version | 1 |
| carrier magic | bytes `4C 48 4B 53` ("LHKS") |
| carrier nonce | 12 bytes = magic (4) + random (8) |
| public key / proof / room key | 65 / 32 / 32 bytes |
| HELLO / HELLO_REQUEST / REFUSE / POLICY / KEY header | 100 / 17 / 17 / 17 / 69 bytes |
| max `policySeq` | 65535 (uint16; no wrap) |
| entry fixed overhead | 61 bytes + member id UTF-8 length |
| default `maxFrameBytes` | 1280 (`chat_e2ee_max_bytes`) |
| server frame floor | 256 bytes |
| `helloRetryDelaysMs` | 3000, 3000, 6000, 6000, 12000 |
| `helloBatchMs` | 500 |
| `helloRequestAnswerMaxMs` | 1500 |
| `ladderStepMs` | 2000 (rank 0 waits 2 s, rank 1 waits 4 s, ...) |
| `ladderJitterMaxMs` | 200 (random 0..200 ms inside a rank) |
| `rekeyUnknownWaitMs` | 3000 |
| `rekeyMinIntervalMs` | 2000 |
| `keyGraceMs` | 30000 (previous key slot) |
| `refuseCooldownMs` | 60000 (one REFUSE per member id) |
| `askTimeoutMs` | 60000 |
| `tieWindowMs` | 5000 (same-version tie-break) |
| `rateWindowMs` | 5000 |
| `rateMaxFrames` | 3 (key-sharing frames per window) |
| `rateBackoffInitialMs` / `rateBackoffMaxMs` / reset | 1000 / 8000 / 10000 |
| `tokenBurst` | 5 (shared token bucket) |
| `tokenRefillPerSecond` | 0.7 (shared token bucket) |

## 6. Distribution policy

The host has a policy setting (`policy` option, default `auto`):

- **AUTO** serves every HELLO from a roster member. The room code works like
  the chat password: anyone who has the code can get the key.
- **ASK** raises `KeyRequested(memberId, displayName)` to the application.
  The host calls `allow(id)` or `deny(id)`. Allowed members are batched into
  one KEY frame. An unanswered request is auto-denied after 60 s with REFUSE
  reason 2.
- **PRIVATE** serves a HELLO only if (a) its proof verifies against the host's
  CURRENT key, or (b) the sender's member id is in the host's "admitted" set.
  Admitted means: the id passed verification, or the host sent it a key in
  this session. Kicked or removed ids leave the admitted set. A keyless HELLO
  or an expired-link proof from an admitted member is served.

In PRIVATE, proofs for older key versions are never accepted. An invite link
older than the latest rekey is expired. The invite link carries no key
version; the share screen must always show a link containing the CURRENT key.
After a rekey in PRIVATE mode the host application must show a new link.

A returning member keeps the same member id (rejoin token) and therefore stays
admitted. A kicked or removed id that comes back is not admitted.

The policy value only decides what the host does with HELLO. PRIVATE and ASK
behave as above.

### POLICY message and migration

Only the current host (per the roster) sends POLICY, with the policySeq value:

- (a) whenever its policy changes: policySeq + 1;
- (b) when it becomes host: it first adopts the latest accepted `roomPolicy`
  (see migration below), then sends POLICY with policySeq + 1;
- (c) once per HELLO batch it answers, right after the KEY or REFUSE frame, so
  late joiners learn the mode. It carries the current policySeq and counts
  against the 3-per-5-s key-sharing cap and the shared bucket. If the cap
  would be exceeded, (c) is skipped; (a) and (b) take priority.

`policySeq` is capped at 65535. Then the host stops incrementing and emits
`PolicySeqLimit`.

A receiver accepts POLICY only when the server-stamped sender is the current
host in the roster and `policySeq` is newer than the last accepted one. An
accepted POLICY updates a read-only `roomPolicy` value on the member and emits
`PolicyChanged(policy)`. POLICY from a non-host or with an old `policySeq` is
ignored.

Migration rule: a member who becomes host initializes its own policy from the
last accepted `roomPolicy`. If it has never seen a POLICY, it defaults to ASK
(not AUTO) and emits `PolicyDefaulted` so the UI can tell the user. A host who
changes the policy by hand starts a new `policySeq` above the highest one seen.
Current-key verified members already known to the new host are admitted, so a
PRIVATE or ASK rekey from the new host still reaches them.

## 7. REFUSE and retries

The distributor sends REFUSE at most once per member id per 60 s in PRIVATE
mode (reason 1) and on an ASK denial or timeout (reason 2). Reason 3 is
reserved for other refusals.

On the joiner side a REFUSE emits `KeyRefused(reason)` and stops the HELLO
retries. The client shows "needs the invite link" or "the host declined".

## 8. Deterministic rekey owner

There are no random-jitter fallbacks. The owner is the server's host when it
holds the latest key. Otherwise key holders act on a ladder: the key holder
with the lexicographically smallest member id after 2 s of silence, the next
smallest after 4 s, and so on (rank `r` waits `(r + 1) * 2000 ms`). To make the
ranking identical on every member, a member known to be keyless (key version
0) is skipped and a member with an unknown public key still counts as a
possible holder. Inside a rank there is only a random 0..200 ms jitter.

Each serve rank cancels when it sees a KEY for the same or a newer version. A
migration rank cancels on a newer KEY; a same-version KEY sent to a keyless
joiner does not replace the needed rekey.

Backstop: if two KEY frames with the same version arrive within 5 s, adopt the
one from the smaller distributor member id. Keep the other key in the
previous-key slot for the 30 s grace, so messages sent under it still decrypt.

## 9. Shared outgoing budget

The session owns one token bucket for ALL chat-carrying frames: key-sharing
frames and ordinary encrypted chat. Defaults: burst 5 tokens, 0.7 tokens per
second. Both are constructor options (`timing.tokenBurst`,
`timing.tokenRefillPerSecond`).

- Key-sharing frames have priority. The separate cap of 3 key-sharing frames
  per 5 s still applies.
- `session.encryptChat(plaintext)` returns a chat frame request (`nonce`, `ct`,
  `release()`). Send the frame only after `release()` returns true; it consumes
  one token. Call it from the tick loop. Key-sharing frames in the outbox hold
  the token back first.
- On `chat_rate_limited` the bucket is emptied and both kinds back off
  (1000 ms doubling to 8000 ms, reset after 10 s quiet). The last key-sharing
  frame is requeued; the application retries a rejected chat frame.

## 10. Flows

### 10a. Creation

1. The creator makes key version 1: 32 random bytes from the injected random
   source.
2. The creator starts the session as host and sends HELLO with key version 1
   and a valid proof.
3. The safety code for version 1 is shown in the room UI.

### 10b. Joining with the invite link

1. The joiner takes the key from the `#k=` fragment. The link has no version,
   so the key is held as "version unknown".
2. It makes its membership ECDH key pair and sends HELLO with version 0 and a
   proof made with that key.
3. The host verifies the proof against its CURRENT key only and admits the
   joiner. A proof that fails (wrong or older key) is refused in PRIVATE mode
   (reason 1), or offered for approval in ASK mode.
4. The host sends the current key and version in a KEY batch, followed by a
   POLICY frame (when the 3-per-5-s cap allows). The joiner installs the key,
   learns the version and emits `KeyReceived` and `SafetyCode`, and learns the
   mode through `PolicyChanged`.

### 10c. Joining with the code only

1. The joiner makes its membership key pair and sends HELLO version 0 with a
   32-byte zero proof. It retries at 0, 3, 6, 12, 18 and 30 s.
2. The host sees a keyless HELLO and waits 500 ms. All key-less members in that
   window go in one KEY message (split only by the size limit or a
   `chat_too_long` error).
3. Other key holders use the §8 ladder when the host does not hold the key.
4. On a KEY with a newer version the joiner unwraps its entry, installs the
   key, keeps the old version 30 s, stops HELLO retries and emits `KeyReceived`
   and `SafetyCode`.
5. If all retries end without a key the session stops and emits `NoKey`.

### 10d. Leave, kick, or disconnect past the grace period

1. The server removes the membership and broadcasts a `members` frame.
2. The host removes the id from known keys and from the admitted set, and
   requests a rekey. A rekey is also requested for a change of host.
3. Rekeys are coalesced to at most one new version per 2000 ms. If any
   remaining member has no known public key, the host sends HELLO_REQUEST and
   waits up to 3000 ms.
4. The host makes version + 1 with 32 random bytes, keeps the old key 30 s and
   sends one logical KEY to remaining members. In PRIVATE and ASK mode it goes
   only to admitted members. The message is split across frames when needed.
5. Receivers accept a KEY only when its version is newer than their current
   version, it names them, and unwrapping succeeds. Chat decryption tries the
   newest key first, then previous keys inside their 30 s grace.
6. The removed member gets no entry and cannot decrypt new messages.

### 10e. Host migration

1. The server's `members` frame names a new host.
2. If the local member is the new host: adopt the last accepted `roomPolicy`
   (or default to ASK with `PolicyDefaulted` when none was seen), send POLICY
   with policySeq + 1, send HELLO_REQUEST and, if it holds a key, request a
   rekey.
3. If the local member is a key holder and the new host is another member:
   start the migration ladder rank. When it fires, request a rekey.
4. A key-less new host sends HELLO_REQUEST. The key holder ladder gives it the
   key and a rekey.

## 11. State machines

```text
Joiner:
start -> make membership key pair
  link key: send HELLO(0, proof); no HELLO retry timer
  no key:   send HELLO(0, zeros), retry at 3,3,6,6,12 s, then NoKey
  on HELLO_REQUEST: send HELLO after random 0..1500 ms
  on KEY(newer, entry for me): unwrap, install, keep previous 30 s,
      emit KeyReceived + SafetyCode
  on REFUSE: emit KeyRefused(reason), stop HELLO retries
  on POLICY from current host with newer policySeq: set roomPolicy,
      emit PolicyChanged(policy)
  on unknown type with version 1: consume and ignore
  magic frame that fails parse -> treat as ordinary chat
leave / stop -> zero private key, room keys and state

Host:
start:
  creator and no key: make version 1, emit KeyChanged + SafetyCode
  send HELLO (with proof if a key exists)
on HELLO from roster member:
  verify proof against CURRENT key only
  AUTO: serve
  PRIVATE: serve if verified or admitted, else REFUSE reason 1 (60 s cooldown)
  ASK: serve if verified or admitted, else KeyRequested once (60 s timeout ->
       REFUSE reason 2); allow(id) adds to batch, deny(id) sends REFUSE reason 2
  keyless or link joiner or different version -> 500 ms batch
on batch timer: one KEY to pending members, split by size
on members frame with removal: admitted/known removed; rekey (coalesce 2 s)
on members frame, became host: adopt roomPolicy or ASK + PolicyDefaulted;
      send POLICY (seq+1); HELLO_REQUEST; rekey if key held
on setPolicy while host: policySeq+1, send POLICY, emit PolicyChanged
on KEY or REFUSE answer batch: POLICY (c) if the cap allows
on POLICY from non-host or old policySeq: ignore
on KEY same version within 5 s: adopt smaller distributor id, keep other 30 s
tick: batch, ask timeouts, ladder, rekey timers, shared budget

Other members:
start -> send HELLO (with proof if a key exists)
on keyless HELLO and I hold a key: schedule serve ladder
on KEY(newer): install, keep previous 30 s, cancel ladders
on HELLO_REQUEST: send HELLO after random 0..1500 ms
on host change, if I hold a key: schedule migration ladder
tick: HELLO retries/answers, ladders, rekey, shared budget
```

## 12. Failure handling

- **Size limit.** Before sending, entries are packed into frames using
  `KEY_HEADER_BYTES = 69` and `entryByteLength = 61 + idBytes`. If the hub
  answers `chat_too_long` for a KEY with more than one entry, the session
  splits it in two and retries both. A single oversized entry is dropped with
  a `KeyTooLong` event. A `chat_too_long` answer to a HELLO emits
  `ServerLimitTooLow` and stops key sharing (see §1, floor 256).
- **Key versions.** Versions are 1..255 and never wrap. At 255 the session
  emits `KeyVersionLimit` and stops rekeying; the room must start a new party.
- **Loss and reordering.** HELLO resends, the ladder, HELLO_REQUEST and rekeys
  cover lost frames. Duplicate KEY frames with the same version are handled by
  the tie-break in §8. Duplicate HELLO answers are harmless.
- **Validation.** A KEY with a version not newer than the current one is
  ignored (except the two-distributor tie-break). Entries for other members
  are ignored. A HELLO or KEY from a member id not in the roster is ignored.
  The roster comes from the server's `members` frames and is an input to the
  state machine. The nonce replay guard applies to key-sharing frames and chat
  decryption: a nonce already seen from that sender is dropped.
- **Memory hygiene.** On leave the membership private key, all room keys and
  pending state are overwritten with zeros (`Buffer.fill(0)`). This is best
  effort: JavaScript gives no guarantee against engine copies or garbage
  collector moves, and the platform may have swapped memory. No key is logged.

## 13. Threat model

- **Passive operator.** The operator sees JSON chat frames with a nonce and
  ciphertext. The room key, ephemeral private keys and `kek` values never leave
  the clients. A passive operator reads nothing.
- **Actively malicious operator.** The operator can inject, drop, reorder or
  replay frames, and can stamp a fake `memberId`. It can pose as a member,
  announce a fresh public key and receive a KEY entry addressed to that fake
  member. Mitigations: compare the 6-digit safety code in person; use PRIVATE
  mode, where the host sends keys only to members who prove possession of the
  current link key or were already admitted. A member who does not have the
  current key cannot pass the proof.
- **AUTO mode.** In AUTO the room code works as the chat password. Anyone who
  knows the 6-character code can join and get the key; the safety code check
  and a rekey after removal are the remaining controls.
- **Dropped POLICY.** A malicious operator can drop POLICY frames, so a new
  host may not know the old mode. This is why the unknown case defaults to ASK,
  not AUTO, and emits `PolicyDefaulted`. The operator cannot forge a POLICY as
  the host without also passing the server-stamped sender check.
- **Invite links.** The link carries no key version. A link older than the
  latest rekey fails its proof in PRIVATE mode and is refused. The share
  screen must always show a link with the current key; after a rekey in PRIVATE
  mode the host must show a new link.
- **No per-message forward secrecy.** The room key is one key per version. If
  a key is learned later, message frames from that version can be decrypted.
- **Removed member.** A kicked or removed member keeps every key it already
  received and can read old ciphertext. A rekey stops it from reading new
  messages; it also leaves the admitted set.
- **Malicious member.** Any member can copy the room key and give it away.
  Key sharing cannot prevent this. A rekey limits the damage after removal.
- **Safety code.** It is a 6-digit check against an active man in the middle.
  It is not a secret and must be compared in person.

## 14. What the server sees

- Member ids, display names, who is present, and host changes.
- Every key-sharing frame as an opaque encrypted-chat frame: sender, size,
  timing, the 12-byte nonce and the ciphertext bytes.
- Playback and queue state.
- It does not see the room key, ephemeral private keys or the plaintext of
  HELLO, KEY, REFUSE or chat. It stores neither chat nor key-sharing data.

The hub does see that a key-sharing frame starts with the magic bytes. That
reveals that key sharing is in use, not the key.

## 15. Why the 6-character party code cannot be the key

The party code is only 6 characters from a 33-symbol alphabet, about
`33^6 ≈ 1.3 × 10^9` combinations, about 30 bits. The server generates it, sends
it to every member, stores it in room state and sees it in every REST request
and WebSocket path. A key derived from it gives the server the key and falls to
offline guessing in seconds. The room key must stay 32 random bytes that only
clients know.

## 16. Reference implementation

Files under `src/clientkit/keyshare/`:

- `crypto.ts` — base64url, P-256 ECDH, HKDF, HMAC, AES-GCM wrap/unwrap, proof,
  safety code, chat seal/open, nonce helpers, zeroing.
- `wire.ts` — encode and decode HELLO, KEY, HELLO_REQUEST, REFUSE, POLICY,
  unknown message types and the chat carrier.
- `session.ts` — `KeyShareSession` state machine. Options: party code, member
  id, clock, random source, `maxFrameBytes`, `policy` (`auto` | `ask` |
  `private`), `timing`, `initialKey`, `initialKeyVersion`, `createKey`.
  Inputs: `start`, `updateRoster`, `receiveFrame`, `tick`, `onServerError`,
  `setPolicy`/`setPrivateMode`, `allow`, `deny`, `encryptChat`, `decryptChat`,
  `leave`. Queries include `roomPolicy()` and `policySeq()`. Outputs: frames to
  send, key changes, events (`KeyNeeded`, `KeyReceived`, `SafetyCode`,
  `NoKey`, `KeyChanged`, `KeyRefused`, `KeyRequested`, `KeyTooLong`,
  `ServerLimitTooLow`, `KeyVersionLimit`, `PolicyChanged`, `PolicyDefaulted`,
  `PolicySeqLimit`).
- `index.ts` — public exports.

`docs/keyshare-test-vector.json` pins fixed private keys, messages, REFUSE,
POLICY encode, the private-mode HELLO decisions, policy migration results, an
unknown message type, a wrapped entry unwrap and negative cases.
`test/keyshare.test.ts` checks the vectors, in-process lifecycle simulations
with a fake broadcast relay (rate limit, loss, reordering, ladder, tie-break,
shared budget, ASK, PRIVATE, size floor, version limit, policy migration and
unknown types) and an integration test over the real Node hub.
