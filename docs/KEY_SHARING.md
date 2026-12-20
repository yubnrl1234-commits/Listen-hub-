# Key sharing for encrypted rooms

Status: specification and deterministic reference implementation. The room key
and the encrypted chat format of `docs/PROTOCOL.md` §13 do not change. Key
sharing needs no server change and no extra server state.

A member with only the 6-character room code gets the room key from the host
inside ordinary encrypted chat frames. Every frame is still broadcast by the
hub to every connected member.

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

HELLO_REQUEST is 2 bytes in meaning, padded with 15 zero bytes so the carrier
`ct` reaches the 17-byte hub minimum. Decoders ignore bytes after offset 1.

### HELLO

- `publicKey` (65 bytes): the sender's membership ECDH public key.
- `keyVersion` (1 byte): `0` when the sender holds no key, else the version it
  holds (1..255).
- `proof` (32 bytes): all zero when `keyVersion` is 0, otherwise:

```text
proof = HMAC-SHA256(
  key  = HKDF-SHA256(roomKey, salt = empty, info = "lh1-hello-key", length = 32),
  data = "hello|" + partyCode + "|" + senderMemberId + "|" + base64url(senderPublicKey)
)
```

`base64url` is unpadded base64url of the 65-byte public key. A decoder rejects
a HELLO with `keyVersion = 0` and a non-zero proof.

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

Two members compare the code in person or over another trusted channel.

## 5. Constants

| Constant | Value |
|---|---|
| protocol version | 1 |
| carrier magic | bytes `4C 48 4B 53` ("LHKS") |
| carrier nonce | 12 bytes = magic (4) + random (8) |
| public key / proof / room key | 65 / 32 / 32 bytes |
| HELLO / HELLO_REQUEST / KEY header | 100 / 17 / 69 bytes |
| entry fixed overhead | 61 bytes + member id UTF-8 length |
| default `maxFrameBytes` | 1280 (`chat_e2ee_max_bytes`) |
| HELLO retry waits | 3 s, 3 s, 6 s, 6 s, 12 s |
| HELLO answer delay to HELLO_REQUEST | random 0..1500 ms |
| host key batch window | 500 ms |
| keyless joiner answer timeout | 4000 ms |
| fallback distributor delay | random 0..1000 ms after the timeout |
| unknown public key wait before rekey | up to 3000 ms |
| rekey coalescing | at most one new version per 2000 ms |
| previous room key grace | 30000 ms |
| host-change silence fallback | 2000 ms (+ random 0..1000 ms jitter) |
| outgoing key-sharing limit | 3 frames per 5000 ms |
| rate-limit retry backoff | 1000 ms doubling to 8000 ms |

## 6. Flows

### 6a. Creation

1. The creator makes key version 1: 32 random bytes from the injected random
   source.
2. The creator starts the session as host and sends HELLO with key version 1
   and a valid proof.
3. The safety code for version 1 is shown in the room UI.

### 6b. Joining with the invite link

1. The joiner takes key version 1 from the `#k=` fragment.
2. It makes its membership ECDH key pair and sends HELLO with key version 1 and
   a valid proof.
3. The host verifies the proof against the key version it holds and remembers
   the joiner's public key as verified.
4. If the host holds a newer version, the host adds the joiner to the normal
   500 ms key batch and sends the current key; a new key version is ignored on
   the joiner when it is not newer than its own.

### 6c. Joining with the code only

1. The joiner makes its membership key pair and sends HELLO with key version 0
   and a 32-byte zero proof. It starts the retry timer sequence
   3 s, 3 s, 6 s, 6 s, 12 s (sends at 0, 3, 6, 12, 18 and 30 s).
2. The host sees a key-less HELLO and waits 500 ms. All key-less members seen
   in that window are put in one KEY message (split into several frames only
   when the size limit or a `chat_too_long` error requires it).
3. Every other member that holds a key and is not the host starts a 4000 ms
   timer when it sees the key-less HELLO. It cancels the timer when it sees any
   KEY frame with an entry for that joiner. When the timer expires it picks a
   random delay 0..1000 ms and sends the current key to that joiner, unless a
   KEY covering the joiner arrived first.
4. When a KEY addressed to the joiner carries a version newer than its current
   key, it unwraps the entry, installs the key, keeps the old version for
   30 000 ms, stops the HELLO retries and emits `KeyReceived` and `SafetyCode`.
5. If all retries end without a key the session stops and emits `NoKey`. The
   client shows "needs the invite link".

### 6d. Leave, kick, or disconnect past the grace period

1. The server removes the membership after leave, kick, or the disconnect grace
   sweep, and broadcasts a `members` frame.
