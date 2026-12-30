# Message envelope for replies, edits and deletes in encrypted rooms

Status: specification and deterministic reference implementation. The
encrypted chat frame and its encryption of `docs/PROTOCOL.md` §13 do not
change. The hub needs no change and keeps no state.

This feature applies to encrypted chat only. Plain chat frames carry no
message ids, so replies, edits and deletes are not defined for plain rooms.

## 1. Message id

Every encrypted chat frame has a 12-byte nonce chosen by the sender. The message
id is:

```text
<sender member id>.<nonce as unpadded base64url>
```

- The server stamps `memberId` on every relayed frame, and every member receives
  the same nonce. The sender learns its id from the server's echo.
- Member ids are unique in a party. A sender must not reuse a nonce; the replay
  guard drops a nonce already seen from that sender. So an id identifies one
  message in the party.
- Ids exist only for messages that were not key-sharing frames. A key-sharing
  carrier frame has the magic nonce prefix and its plaintext is binary, not an
  envelope.
- The last dot separates the two parts because base64url contains no dot. An id
  with no dot, or with an empty part or a non-base64url nonce part, is invalid.

## 2. Plaintext envelope

Ordinary messages stay exactly as today: the decrypted plaintext is plain UTF-8
text. A reply, edit or delete plaintext starts with the single control character
`U+0001` followed by compact JSON in UTF-8:

```text
U+0001 {"t":"...",...}
```

A receiver checks the first character. `U+0001` means envelope; anything else is
an ordinary message. Ordinary chat text can never start with `U+0001`, because
the chat text cleaner removes control characters. Clients must keep that
guarantee for encrypted ordinary text too.

### Reply

```json
{"t":"reply","to":"<id>","q":"<snippet>","x":"<text>"}
```

- `to`: target message id.
- `q` (optional): the first 80 code points of the quoted text. It is trimmed
  and cut to 80 code points by the encoder. It is dropped first when the
  envelope would exceed the size limit. It is empty when the quoted message was
  deleted (a tombstone has no text).
- `x`: reply body, 1 to 300 code points after trimming.

### Edit

```json
{"t":"edit","to":"<id>","x":"<new text>","n":1}
```

- `to`: target message id.
- `x`: new text, 1 to 300 code points after trimming.
- `n`: edit counter, an integer 1 to 5. It must be greater than the last
  accepted counter for that target.

### Delete

```json
{"t":"del","to":"<id>"}
```

A delete replaces the message with a tombstone: the id is kept, `text` becomes
empty, `quote` becomes null and `deleted` is true. A reply can still point at
the id; its own `q` snippet is shown.

### Forward compatibility and invalid input

- Unknown keys inside an envelope are ignored.
- An unknown `t` value is ignored (consume the envelope, show nothing).
- Malformed JSON, an id without a dot, text outside 1..300 code points, a
  snippet over 80 code points, a counter outside 1..5, a wrong field type or a
  plaintext over the ciphertext limit is shown to nobody and ignored. The store
  counts it as a diagnostic event.
- Code point counting follows Unicode code points (for example one emoji is one
  code point, even when it takes four UTF-8 bytes).

## 3. Limits

The ciphertext of an encrypted frame is at most `chat_e2ee_max_bytes` (default
1280), including the 16-byte AES-GCM tag. So the full UTF-8 plaintext is at most
1264 bytes by default.

The full plaintext of a reply must fit that limit:

1. Build the reply with its snippet.
2. If it is too long, drop `q` and build it again.
3. If it is still too long, reject it with an error at the sender.

The same limit applies to edits: an edit that does not fit is rejected with an
error. A reply or edit with more than 300 code points is rejected before size
checking. Deletes are tiny and always fit under normal limits.

Every timing and size value is a field of one options object
(`MessageEnvelopeOptions`, with `DEFAULT_MESSAGE_ENVELOPE_OPTIONS`):

| Constant | Default | Meaning |
|---|---|---|
| `maxTextCodePoints` | 300 | longest `x`, in Unicode code points |
| `maxSnippetCodePoints` | 80 | longest `q`, in Unicode code points |
| `maxEditCount` | 5 | highest edit counter `n` |
| `editWindowMs` | 900000 | 15 minutes; edit accepted when `atMs - target.atMs <=` this |
| `deleteWindowMs` | 3600000 | 60 minutes; delete accepted when `atMs - target.atMs <=` this |
| `pendingWindowMs` | 10000 | 10 seconds to wait for an unknown target |
| `maxCiphertextBytes` | 1280 | `chat_e2ee_max_bytes`, tag included |
| `tagBytes` | 16 | AES-GCM tag length inside the ciphertext limit |

## 4. Receiver rules

Inputs to the store are decrypted plaintexts with the server-stamped sender
member id, the frame nonce and the server-stamped `atMs`. Outputs are the list
of visible messages (fields `id`, `sender`, `text`, `quote {id, snippet}`,
`edited`, `deleted`), the new diagnostics, and the accumulated diagnostics.

- **Ordinary message:** add a message with `id = <sender>.<nonce>`, text as
  decrypted, `quote = null`, `edited = false`, `deleted = false`.
