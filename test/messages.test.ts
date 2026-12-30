import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";

import { startServer, type RunningServer } from "../src/adapters/node/server.js";
import { KeyShareSession, type Outputs } from "../src/clientkit/keyshare/index.js";
import {
  DEFAULT_MESSAGE_ENVELOPE_OPTIONS,
  MessageStore,
  decodeEnvelope,
  encodeDelete,
  encodeEdit,
  encodeReply,
  messageId,
  parseMessageId,
  type DecryptedMessageInput,
  type MessageEnvelopeOptions,
  type StoredMessage,
} from "../src/clientkit/messages/index.js";

// ---------------------------------------------------------------------------
// Test vectors

interface EncodeCase {
  name: string;
  input:
    | { kind: "reply"; to: string; text: string; snippet?: string }
    | { kind: "edit"; to: string; text: string; n: number }
    | { kind: "del"; to: string };
  options?: Partial<MessageEnvelopeOptions>;
  expectedPlaintext?: string;
  expectedError?: boolean;
}

interface ParseCase {
  name: string;
  plaintext: string;
  options?: Partial<MessageEnvelopeOptions>;
  expected: unknown;
}

interface StoreCase {
  name: string;
  initialClock?: number;
  steps: Array<{
    advanceMs: number;
    input: DecryptedMessageInput;
    expectedDiagnostics: string[];
  }>;
  expectedMessages: StoredMessage[];
}

interface Vector {
  constants: MessageEnvelopeOptions;
  ids: {
    sender: string;
    nonce: string;
    aliceId: string;
    bobSender: string;
    bobNonce: string;
    targetId: string;
    noDot: string;
  };
  encodeCases: EncodeCase[];
  parseCases: ParseCase[];
  storeCases: StoreCase[];
}

const vector = JSON.parse(
  readFileSync(new URL("../docs/message-envelope-test-vector.json", import.meta.url), "utf8"),
) as Vector;

class FakeClock {
  value: number;
  constructor(start = 0) {
    this.value = start;
  }
  now = (): number => this.value;
  advance(ms: number): void {
    this.value += ms;
  }
}

function nonceFor(n: number): string {
  const bytes = Buffer.alloc(12, 0);
  bytes.writeUInt32BE(n, 0);
  return bytes.toString("base64url");
}

describe("message envelope test vectors", () => {
  it("matches the fixed constants and id helpers", () => {
    expect(DEFAULT_MESSAGE_ENVELOPE_OPTIONS).toEqual(vector.constants);
    expect(messageId(vector.ids.sender, vector.ids.nonce)).toBe(vector.ids.aliceId);
    expect(parseMessageId(vector.ids.aliceId)).toEqual({
      senderMemberId: vector.ids.sender,
      nonce: vector.ids.nonce,
    });
    expect(parseMessageId(vector.ids.noDot)).toBeNull();
  });

  it("matches every encode case", () => {
    for (const testCase of vector.encodeCases) {
      const options = testCase.options ?? {};
      const call = () => {
        if (testCase.input.kind === "reply") {
          return encodeReply(
            {
              to: testCase.input.to,
              text: testCase.input.text,
              snippet: testCase.input.snippet,
            },
            options,
          );
        }
        if (testCase.input.kind === "edit") {
          return encodeEdit(
            { to: testCase.input.to, text: testCase.input.text, n: testCase.input.n },
            options,
          );
        }
        return encodeDelete(testCase.input.to, options);
      };
      if (testCase.expectedError) {
        expect(call, testCase.name).toThrow();
      } else {
        expect(call(), testCase.name).toBe(testCase.expectedPlaintext);
      }
    }
  });

  it("matches every parse case", () => {
    for (const testCase of vector.parseCases) {
      expect(
        decodeEnvelope(testCase.plaintext, testCase.options ?? {}),
        testCase.name,
      ).toEqual(testCase.expected);
    }
  });

  it("matches every store case", () => {
    for (const testCase of vector.storeCases) {
      const clock = new FakeClock(testCase.initialClock ?? 0);
      const store = new MessageStore({ now: clock.now });
      for (const step of testCase.steps) {
        clock.advance(step.advanceMs);
        const output = store.receive(step.input);
        expect(
          output.diagnostics.map((entry) => entry.code),
          `${testCase.name}: diagnostics`,
        ).toEqual(step.expectedDiagnostics);
      }
      expect(store.messages(), `${testCase.name}: messages`).toEqual(testCase.expectedMessages);
    }
  });
});