2. The host compares the roster. On removal of another member it requests a
   rekey. A rekey is also requested for a change of host (§6e).
3. Rekeys are coalesced: the new version is not sent before 2000 ms after the
   previous rekey. If any remaining member has no known public key, the host
   sends HELLO_REQUEST first and waits up to 3000 ms for answers.
4. The host makes version + 1 with 32 random bytes, keeps the old key for
   30 000 ms, and sends ONE logical KEY message to all remaining members whose
   public key is known (in private mode, only to verified members). The
   message is split across frames when needed.
5. Receivers accept a KEY only when its version is newer than their current
   version, the entry names their own member id, and unwrapping succeeds. Chat
   decryption tries the newest key first, then previous keys that have not
   passed their 30 s grace.
6. The removed member is no longer in the roster, gets no entry and cannot
   decrypt new messages. It can still read messages it received earlier.

### 6e. Host migration

1. The server's `members` frame names a new host.
2. If the local member is the new host:
   - send HELLO_REQUEST;
   - if it holds a key, request a rekey (wait up to 3 s for unknown public
     keys, then send version + 1 to every known member).
3. If the local member is a key holder and the new host is another member, the
   local member starts a 2000 ms timer. It is cancelled when a KEY with a newer
   version arrives. If no new key arrives, the local member requests a rekey as
   fallback (with 0..1000 ms random jitter to reduce collisions between
   several key holders). A key-less new host gets a key from this fallback.
4. If the new host holds no key it still sends HELLO_REQUEST, and the key
   holder fallback above gives the new host a key.

### 6f. Private mode (host setting, default off)

1. The host answers HELLO only when the proof verifies against a key version it
   holds.
2. A key-less HELLO gets no KEY and no answer. The host emits `KeyRefused`
   (`needs_invite_link`) once per member; the joiner ends at `NoKey` and shows
   "needs the invite link".
3. A HELLO with an invalid proof is rejected and not remembered (the frame is
   treated as ordinary chat ciphertext).
4. Rekeys go only to members whose proof verified.
5. A member with the `#k=` link key already has the key and proves possession
   with a valid proof.

## 7. State machines

### Joiner

```text
start -> make membership key pair
  has link key:
    send HELLO(version, proof)
    on HELLO_REQUEST: send HELLO after random 0..1500 ms
    on KEY(newer, entry for me): unwrap, install, emit KeyReceived + SafetyCode
  no key:
    send HELLO(0, zeros), retry at 3,3,6,6,12 s
    on KEY(newer, entry for me): unwrap, install, cancel retries, emit events
    retries exhausted -> emit NoKey, stop retries
    on HELLO_REQUEST: send HELLO(0, zeros) after random 0..1500 ms
    magic frame that fails parse/proof -> treat as ordinary chat
leave / stop -> zero private key, room keys and state
```

### Host

```text
start:
  if creator and no key: make version 1, emit KeyChanged + SafetyCode
  send HELLO (with proof if a key exists)
on HELLO from roster member:
  key-less: remember public key; if private mode -> KeyRefused; else add to
            500 ms batch
  proof: verify against a held version; invalid -> ignore as chat; valid ->
         remember verified public key; if older version -> add to 500 ms batch
on batch timer:
  send current key to every pending member with a known public key
  (verified only in private mode), one logical KEY, split by size
on members frame with another member removed:
  if key exists: request rekey (coalesce 2 s; HELLO_REQUEST unknown, wait 3 s)
on members frame: became host:
  send HELLO_REQUEST; if key exists request rekey
tick:
  batch timer, rekey timer, flush rate-limited outbound queue
```

### Other members

```text
start -> send HELLO (with proof if a key exists)
on key-less HELLO from roster member, if I hold a key and I am not host:
  start 4000 ms timer; on expiry add random 0..1000 ms and send KEY(me -> joiner)
  cancel when any KEY entry covers that joiner
on KEY from roster member:
  ignore entries for other members; ignore version <= current;
  unwrap own entry; install; keep previous 30 s; cancel fallback
  invalid magic parse -> ordinary chat
on HELLO_REQUEST from roster member:
  send HELLO after random 0..1500 ms
on members frame: host changed to another member, if I hold a key:
  2000 ms (+ jitter) silence timer; cancel on newer KEY; then request rekey
tick:
  HELLO retries (no key), HELLO answer, fallback timers, rekey timers,
  rate-limited outbound queue
```

## 8. Failure handling