- **Reply:** add a message with `quote = {id: to, snippet: q ?? ""}`. A reply
  to an unknown or deleted target still shows its own `q` snippet.
- **Edit and delete sender binding:** accepted only if the server-stamped sender
  of the envelope equals the sender part of the target id AND equals the stored
  sender of the target message. Otherwise the action is ignored with a
  `forged_sender` diagnostic.
- **Edit counter:** `n` must be greater than the last accepted `n` for that
  target and at most 5. A lower or equal counter is ignored with
  `stale_edit_counter`. Out-of-order edits follow this rule: a higher `n`
  accepted first makes a later lower `n` stale.
- **Edit window:** accepted only if `envelope.atMs - target.atMs` is at most 15
  minutes. Otherwise ignored with `out_of_window`.
- **Delete window:** accepted only if `envelope.atMs - target.atMs` is at most
  60 minutes. Otherwise ignored with `out_of_window`.
- **Deleted target:** an edit to a deleted target is ignored with
  `target_deleted`. The tombstone stays.
- **Unknown target:** an edit or delete for a target not in the store is kept
  pending for 10 seconds when the sender matches the sender part of the target
  id. If the target arrives within that time (measured by the injected clock),
  the pending action is applied with the same sender, counter and window rules.
  If it does not arrive, the pending action expires with a `pending_expired`
  diagnostic and is not applied when the target arrives later.
- **Duplicates:** the session replay guard on nonces already drops duplicate
  frames. The store also drops a repeated `<sender>.<nonce>` with a
  `duplicate_frame` diagnostic.
- **Counters and windows** use the server's `atMs` values, not the local clock.
  The injected clock is used only for pending expiry.

## 5. Store state machine

`MessageStore` is pure and deterministic. It takes `now` and option overrides in
its constructor, `receive(input)` for each decrypted plaintext, `tick()` for
pending expiry, and exposes `messages()` and `diagnostics()` snapshots. It never
logs keys or message text. Diagnostics are small records with a code, the
envelope sender and nonce, and an optional target id.

Diagnostic codes: `malformed_json`, `unknown_type`, `invalid_id`,
`invalid_text`, `invalid_snippet`, `invalid_counter`, `too_long`,
`duplicate_frame`, `forged_sender`, `out_of_window`, `stale_edit_counter`,
`target_deleted`, `pending_expired`.

Edits and deletes are ordinary encrypted frames when sent. They count against
the shared outgoing chat budget like any other message (see
`docs/KEY_SHARING.md` §9).

## 6. Mixed-version compatibility

Older clients do not know envelopes. They decrypt the plaintext and show it as
ordinary text with the leading control character removed; the remaining compact
JSON is visible as a text row. They do not apply the reply, edit or delete.
Newer clients ignore unknown keys and unknown `t` values, so a newer envelope
type does not break them.

This only matters in rooms that mix client versions. To avoid the text row in
such rooms, send replies, edits and deletes only when all members are known to
support envelopes.

## 7. Threat model and limits

- **Only the original sender can edit or delete.** The sender member id is
  bound by the AES-GCM associated data (`lh1|partyCode|senderMemberId`) and is
  stamped by the server. The receiver also checks that the envelope sender
  equals the sender part of the target id and the stored sender of the target.
  A different member, even one with the room key, gets `forged_sender`.
- **An edit reaches only members connected at that moment.** Nothing is stored:
  the hub has no chat history. An offline member keeps the old text it already
  saw; when it reconnects, the original frame is not replayed.
- **Late joiners never see edited or deleted originals.** They receive only
  messages sent after they connect. An edit or delete for a target they never
  saw stays pending for 10 seconds and then expires.
- **A member who copied a message can keep it.** Editing or deleting cannot
  remove text from another member's device, logs or screenshots.
- **The server can drop or reorder envelopes.** A dropped edit leaves the old
  text. A reordered edit is handled by the edit counter and the pending window.
  The server cannot forge an accepted edit as another sender without breaking
  the sender binding above.
- **No new server state.** The hub still relays opaque ciphertext and stores
  neither messages nor envelopes. It can still see timing and size.

## 8. Reference implementation and vectors

Under `src/clientkit/messages/`:

- `id.ts` — `messageId`, `parseMessageId`, `isValidMessageId`.
- `envelope.ts` — `ENVELOPE_PREFIX`, `MessageEnvelopeOptions`,
  `DEFAULT_MESSAGE_ENVELOPE_OPTIONS`, `encodeReply`, `encodeEdit`,
  `encodeDelete`, `decodeEnvelope`, code point helpers.
- `store.ts` — `MessageStore` with the receiver rules, pending items, windows
  and diagnostics.
- `index.ts` — public exports.

`docs/message-envelope-test-vector.json` pins fixed plaintexts (reply with and
without snippet, edit, delete, maximum lengths, emoji code point counting,
malformed JSON, invalid ids, unknown type, unknown keys, wrong-sender edit,
out-of-window edit, non-increasing counter, and a pending edit before its
target). `test/messages.test.ts` checks the vectors, store simulations with a
fake clock, and an integration test over the real Node hub with three members
and key sharing.