// ---------------------------------------------------------------------------
// Store simulations

function plain(plaintext: string, sender: string, nonce: string, atMs: number): DecryptedMessageInput {
  return { plaintext, sender, nonce, atMs };
}

describe("message store simulations", () => {
  it("keeps ordinary messages in arrival order and builds reply chains", () => {
    const clock = new FakeClock();
    const store = new MessageStore({ now: clock.now });
    const alice = "m_alice";
    const bob = "m_bob";

    const n1 = nonceFor(1);
    const first = store.receive(plain("First message", alice, n1, 0));
    expect(first.messages).toHaveLength(1);
    expect(first.messages[0]).toEqual({
      id: messageId(alice, n1),
      sender: alice,
      text: "First message",
      quote: null,
      edited: false,
      deleted: false,
    });

    const n2 = nonceFor(2);
    const replyText = encodeReply({
      to: messageId(alice, n1),
      text: "A reply",
      snippet: "First message",
    });
    const second = store.receive(plain(replyText, bob, n2, 1000));
    expect(second.messages).toHaveLength(2);
    expect(second.messages[1]).toEqual({
      id: messageId(bob, n2),
      sender: bob,
      text: "A reply",
      quote: { id: messageId(alice, n1), snippet: "First message" },
      edited: false,
      deleted: false,
    });

    const n3 = nonceFor(3);
    const nested = encodeReply({
      to: messageId(bob, n2),
      text: "A nested reply",
      snippet: "A reply",
    });
    const third = store.receive(plain(nested, alice, n3, 2000));
    expect(third.messages).toHaveLength(3);
    expect(third.messages[2].quote).toEqual({ id: messageId(bob, n2), snippet: "A reply" });
    expect(third.diagnostics).toEqual([]);
  });

  it("applies edits in order and ignores an edit with a lower counter", () => {
    const clock = new FakeClock();
    const store = new MessageStore({ now: clock.now });
    const alice = "m_alice";
    const target = messageId(alice, nonceFor(1));
    store.receive(plain("Draft", alice, nonceFor(1), 1000));

    const edit1 = encodeEdit({ to: target, text: "First fix", n: 1 });
    expect(store.receive(plain(edit1, alice, nonceFor(2), 2000)).diagnostics).toEqual([]);
    expect(store.messages()[0]).toMatchObject({ text: "First fix", edited: true });

    const edit2 = encodeEdit({ to: target, text: "Second fix", n: 2 });
    expect(store.receive(plain(edit2, alice, nonceFor(3), 3000)).diagnostics).toEqual([]);
    expect(store.messages()[0]).toMatchObject({ text: "Second fix", edited: true });

    const old = encodeEdit({ to: target, text: "Stale fix", n: 1 });
    const stale = store.receive(plain(old, alice, nonceFor(4), 4000));
    expect(stale.diagnostics.map((d) => d.code)).toEqual(["stale_edit_counter"]);
    expect(stale.messages[0]).toMatchObject({ text: "Second fix", edited: true });

    // Out of order: counter 2 first is accepted, then counter 1 is stale.
    const store2 = new MessageStore({ now: clock.now });
    const target2 = messageId(alice, nonceFor(10));
    store2.receive(plain("Draft", alice, nonceFor(10), 1000));
    const higher = encodeEdit({ to: target2, text: "Higher first", n: 2 });
    expect(store2.receive(plain(higher, alice, nonceFor(11), 2000)).diagnostics).toEqual([]);
    expect(store2.messages()[0]).toMatchObject({ text: "Higher first", edited: true });
    const lower = encodeEdit({ to: target2, text: "Lower later", n: 1 });
    const lowerResult = store2.receive(plain(lower, alice, nonceFor(12), 3000));
    expect(lowerResult.diagnostics.map((d) => d.code)).toEqual(["stale_edit_counter"]);
    expect(lowerResult.messages[0].text).toBe("Higher first");

    // A counter above 5 fails decode validation with a diagnostic.
    const tooHigh = `\u0001{"t":"edit","to":"${target}","x":"Bad","n":6}`;
    const bad = store.receive(plain(tooHigh, alice, nonceFor(5), 5000));
    expect(bad.diagnostics.map((d) => d.code)).toEqual(["invalid_counter"]);
    expect(store.messages()[0].text).toBe("Second fix");
  });

  it("deletes to a tombstone and still lets a reply quote it", () => {
    const clock = new FakeClock();
    const store = new MessageStore({ now: clock.now });
    const alice = "m_alice";
    const bob = "m_bob";
    const target = messageId(alice, nonceFor(1));
    store.receive(plain("Original text", alice, nonceFor(1), 1000));

    const del = encodeDelete(target);
    const deleted = store.receive(plain(del, alice, nonceFor(2), 2000));
    expect(deleted.diagnostics).toEqual([]);
    expect(deleted.messages).toEqual([
      {
        id: target,
        sender: alice,
        text: "",
        quote: null,
        edited: false,
        deleted: true,
      },
    ]);

    const replyToDeleted = encodeReply({
      to: target,
      text: "Still replying",
      snippet: "Original text",
    });
    const reply = store.receive(plain(replyToDeleted, bob, nonceFor(3), 3000));
    expect(reply.diagnostics).toEqual([]);
    expect(reply.messages[0].deleted).toBe(true);
    expect(reply.messages[1]).toMatchObject({
      id: messageId(bob, nonceFor(3)),
      sender: bob,
      text: "Still replying",
      quote: { id: target, snippet: "Original text" },
      edited: false,
      deleted: false,
    });

    // A reply to an unknown target still shows its own snippet.
    const unknownTarget = messageId("m_ghost", nonceFor(99));
    const replyToUnknown = encodeReply({
      to: unknownTarget,
      text: "To nobody",
      snippet: "Ghost snippet",
    });
    const unknownReply = store.receive(plain(replyToUnknown, bob, nonceFor(4), 4000));
    expect(unknownReply.diagnostics).toEqual([]);
    expect(unknownReply.messages[2].quote).toEqual({
      id: unknownTarget,
      snippet: "Ghost snippet",
    });

    // Editing a deleted target is ignored.
    const editDeleted = encodeEdit({ to: target, text: "Bring it back", n: 1 });
    const editResult = store.receive(plain(editDeleted, alice, nonceFor(5), 5000));
    expect(editResult.diagnostics.map((d) => d.code)).toEqual(["target_deleted"]);
    expect(editResult.messages[0].deleted).toBe(true);
    expect(editResult.messages[0].text).toBe("");
  });

  it("ignores an edit for a late joiner and expires pending items after 10 s", () => {
    const clock = new FakeClock(5000);
    const store = new MessageStore({ now: clock.now });
    const bob = "m_bob";
    const target = messageId(bob, nonceFor(1));
    const edit = encodeEdit({ to: target, text: "Unseen edit", n: 1 });

    const arrived = store.receive(plain(edit, bob, nonceFor(2), 5000));
    expect(arrived.diagnostics).toEqual([]);
    expect(arrived.messages).toEqual([]);

    // Exact 10 s boundary: still pending, no diagnostic yet.
    clock.advance(10000);
    expect(store.tick().diagnostics).toEqual([]);
    // One millisecond later the pending edit expires.
    clock.advance(1);
    const expired = store.tick();
    expect(expired.diagnostics.map((d) => d.code)).toEqual(["pending_expired"]);
    expect(expired.messages).toEqual([]);

    // A target that arrives after expiry is shown unchanged.
    const original = store.receive(plain("Never edited", bob, nonceFor(1), 5000));
    expect(original.messages).toEqual([
      {
        id: target,
        sender: bob,
        text: "Never edited",
        quote: null,
        edited: false,
        deleted: false,
      },
    ]);
  });

  it("accepts a pending delete that arrives within 10 s before its target", () => {
    const clock = new FakeClock(1000);
    const store = new MessageStore({ now: clock.now });
    const alice = "m_alice";
    const target = messageId(alice, nonceFor(1));
    const del = encodeDelete(target);
    expect(store.receive(plain(del, alice, nonceFor(2), 1000)).diagnostics).toEqual([]);
    clock.advance(10000);
    const targetResult = store.receive(plain("Deleted soon after", alice, nonceFor(1), 1000));
    expect(targetResult.diagnostics).toEqual([]);
    expect(targetResult.messages[0]).toMatchObject({ deleted: true, text: "", quote: null });
  });

  it("drops duplicate frames without adding messages again", () => {
    const clock = new FakeClock();
    const store = new MessageStore({ now: clock.now });
    const alice = "m_alice";
    const message = plain("Once", alice, nonceFor(1), 1000);
    expect(store.receive(message).diagnostics).toEqual([]);
    const duplicate = store.receive(message);
    expect(duplicate.diagnostics.map((d) => d.code)).toEqual(["duplicate_frame"]);
    expect(duplicate.messages).toHaveLength(1);

    const target = messageId(alice, nonceFor(1));
    const edit = plain(encodeEdit({ to: target, text: "Edited", n: 1 }), alice, nonceFor(2), 2000);
    expect(store.receive(edit).diagnostics).toEqual([]);
    const editAgain = store.receive(edit);
    expect(editAgain.diagnostics.map((d) => d.code)).toEqual(["duplicate_frame"]);
    expect(editAgain.messages[0]).toMatchObject({ text: "Edited", edited: true });
  });

  it("rejects forged senders and enforces the edit and delete windows", () => {
    const clock = new FakeClock();
    const store = new MessageStore({ now: clock.now });
    const alice = "m_alice";
    const bob = "m_bob";
    const target = messageId(alice, nonceFor(1));
    store.receive(plain("Alice's message", alice, nonceFor(1), 1000));

    // Bob cannot edit Alice's message even though he holds the room key.
    const forged = encodeEdit({ to: target, text: "Forged", n: 1 });
    const forgedResult = store.receive(plain(forged, bob, nonceFor(2), 2000));
    expect(forgedResult.diagnostics.map((d) => d.code)).toEqual(["forged_sender"]);
    expect(forgedResult.messages[0].text).toBe("Alice's message");

    // Bob cannot point an edit at a synthetic id that starts with his own id
    // unless the stored target sender also matches (there is no target here).
    const otherId = messageId(alice, nonceFor(50));
    const forgedAhead = encodeEdit({ to: otherId, text: "Too soon", n: 1 });
    const forgedAheadResult = store.receive(plain(forgedAhead, bob, nonceFor(3), 2000));
    expect(forgedAheadResult.diagnostics.map((d) => d.code)).toEqual(["forged_sender"]);

    // Edit exactly at 15 minutes is accepted.
    const atBoundary = encodeEdit({ to: target, text: "At boundary", n: 1 });
    const accepted = store.receive(
      plain(atBoundary, alice, nonceFor(4), 1000 + vector.constants.editWindowMs),
    );
    expect(accepted.diagnostics).toEqual([]);
    expect(accepted.messages[0]).toMatchObject({ text: "At boundary", edited: true });

    // One millisecond over the 15 minute window is rejected.
    const otherTarget = messageId(alice, nonceFor(10));
    store.receive(plain("Second message", alice, nonceFor(10), 1000));
    const tooLate = encodeEdit({ to: otherTarget, text: "Too late", n: 1 });
    const lateResult = store.receive(
      plain(tooLate, alice, nonceFor(11), 1000 + vector.constants.editWindowMs + 1),
    );
    expect(lateResult.diagnostics.map((d) => d.code)).toEqual(["out_of_window"]);
    expect(lateResult.messages[1].text).toBe("Second message");

    // Delete exactly at 60 minutes is accepted.
    const deleteTarget = messageId(bob, nonceFor(20));
    store.receive(plain("Bob's message", bob, nonceFor(20), 1000));
    const atDeleteBoundary = encodeDelete(deleteTarget);
    const deleted = store.receive(
      plain(atDeleteBoundary, bob, nonceFor(21), 1000 + vector.constants.deleteWindowMs),
    );
    expect(deleted.diagnostics).toEqual([]);
    expect(deleted.messages[2]).toMatchObject({ deleted: true, text: "" });

    // One millisecond over the 60 minute delete window is rejected.
    const lateTarget = messageId(bob, nonceFor(30));
    store.receive(plain("Bob's second message", bob, nonceFor(30), 1000));
    const tooLateDelete = encodeDelete(lateTarget);
    const deleteLate = store.receive(
      plain(tooLateDelete, bob, nonceFor(31), 1000 + vector.constants.deleteWindowMs + 1),
    );
    expect(deleteLate.diagnostics.map((d) => d.code)).toEqual(["out_of_window"]);
    expect(deleteLate.messages[3]).toMatchObject({ deleted: false, text: "Bob's second message" });
  });
});