- **Rate limit.** A session sends at most 3 key-sharing frames in any 5000 ms
  window; extra frames wait in a queue and are flushed on ticks. This stays
  under the hub chat limit. On `chat_rate_limited` the last frame is put back
  at the front of the queue and retried after a backoff of 1000 ms doubling to
  8000 ms; the backoff resets after 10 s without a rate error.
- **Size limit.** Before sending, entries are packed into frames using
  `KEY_HEADER_BYTES = 69` and `entryByteLength = 61 + idBytes`. If the hub
  answers `chat_too_long` for a KEY with more than one entry, the session
  splits it in two and retries both parts. A single oversized entry is dropped
  with a `KeyTooLong` event.
- **Loss and reordering.** HELLO resends, the 4 s fallback, HELLO_REQUEST and
  rekeys cover lost frames. Duplicate KEY frames with the same version are
  ignored; duplicate HELLO answers are harmless.
- **Validation.** A KEY with a version not newer than the current one is
  ignored. Entries for other members are ignored. A HELLO or KEY from a member
  id not in the roster is ignored. The roster comes from the server's
  `members` frames and is an input to the state machine. The nonce replay
  guard applies to key-sharing frames and to chat decryption: a nonce already
  seen from that sender is dropped.
- **Bad proof.** A HELLO claiming a key version with a proof that does not
  verify is not accepted; the frame falls back to ordinary chat.
- **Memory hygiene.** On leave the membership private key, all room keys and
  the pending state are overwritten with zeros (`Buffer.fill(0)`). This is best
  effort: JavaScript gives no guarantee against engine copies or garbage
  collector moves, and the platform may have swapped memory. No key is logged.

## 9. Threat model

- **Passive operator.** The operator sees JSON chat frames with a nonce and
  ciphertext. The room key, ephemeral private keys and `kek` values never leave
  the clients. A passive operator reads nothing.
- **Actively malicious operator.** The operator can inject, drop, reorder or
  replay frames, and can stamp a fake `memberId`. It can pose as a member,
  announce a fresh public key and receive a KEY entry addressed to that fake
  member. Mitigations: compare the 6-digit safety code in person; use private
  mode, where the host sends keys only to members who prove possession of the
  link key. A member who does not have the link key cannot pass the proof.
- **No per-message forward secrecy.** The room key is one key per version. If a
  key is learned later, message frames from that version can be decrypted.
- **Removed member.** A kicked or removed member keeps every key it already
  received and can read old ciphertext. A rekey stops it from reading new
  messages.
- **Malicious member.** Any member can copy the room key and give it away.
  Key sharing cannot prevent this. A rekey limits the damage after the member
  is removed.
- **Safety code.** It is a 6-digit check against an active man in the middle.
  It is not a secret and must be compared in person.

## 10. What the server sees

- Member ids, display names, who is present, and host changes.
- Every key-sharing frame as an opaque encrypted-chat frame: sender, size,
  timing, the 12-byte nonce and the ciphertext bytes.
- Playback and queue state.
- It does not see the room key, the ephemeral private keys or the plaintext of
  HELLO, KEY or chat. It stores neither chat nor key-sharing data.

The hub does see that a key-sharing frame starts with the magic bytes. That
reveals that key sharing is in use, not the key.

## 11. Why the 6-character party code cannot be the key

The party code is only 6 characters from a 33-symbol alphabet, about
`33^6 ≈ 1.3 × 10^9` combinations, about 30 bits. The server generates it, sends
it to every member, stores it in room state and sees it in every REST request
and WebSocket path. A key derived from it gives the server the key and falls to
offline guessing in seconds. The room key must stay 32 random bytes that only
clients know.

## 12. Reference implementation

Files under `src/clientkit/keyshare/`:

- `crypto.ts` — base64url, P-256 ECDH, HKDF, HMAC, AES-GCM wrap/unwrap, proof,
  safety code, chat seal/open, nonce helpers, zeroing.
- `wire.ts` — encode and decode HELLO, KEY, HELLO_REQUEST and the chat carrier.
- `session.ts` — `KeyShareSession` state machine. Inputs: `start`, roster
  updates, received frames, timer ticks, server errors, private-mode changes,
  leave. Outputs: frames to send, key changes, events (`KeyNeeded`,
  `KeyReceived`, `SafetyCode`, `NoKey`, `KeyChanged`, `KeyRefused`,
  `KeyTooLong`).
- `index.ts` — public exports.

`docs/keyshare-test-vector.json` pins fixed private keys, messages, a wrapped
entry unwrap and negative cases. `test/keyshare.test.ts` checks the vectors,
in-process lifecycle simulations with a fake broadcast relay (rate limit,
loss, reordering) and an integration test over the real Node hub.