// ---------------------------------------------------------------------------
// Integration test against the real Node hub

interface HubConn {
  ws: WebSocket;
  frames: Record<string, unknown>[];
  closed: Promise<number>;
  close(): void;
}

function connectHub(url: string, token: string): Promise<HubConn> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
    const frames: Record<string, unknown>[] = [];
    ws.on("message", (data) => {
      frames.push(JSON.parse(data.toString()) as Record<string, unknown>);
    });
    ws.on("error", reject);
    ws.on("close", () => {
      /* closed */
    });
    const closed = new Promise<number>((done) => ws.on("close", (code) => done(code)));
    ws.on("open", () => {
      resolve({ ws, frames, closed, close: () => ws.close() });
    });
  });
}

async function waitFor<T>(check: () => T | null | undefined | false, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("message envelope over the real Node hub", () => {
  let server: RunningServer;
  let base: string;
  let wsBase: string;

  beforeAll(async () => {
    server = await startServer({
      env: {},
      port: 0,
      host: "127.0.0.1",
      log: () => {},
      config: {
        create_rate_per_minute: 0,
        state_heartbeat_ms: 60000,
        chat_rate_count: 100,
        disconnect_grace_ms: 60000,
      },
    });
    base = `http://127.0.0.1:${server.port}`;
    wsBase = `ws://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    await server.close();
  });

  it("relays reply, edit and delete envelopes unchanged and applies them for all three members", async () => {
    const createRes = await fetch(`${base}/api/parties`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "u_me_host", deviceId: "d_me_host", displayName: "Host" }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      code: string;
      token: string;
      you: { memberId: string };
    };

    const joinRes = async (name: string) => {
      const res = await fetch(`${base}/api/parties/${created.code}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: `u_${name}`, deviceId: `d_${name}`, displayName: name }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { token: string; you: { memberId: string } };
    };
    const second = await joinRes("me_second");
    const third = await joinRes("me_third");

    const conns: Record<string, HubConn> = {
      host: await connectHub(`${wsBase}/ws/parties/${created.code}`, created.token),
      second: await connectHub(`${wsBase}/ws/parties/${created.code}`, second.token),
      third: await connectHub(`${wsBase}/ws/parties/${created.code}`, third.token),
    };
    const memberIds = {
      host: created.you.memberId,
      second: second.you.memberId,
      third: third.you.memberId,
    };
    const allKeys = ["host", "second", "third"] as const;

    await waitFor(
      () => Object.values(conns).every((c) => c.frames.some((f) => f.type === "welcome")),
      3000,
    );

    const now = () => Date.now();
    const random = (length: number) => randomBytes(length);
    const sessions: Record<string, KeyShareSession> = {
      host: new KeyShareSession({
        partyCode: created.code,
        memberId: memberIds.host,
        now,
        random,
        createKey: true,
      }),
      second: new KeyShareSession({
        partyCode: created.code,
        memberId: memberIds.second,
        now,
        random,
      }),
      third: new KeyShareSession({
        partyCode: created.code,
        memberId: memberIds.third,
        now,
        random,
      }),
    };
    const stores: Record<string, MessageStore> = {
      host: new MessageStore({ now }),
      second: new MessageStore({ now }),
      third: new MessageStore({ now }),
    };
    const clients = allKeys.map((key) => ({
      key,
      conn: conns[key],
      session: sessions[key],
      store: stores[key],
      cursor: 0,
      sent: new Map<string, string>(),
    }));

    const chatLog: Array<{
      to: string;
      from: string;
      nonce: string;
      ct: string;
      plaintext: string;
    }> = [];
    const sentChatFrames: Array<{ from: string; nonce: string; ct: string }> = [];
    const errorFrames: Record<string, unknown>[] = [];

    const sendOutputs = (key: string, outputs: Outputs) => {
      for (const frame of outputs.frames) {
        conns[key].ws.send(
          JSON.stringify({ type: "chat", enc: 1, nonce: frame.nonce, ct: frame.ct }),
        );
      }
    };

    const rosterFor = (key: string): Array<{ memberId: string; isHost: boolean }> => {
      const id = memberIds[key as keyof typeof memberIds];
      const ids =
        key === "host"
          ? [id]
          : key === "second"
            ? [memberIds.host, id]
            : [memberIds.host, memberIds.second, id];
      return ids.map((memberId) => ({ memberId, isHost: memberId === memberIds.host }));
    };

    for (const client of clients) {
      const outputs = client.session.start(rosterFor(client.key));
      sendOutputs(client.key, outputs);
    }

    const timer = setInterval(() => {
      for (const client of clients) {
        const ownId = memberIds[client.key as keyof typeof memberIds];
        while (client.cursor < client.conn.frames.length) {
          const frame = client.conn.frames[client.cursor];
          client.cursor += 1;
          if (frame.type === "members" && Array.isArray(frame.members)) {
            const roster = (frame.members as Array<{ memberId: string; isHost: boolean }>).map(
              (m) => ({ memberId: m.memberId, isHost: m.isHost }),
            );
            sendOutputs(client.key, client.session.updateRoster(roster));
          } else if (frame.type === "error") {
            errorFrames.push(frame);
          } else if (frame.type === "chat" && frame.enc === 1) {
            const nonce = frame.nonce as string;
            const ct = frame.ct as string;
            const from = frame.memberId as string;
            const atMs = frame.atMs as number;
            if (from === ownId) {
              const ownPlaintext = client.sent.get(nonce);
              if (ownPlaintext !== undefined) {
                client.store.receive({ plaintext: ownPlaintext, sender: from, nonce, atMs });
                chatLog.push({ to: ownId, from, nonce, ct, plaintext: ownPlaintext });
              }
            } else {
              const result = client.session.receiveFrame(from, nonce, ct);
              if (result.handled) {
                sendOutputs(client.key, result.outputs);
              } else {
                const plaintext = client.session.decryptChat(from, nonce, ct);
                if (plaintext !== null) {
                  client.store.receive({ plaintext, sender: from, nonce, atMs });
                  chatLog.push({ to: ownId, from, nonce, ct, plaintext });
                }
              }
            }
          }
        }
        sendOutputs(client.key, client.session.tick());
      }
    }, 25);

    const sendEncrypted = async (key: string, plaintext: string) => {
      const client = clients.find((entry) => entry.key === key)!;
      const request = client.session.encryptChat(plaintext);
      await waitFor(() => {
        sendOutputs(key, client.session.tick());
        return request.release();
      }, 8000);
      client.sent.set(request.nonce, plaintext);
      sentChatFrames.push({ from: memberIds[key as keyof typeof memberIds], nonce: request.nonce, ct: request.ct });
      client.conn.ws.send(
        JSON.stringify({ type: "chat", enc: 1, nonce: request.nonce, ct: request.ct }),
      );
      return request;
    };

    try {
      await waitFor(
        () => sessions.host.holdsKey() && sessions.second.holdsKey() && sessions.third.holdsKey(),
        6000,
      );
      expect(sessions.second.currentSafetyCode()?.code).toBe(
        sessions.host.currentSafetyCode()?.code,
      );
      expect(sessions.third.currentSafetyCode()?.code).toBe(
        sessions.host.currentSafetyCode()?.code,
      );

      // 1. Ordinary encrypted message.
      const original = await sendEncrypted("host", "Dinner at eight?");
      const originalId = messageId(memberIds.host, original.nonce);
      await waitFor(
        () =>
          allKeys.every((key) =>
            stores[key]
              .messages()
              .some(
                (m) =>
                  m.id === originalId &&
                  m.sender === memberIds.host &&
                  m.text === "Dinner at eight?" &&
                  !m.edited &&
                  !m.deleted,
              ),
          ),
        5000,
      );

      // 2. Reply envelope.
      const replyPlaintext = encodeReply({
        to: originalId,
        text: "I am in!",
        snippet: "Dinner at eight?",
      });
      const reply = await sendEncrypted("second", replyPlaintext);
      const replyId = messageId(memberIds.second, reply.nonce);
      await waitFor(
        () =>
          allKeys.every((key) =>
            stores[key]
              .messages()
              .some(
                (m) =>
                  m.id === replyId &&
                  m.sender === memberIds.second &&
                  m.text === "I am in!" &&
                  m.quote?.id === originalId &&
                  m.quote.snippet === "Dinner at eight?" &&
                  !m.deleted,
              ),
          ),
        5000,
      );

      // 3. Edit envelope for the original message.
      const editPlaintext = encodeEdit({ to: originalId, text: "Dinner at nine!", n: 1 });
      const edit = await sendEncrypted("host", editPlaintext);
      await waitFor(
        () =>
          allKeys.every((key) => {
            const list = stores[key].messages();
            const orig = list.find((m) => m.id === originalId);
            const rep = list.find((m) => m.id === replyId);
            return (
              orig?.text === "Dinner at nine!" &&
              orig.edited === true &&
              orig.deleted === false &&
              rep?.text === "I am in!" &&
              rep.quote?.snippet === "Dinner at eight?"
            );
          }),
        5000,
      );

      // 4. Delete envelope for the reply; the original edit stays.
      const deletePlaintext = encodeDelete(replyId);
      const del = await sendEncrypted("second", deletePlaintext);
      await waitFor(
        () =>
          allKeys.every((key) => {
            const list = stores[key].messages();
            const orig = list.find((m) => m.id === originalId);
            const rep = list.find((m) => m.id === replyId);
            return (
              rep?.deleted === true &&
              rep.text === "" &&
              rep.quote === null &&
              orig?.text === "Dinner at nine!" &&
              orig.edited === true &&
              orig.deleted === false
            );
          }),
        5000,
      );

      // Give the hub a moment to echo every frame.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(errorFrames).toEqual([]);
      for (const key of allKeys) expect(stores[key].diagnostics()).toEqual([]);

      // Every encrypted chat frame, including envelopes, reached all members unchanged.
      const sent = [
        { from: memberIds.host, nonce: original.nonce, ct: original.ct },
        { from: memberIds.second, nonce: reply.nonce, ct: reply.ct },
        { from: memberIds.host, nonce: edit.nonce, ct: edit.ct },
        { from: memberIds.second, nonce: del.nonce, ct: del.ct },
      ];
      expect(sentChatFrames).toEqual(expect.arrayContaining(sent));
      for (const frame of sent) {
        for (const to of Object.values(memberIds)) {
          const match = chatLog.find(
            (entry) =>
              entry.to === to &&
              entry.from === frame.from &&
              entry.nonce === frame.nonce &&
              entry.ct === frame.ct,
          );
          expect(match, `frame ${frame.nonce} should reach ${to} unchanged`).toBeDefined();
        }
      }

      // The hub stored no chat frames or envelopes in the snapshot.
      const snapshotRes = await fetch(`${base}/api/parties/${created.code}`, {
        headers: { Authorization: `Bearer ${created.token}` },
      });
      expect(snapshotRes.status).toBe(200);
      const snapshotText = await snapshotRes.text();
      for (const frame of sent) expect(snapshotText).not.toContain(frame.ct);
    } finally {
      clearInterval(timer);
      for (const client of clients) client.session.leave();
      for (const conn of Object.values(conns)) conn.close();
      await Promise.all(Object.values(conns).map((c) => c.closed));
    }
  }, 30000);
});
