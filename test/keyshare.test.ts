import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";

import { startServer, type RunningServer } from "../src/adapters/node/server.js";
import {
  b64urlDecode,
  b64urlEncode,
  decodeMessage,
  encodeHello,
  encodeKey,
  formatSafetyCode,
  generateChatNonce,
  generateKeyShareNonce,
  keyPairFromPrivate,
  parseCarrier,
  roomKeyProof,
  safetyCodeNumber,
  sealChat,
  unwrapRoomKey,
  verifyRoomKeyProof,
  wrapRoomKey,
  KEY_SHARE_MAGIC,
  KeyShareSession,
  type KeyShareEvent,
  type KeyShareMessage,
  type KeyShareOptions,
  type Outputs,
} from "../src/clientkit/keyshare/index.js";

const PARTY_CODE = "ABC123";
const TEST_KEY = Buffer.from(
  "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
  "base64url",
);

// ---------------------------------------------------------------------------
// Test vector

interface Vector {
  partyCode: string;
  members: Record<string, { memberId: string; privateKey: string; publicKey: string }>;
  roomKey: string;
  safety: { keyVersion: number; expectedDigits: number; expectedCode: string };
  helloWithProof: {
    memberId: string;
    privateKey: string;
    publicKey: string;
    keyVersion: number;
    expectedProof: string;
    expectedMessage: string;
  };
  helloWithoutProof: {
    memberId: string;
    privateKey: string;
    publicKey: string;
    expectedMessage: string;
    expectedZeroProofMessage: string;
  };
  keyFrame: {
    keyVersion: number;
    roomKey: string;
    distributorMemberId: string;
    ephemeralPrivateKey: string;
    ephemeralPublicKey: string;
    entries: Array<{
      recipientMemberId: string;
      recipientPublicKey: string;
      recipientPrivateKey: string;
      nonce: string;
      expectedWrapped: string;
    }>;
    expectedMessage: string;
    unwrap: {
      entryIndex: number;
      recipientMemberId: string;
      recipientPrivateKey: string;
      distributorPublicKey: string;
      expectedRoomKey: string | null;
    };
  };
  negative: {
    tamperedEntry: {
      entryIndex: number;
      recipientMemberId: string;
      recipientPrivateKey: string;
      tamperedWrapped: string;
      expectedRoomKey: string | null;
    };
    wrongRecipient: {
      entryIndex: number;
      recipientMemberId: string;
      recipientPrivateKey: string;
      expectedRoomKey: string | null;
    };
    wrongPartyCode: {
      partyCode: string;
      entryIndex: number;
      recipientMemberId: string;
      recipientPrivateKey: string;
      expectedRoomKey: string | null;
    };
    versionDowngrade: { currentVersion: number; incomingVersion: number; accepted: boolean };
    badProof: {
      memberId: string;
      privateKey: string;
      publicKey: string;
      keyVersion: number;
      tamperedProof: string;
      wrongRoomKey: string;
      expectedVerified: boolean;
    };
  };
}

const vector = JSON.parse(
  readFileSync(new URL("../docs/keyshare-test-vector.json", import.meta.url), "utf8"),
) as Vector;

describe("keyshare test vectors", () => {
  it("reproduces a HELLO with a valid proof", () => {
    const h = vector.helloWithProof;
    const pair = keyPairFromPrivate(Buffer.from(h.privateKey, "hex"));
    expect(b64urlEncode(pair.publicKey)).toBe(h.publicKey);
    const proof = roomKeyProof(
      Buffer.from(vector.roomKey, "base64url"),
      vector.partyCode,
      h.memberId,
      pair.publicKey,
    );
    expect(b64urlEncode(proof)).toBe(h.expectedProof);
    const message = encodeHello({
      publicKey: pair.publicKey,
      keyVersion: h.keyVersion,
      proof,
    });
    expect(b64urlEncode(message)).toBe(h.expectedMessage);
    const decoded = decodeMessage(message);
    expect(decoded).not.toBeNull();
    expect(decoded?.type).toBe("hello");
    if (decoded?.type === "hello") {
      expect(decoded.keyVersion).toBe(h.keyVersion);
      expect(b64urlEncode(decoded.proof)).toBe(h.expectedProof);
      expect(b64urlEncode(decoded.publicKey)).toBe(h.publicKey);
    }
  });

  it("reproduces a HELLO without a proof", () => {
    const h = vector.helloWithoutProof;
    const pair = keyPairFromPrivate(Buffer.from(h.privateKey, "hex"));
    const message = encodeHello({
      publicKey: pair.publicKey,
      keyVersion: 0,
      proof: Buffer.alloc(32),
    });
    expect(b64urlEncode(message)).toBe(h.expectedMessage);
    expect(message).toHaveLength(100);
    const zeroProof = encodeHello({
      publicKey: Buffer.from(vector.members.host.publicKey, "base64url"),
      keyVersion: 0,
      proof: Buffer.alloc(32),
    });
    expect(b64urlEncode(zeroProof)).toBe(h.expectedZeroProofMessage);

    const bad = Buffer.from(message);
    bad[68] = 1; // non-zero proof with key version 0
    expect(decodeMessage(bad)).toBeNull();
  });

  it("reproduces a KEY frame with three entries and unwraps one entry", () => {
    const k = vector.keyFrame;
    const roomKey = Buffer.from(k.roomKey, "base64url");
    const ephemeralPrivate = Buffer.from(k.ephemeralPrivateKey, "hex");
    const ephemeralPair = keyPairFromPrivate(ephemeralPrivate);
    expect(b64urlEncode(ephemeralPair.publicKey)).toBe(k.ephemeralPublicKey);
    const entries = k.entries.map((entry) => {
      const wrapped = wrapRoomKey({
        roomKey,
        keyVersion: k.keyVersion,
        partyCode: vector.partyCode,
        distributorMemberId: k.distributorMemberId,
        recipientMemberId: entry.recipientMemberId,
        distributorEphemeralPrivateKey: ephemeralPrivate,
        recipientPublicKey: Buffer.from(entry.recipientPublicKey, "base64url"),
        nonce: Buffer.from(entry.nonce, "base64url"),
      });
      expect(b64urlEncode(wrapped)).toBe(entry.expectedWrapped);
      return {
        recipientMemberId: entry.recipientMemberId,
        nonce: Buffer.from(entry.nonce, "base64url"),
        wrapped,
      };
    });
    const message = encodeKey({
      type: "key",
      keyVersion: k.keyVersion,
      distributorPublicKey: ephemeralPair.publicKey,
      entries,
    });
    expect(b64urlEncode(message)).toBe(k.expectedMessage);
    const decoded = decodeMessage(message);
    expect(decoded?.type).toBe("key");
    if (decoded?.type === "key") {
      expect(decoded.entries.map((e) => e.recipientMemberId)).toEqual(
        k.entries.map((e) => e.recipientMemberId),
      );
      expect(decoded.entries).toHaveLength(3);
    }

    const u = k.unwrap;
    expect(u.expectedRoomKey).not.toBeNull();
    const unwrapped = unwrapRoomKey({
      wrapped: entries[u.entryIndex].wrapped,
      nonce: entries[u.entryIndex].nonce,
      keyVersion: k.keyVersion,
      partyCode: vector.partyCode,
      distributorMemberId: k.distributorMemberId,
      recipientMemberId: u.recipientMemberId,
      recipientPrivateKey: Buffer.from(u.recipientPrivateKey, "hex"),
      distributorPublicKey: Buffer.from(u.distributorPublicKey, "base64url"),
    });
    expect(unwrapped).not.toBeNull();
    expect(b64urlEncode(unwrapped!)).toBe(u.expectedRoomKey);
    expect(b64urlEncode(unwrapped!)).toBe(k.roomKey);
  });

  it("reproduces the six-digit safety code", () => {
    const digits = safetyCodeNumber(
      Buffer.from(vector.roomKey, "base64url"),
      vector.partyCode,
      vector.safety.keyVersion,
    );
    expect(digits).toBe(vector.safety.expectedDigits);
    expect(formatSafetyCode(digits)).toBe(vector.safety.expectedCode);
    expect(vector.safety.expectedCode).toMatch(/^\d{3} \d{3}$/);
  });

  it("rejects tampered, wrong-recipient, wrong-party and bad-proof cases", () => {
    const k = vector.keyFrame;
    const entries = k.entries.map((entry) => ({
      recipientMemberId: entry.recipientMemberId,
      nonce: Buffer.from(entry.nonce, "base64url"),
      wrapped: Buffer.from(entry.expectedWrapped, "base64url"),
    }));

    const tampered = vector.negative.tamperedEntry;
    const unwrappedTampered = unwrapRoomKey({
      wrapped: Buffer.from(tampered.tamperedWrapped, "base64url"),
      nonce: entries[tampered.entryIndex].nonce,
      keyVersion: k.keyVersion,
      partyCode: vector.partyCode,
      distributorMemberId: k.distributorMemberId,
      recipientMemberId: tampered.recipientMemberId,
      recipientPrivateKey: Buffer.from(tampered.recipientPrivateKey, "hex"),
      distributorPublicKey: Buffer.from(k.ephemeralPublicKey, "base64url"),
    });
    expect(tampered.expectedRoomKey).toBeNull();
    expect(unwrappedTampered).toBeNull();

    const wrongRecipient = vector.negative.wrongRecipient;
    const unwrappedWrongRecipient = unwrapRoomKey({
      wrapped: entries[wrongRecipient.entryIndex].wrapped,
      nonce: entries[wrongRecipient.entryIndex].nonce,
      keyVersion: k.keyVersion,
      partyCode: vector.partyCode,
      distributorMemberId: k.distributorMemberId,
      recipientMemberId: wrongRecipient.recipientMemberId,
      recipientPrivateKey: Buffer.from(wrongRecipient.recipientPrivateKey, "hex"),
      distributorPublicKey: Buffer.from(k.ephemeralPublicKey, "base64url"),
    });
    expect(wrongRecipient.expectedRoomKey).toBeNull();
    expect(unwrappedWrongRecipient).toBeNull();

    const wrongParty = vector.negative.wrongPartyCode;
    const unwrappedWrongParty = unwrapRoomKey({
      wrapped: entries[wrongParty.entryIndex].wrapped,
      nonce: entries[wrongParty.entryIndex].nonce,
      keyVersion: k.keyVersion,
      partyCode: wrongParty.partyCode,
      distributorMemberId: k.distributorMemberId,
      recipientMemberId: wrongParty.recipientMemberId,
      recipientPrivateKey: Buffer.from(wrongParty.recipientPrivateKey, "hex"),
      distributorPublicKey: Buffer.from(k.ephemeralPublicKey, "base64url"),
    });
    expect(wrongParty.expectedRoomKey).toBeNull();
    expect(unwrappedWrongParty).toBeNull();

    expect(vector.negative.versionDowngrade.accepted).toBe(false);
    expect(vector.negative.versionDowngrade.incomingVersion).toBeLessThanOrEqual(
      vector.negative.versionDowngrade.currentVersion,
    );

    const bad = vector.negative.badProof;
    const pair = keyPairFromPrivate(Buffer.from(bad.privateKey, "hex"));
    expect(
      verifyRoomKeyProof(
        Buffer.from(bad.tamperedProof, "base64url"),
        Buffer.from(vector.roomKey, "base64url"),
        vector.partyCode,
        bad.memberId,
        pair.publicKey,
      ),
    ).toBe(false);
    expect(
      verifyRoomKeyProof(
        Buffer.from(vector.helloWithProof.expectedProof, "base64url"),
        Buffer.from(bad.wrongRoomKey, "base64url"),
        vector.partyCode,
        bad.memberId,
        pair.publicKey,
      ),
    ).toBe(false);
    expect(
      verifyRoomKeyProof(
        Buffer.from(vector.helloWithProof.expectedProof, "base64url"),
        Buffer.from(vector.roomKey, "base64url"),
        vector.partyCode,
        bad.memberId,
        pair.publicKey,
      ),
    ).toBe(true);
  });

  it("treats a magic nonce with a non-key-sharing ciphertext as ordinary chat", () => {
    const nonce = generateKeyShareNonce(() => Buffer.alloc(8, 7));
    const ct = Buffer.from("not a key-sharing message at all");
    expect(parseCarrier(b64urlEncode(nonce), b64urlEncode(ct))).toBeNull();
    expect(parseCarrier(b64urlEncode(nonce), b64urlEncode(Buffer.alloc(8)))).toBeNull();
    const first = nonce.subarray(0, 4);
    expect([...first]).toEqual([...KEY_SHARE_MAGIC]);
    const chatNonce = generateChatNonce(() => Buffer.alloc(12, 0x11));
    expect(chatNonce.subarray(0, 4).equals(Buffer.from(KEY_SHARE_MAGIC))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// In-process lifecycle simulation

class FakeClock {
  value = 0;
  now = (): number => this.value;
  advance(ms: number): void {
    this.value += ms;
  }
}

function seededRandom(seed: number): (length: number) => Buffer {
  let state = seed >>> 0 || 1;
  const next = (): number => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state >>> 0;
  };
  return (length: number) => {
    const bytes = Buffer.alloc(length);
    for (let i = 0; i < length; i += 1) bytes[i] = next() & 0xff;
    return bytes;
  };
}

class FakeRateLimiter {
  private tokens: number;
  private last = 0;
  constructor(
    now: number,
    private readonly burst: number,
    private readonly refillPerSecond: number,
  ) {
    this.tokens = burst;
    this.last = now;
  }
  allow(now: number): boolean {
    const elapsed = Math.max(0, now - this.last);
    this.tokens = Math.min(this.burst, this.tokens + (elapsed / 1000) * this.refillPerSecond);
    this.last = now;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }
}

interface SimMember {
  session: KeyShareSession;
  active: boolean;
}

interface SimOptions {
  maxBytes?: number;
  lossRate?: number;
  reorderMs?: number;
  burst?: number;
  refillPerSecond?: number;
  forceTooLongOnKeyOnce?: boolean;
}

interface Delivery {
  at: number;
  seq: number;
  from: string;
  to: string;
  nonce: string;
  ct: string;
}

interface RelayLogEntry {
  at: number;
  from: string;
  nonce: string;
  ct: string;
  type: string;
  version: number | null;
}

class Simulation {
  clock = new FakeClock();
  readonly members = new Map<string, SimMember>();
  order: string[] = [];
  hostId: string | null = null;
  readonly relayLog: RelayLogEntry[] = [];
  readonly errorsLog: Array<{ at: number; from: string; error: string; forced?: boolean }> = [];
  readonly eventLog: Array<{ memberId: string; event: KeyShareEvent }> = [];
  readonly changeLog: Array<{ memberId: string; version: number; reason: string }> = [];
  private readonly limiters = new Map<string, FakeRateLimiter>();
  private deliveries: Delivery[] = [];
  private seq = 0;
  private seed = 1;
  private readonly netRandom: () => number;
  private forceTooLong: boolean;
  readonly maxBytes: number;
  readonly lossRate: number;
  readonly reorderMs: number;
  readonly burst: number;
  readonly refill: number;

  constructor(options: SimOptions = {}) {
    this.maxBytes = options.maxBytes ?? 1280;
    this.lossRate = options.lossRate ?? 0;
    this.reorderMs = options.reorderMs ?? 0;
    this.burst = options.burst ?? 5;
    this.refill = options.refillPerSecond ?? 0.7;
    this.forceTooLong = options.forceTooLongOnKeyOnce ?? false;
    const rng = seededRandom(0x9e3779b9);
    this.netRandom = () => rng(4).readUInt32BE(0) / 0x1_0000_0000;
  }

  roster(): Array<{ memberId: string; isHost: boolean; connected: boolean }> {
    return this.order.map((id) => ({
      memberId: id,
      isHost: this.hostId === id,
      connected: true,
    }));
  }

  addMember(id: string, options: Partial<KeyShareOptions> = {}): KeyShareSession {
    const session = new KeyShareSession({
      partyCode: PARTY_CODE,
      memberId: id,
      now: this.clock.now,
      random: seededRandom(1000 + this.seed * 7919),
      maxFrameBytes: this.maxBytes,
      ...options,
    });
    this.seed += 1;
    this.members.set(id, { session, active: true });
    this.order.push(id);
    if (this.hostId === null) this.hostId = id;
    const roster = this.roster();
    for (const [otherId, other] of this.members) {
      if (otherId === id || !other.active) continue;
      this.capture(otherId, other.session.updateRoster(roster));
    }
    this.capture(id, session.start(roster));
    this.pump();
    return session;
  }

  /** Kick, leave or disconnect past grace: member removed, host promoted if needed. */
  removeMember(id: string): void {
    const member = this.members.get(id);
    if (member === undefined) return;
    member.active = false;
    this.order = this.order.filter((value) => value !== id);
    if (this.hostId === id) this.hostId = this.order.length > 0 ? this.order[0] : null;
    const roster = this.roster();
    for (const [otherId, other] of this.members) {
      if (!other.active) continue;
      this.capture(otherId, other.session.updateRoster(roster));
    }
    this.pump();
  }

  setPrivateMode(id: string, enabled: boolean): void {
    const member = this.members.get(id);
    if (member === undefined) return;
    this.capture(id, member.session.setPrivateMode(enabled));
    this.pump();
  }

  eventsFor(id: string): KeyShareEvent[] {
    return this.eventLog.filter((entry) => entry.memberId === id).map((entry) => entry.event);
  }

  runFor(ms: number, step = 50): void {
    const end = this.clock.value + ms;
    while (this.clock.value < end) {
      this.clock.advance(Math.min(step, end - this.clock.value));
      this.pump();
      for (const id of [...this.order]) {
        const member = this.members.get(id);
        if (member === undefined || !member.active) continue;
        this.capture(id, member.session.tick());
        this.pump();
      }
    }
  }

  private capture(memberId: string, outputs: Outputs): void {
    for (const event of outputs.events) {
      this.eventLog.push({ memberId, event });
    }
    for (const change of outputs.keyChanges) {
      this.changeLog.push({ memberId, version: change.version, reason: change.reason });
    }
    for (const frame of outputs.frames) {
      this.sendFrame(memberId, frame);
    }
  }

  private sendFrame(
    fromId: string,
    frame: { nonce: string; ct: string; message: KeyShareMessage },
  ): void {
    const now = this.clock.value;
    const nonce = b64urlDecode(frame.nonce);
    const ct = b64urlDecode(frame.ct);
    if (nonce === null || ct === null || nonce.length !== 12 || ct.length < 17) {
      this.errorsLog.push({ at: now, from: fromId, error: "chat_invalid" });
      return;
    }
    if (ct.length > this.maxBytes) {
      this.errorsLog.push({ at: now, from: fromId, error: "chat_too_long" });
      const member = this.members.get(fromId);
      if (member !== undefined && member.active) {
        this.capture(fromId, member.session.onServerError("chat_too_long"));
      }
      return;
    }
    if (
      this.forceTooLong &&
      frame.message.type === "key" &&
      frame.message.entries.length > 1
    ) {
      this.forceTooLong = false;
      this.errorsLog.push({ at: now, from: fromId, error: "chat_too_long", forced: true });
      const member = this.members.get(fromId);
      if (member !== undefined && member.active) {
        this.capture(fromId, member.session.onServerError("chat_too_long"));
      }
      return;
    }
    let limiter = this.limiters.get(fromId);
    if (limiter === undefined) {
      limiter = new FakeRateLimiter(now, this.burst, this.refill);
      this.limiters.set(fromId, limiter);
    }
    if (!limiter.allow(now)) {
      this.errorsLog.push({ at: now, from: fromId, error: "chat_rate_limited" });
      const member = this.members.get(fromId);
      if (member !== undefined && member.active) {
        this.capture(fromId, member.session.onServerError("chat_rate_limited"));
      }
      return;
    }
    this.relayLog.push({
      at: now,
      from: fromId,
      nonce: frame.nonce,
      ct: frame.ct,
      type: frame.message.type,
      version: frame.message.type === "key" ? frame.message.keyVersion : null,
    });
    for (const toId of this.order) {
      const recipient = this.members.get(toId);
      if (recipient === undefined || !recipient.active) continue;
      if (this.lossRate > 0 && this.netRandom() < this.lossRate) continue;
      let delay = 0;
      if (this.reorderMs > 0 && this.netRandom() < 0.5) {
        delay = Math.floor(this.netRandom() * (this.reorderMs + 1));
      }
      this.deliveries.push({
        at: now + delay,
        seq: this.seq++,
        from: fromId,
        to: toId,
        nonce: frame.nonce,
        ct: frame.ct,
      });
    }
  }

  private pump(): void {
    const now = this.clock.value;
    let guard = 0;
    for (;;) {
      let bestIndex = -1;
      for (let i = 0; i < this.deliveries.length; i += 1) {
        const d = this.deliveries[i];
        if (d.at > now) continue;
        if (bestIndex === -1) {
          bestIndex = i;
          continue;
        }
        const best = this.deliveries[bestIndex];
        if (d.at < best.at || (d.at === best.at && d.seq < best.seq)) bestIndex = i;
      }
      if (bestIndex === -1) break;
      const delivery = this.deliveries.splice(bestIndex, 1)[0];
      const recipient = this.members.get(delivery.to);
      if (recipient === undefined || !recipient.active) continue;
      const result = recipient.session.receiveFrame(
        delivery.from,
        delivery.nonce,
        delivery.ct,
      );
      this.capture(delivery.to, result.outputs);
      guard += 1;
      if (guard > 100000) throw new Error("simulation pump did not settle");
    }
  }
}

function maxFramesInWindow(
  entries: RelayLogEntry[],
  from: string,
  windowMs: number,
): number {
  const times = entries.filter((e) => e.from === from).map((e) => e.at);
  let max = 0;
  for (let i = 0; i < times.length; i += 1) {
    let count = 0;
    for (let j = i; j < times.length; j += 1) {
      if (times[j] - times[i] < windowMs) count += 1;
    }
    max = Math.max(max, count);
  }
  return max;
}

describe("keyshare lifecycle simulation", () => {
  it("delivers the key to a code-only joiner within seconds", () => {
    const sim = new Simulation();
    const host = sim.addMember("m_host", { createKey: true });
    const joiner = sim.addMember("m_joiner");
    expect(host.holdsKey()).toBe(true);
    expect(host.currentKeyVersion()).toBe(1);
    expect(joiner.holdsKey()).toBe(false);
    expect(sim.eventsFor("m_joiner").some((e) => e.type === "KeyNeeded")).toBe(true);

    sim.runFor(3000, 50);
    expect(joiner.holdsKey()).toBe(true);
    expect(joiner.currentKeyVersion()).toBe(1);
    expect(host.knownPublicKey("m_joiner")).not.toBeNull();
    expect(joiner.currentSafetyCode()?.code).toBe(host.currentSafetyCode()?.code);
    expect(sim.eventsFor("m_joiner").some((e) => e.type === "KeyReceived")).toBe(true);
    expect(sim.errorsLog).toEqual([]);
    expect(maxFramesInWindow(sim.relayLog, "m_host", 5000)).toBeLessThanOrEqual(3);
  });

  it("gives nine simultaneous joiners the key without exceeding the limit", () => {
    const sim = new Simulation({ maxBytes: 250 });
    const host = sim.addMember("m_host", { createKey: true });
    const joiners: string[] = [];
    for (let i = 1; i <= 9; i += 1) {
      const id = `m_join${String(i).padStart(2, "0")}`;
      joiners.push(id);
      expect(sim.addMember(id).holdsKey()).toBe(false);
    }
    sim.runFor(9000, 100);

    for (const id of joiners) {
      const session = sim.members.get(id)!.session;
      expect(session.holdsKey(), `${id} should have the key`).toBe(true);
      expect(session.currentKeyVersion()).toBe(1);
      expect(session.currentSafetyCode()?.code).toBe(host.currentSafetyCode()?.code);
    }
    expect(sim.errorsLog).toEqual([]);
    expect(maxFramesInWindow(sim.relayLog, "m_host", 5000)).toBeLessThanOrEqual(3);
    const keyFrames = sim.relayLog.filter((e) => e.from === "m_host" && e.type === "key");
    expect(keyFrames.length).toBeGreaterThanOrEqual(2);
  });

  it("coalesces and splits KEY entries across frames, and splits on chat_too_long", () => {
    const sim = new Simulation({ maxBytes: 260 });
    const host = sim.addMember("m_host", { createKey: true });
    const guests = ["m_g1", "m_g2", "m_g3", "m_g4"].map((id) => sim.addMember(id));
    sim.runFor(2000, 50);
    for (const guest of guests) {
      expect(guest.holdsKey()).toBe(true);
      expect(guest.currentKeyVersion()).toBe(1);
      expect(guest.currentSafetyCode()?.code).toBe(host.currentSafetyCode()?.code);
    }
    const hostKeyFrames = sim.relayLog.filter((e) => e.from === "m_host" && e.type === "key");
    expect(hostKeyFrames.length).toBeGreaterThanOrEqual(2);
    for (const entry of hostKeyFrames) {
      const decoded = b64urlDecode(entry.ct);
      expect(decoded!.length).toBeLessThanOrEqual(260);
    }

    // Server answers chat_too_long for a multi-entry KEY: the session splits it.
    const sim2 = new Simulation({ forceTooLongOnKeyOnce: true });
    const host2 = sim2.addMember("m_host", { createKey: true });
    const a = sim2.addMember("m_a");
    const b = sim2.addMember("m_b");
    const c = sim2.addMember("m_c");
    sim2.runFor(6500, 50);
    expect(sim2.errorsLog.some((e) => e.error === "chat_too_long" && e.forced)).toBe(true);
    for (const guest of [a, b, c]) {
      expect(guest.holdsKey()).toBe(true);
      expect(guest.currentSafetyCode()?.code).toBe(host2.currentSafetyCode()?.code);
    }
  });

  it("rekeys after a kick and the removed member cannot decrypt new messages", () => {
    const sim = new Simulation();
    const host = sim.addMember("m_host", { createKey: true });
    const alice = sim.addMember("m_alice");
    const bob = sim.addMember("m_bob");
    sim.runFor(2000, 50);
    expect(alice.holdsKey()).toBe(true);
    expect(bob.holdsKey()).toBe(true);

    const before = host.encryptChat("before kick");
    expect(alice.decryptChat("m_host", before.nonce, before.ct)).toBe("before kick");

    sim.removeMember("m_bob");
    sim.runFor(1000, 50);
    expect(host.currentKeyVersion()).toBe(2);
    expect(alice.currentKeyVersion()).toBe(2);
    expect(bob.currentKeyVersion()).toBe(1);
    expect(host.currentSafetyCode()?.code).toBe(alice.currentSafetyCode()?.code);
    expect(host.currentSafetyCode()?.code).not.toBe(bob.currentSafetyCode()?.code);

    const after = alice.encryptChat("after kick");
    expect(host.decryptChat("m_alice", after.nonce, after.ct)).toBe("after kick");
    expect(bob.decryptChat("m_alice", after.nonce, after.ct)).toBeNull();
    expect(bob.decryptChat("m_host", before.nonce, before.ct)).toBe("before kick");
    expect(bob.decryptChat("m_host", before.nonce, before.ct)).toBeNull(); // replay guard
  });

  it("rekeys on host disconnect and promotes the new host", () => {
    const sim = new Simulation();
    const host = sim.addMember("m_host", { createKey: true });
    const alice = sim.addMember("m_alice");
    const bob = sim.addMember("m_bob");
    sim.runFor(2000, 50);
    expect([alice.currentKeyVersion(), bob.currentKeyVersion()]).toEqual([1, 1]);

    sim.removeMember("m_host");
    sim.runFor(1500, 50);
    expect(alice.isHost()).toBe(true);
    expect(alice.currentKeyVersion()).toBe(2);
    expect(bob.currentKeyVersion()).toBe(2);
    expect(alice.currentSafetyCode()?.code).toBe(bob.currentSafetyCode()?.code);
    const fromAlice = sim.relayLog.filter((e) => e.from === "m_alice");
    expect(fromAlice.some((e) => e.type === "hello_request")).toBe(true);
    expect(fromAlice.some((e) => e.type === "key" && e.version === 2)).toBe(true);

    const message = bob.encryptChat("new host");
    expect(alice.decryptChat("m_bob", message.nonce, message.ct)).toBe("new host");
  });

  it("rekeys after 2 s of silence when the new host has no key", () => {
    const sim = new Simulation();
    sim.addMember("m_host", { createKey: true });
    const newHost = sim.addMember("m_newhost");
    const holder = sim.addMember("m_holder", { initialKey: TEST_KEY });
    sim.runFor(100, 50); // host has not yet answered the key-less joiner
    expect(newHost.holdsKey()).toBe(false);
    expect(holder.holdsKey()).toBe(true);

    sim.removeMember("m_host");
    expect(newHost.isHost()).toBe(true);
    sim.runFor(5000, 100);
    expect(newHost.holdsKey()).toBe(true);
    expect(newHost.currentKeyVersion()).toBe(2);
    expect(holder.currentKeyVersion()).toBe(2);
    expect(newHost.currentSafetyCode()?.code).toBe(holder.currentSafetyCode()?.code);
  });

  it("private mode refuses code-only joiners, serves valid proofs and rejects forged ones", () => {
    const sim = new Simulation();
    const host = sim.addMember("m_host", { initialKey: TEST_KEY });
    sim.setPrivateMode("m_host", true);

    const codeOnly = sim.addMember("m_codeonly");
    sim.runFor(31000, 500);
    expect(codeOnly.holdsKey()).toBe(false);
    expect(sim.eventsFor("m_codeonly").some((e) => e.type === "NoKey")).toBe(true);
    expect(
      sim
        .eventsFor("m_host")
        .some((e) => e.type === "KeyRefused" && e.reason === "needs_invite_link"),
    ).toBe(true);
    expect(sim.relayLog.some((e) => e.from === "m_host" && e.type === "key")).toBe(false);

    const linkJoiner = sim.addMember("m_link", { initialKey: TEST_KEY });
    sim.runFor(500, 100);
    expect(linkJoiner.holdsKey()).toBe(true);
    expect(host.knownPublicKey("m_link")?.verified).toBe(true);
    expect(host.knownPublicKey("m_codeonly")?.verified).toBe(false);

    const forged = sim.addMember("m_forged", { initialKey: Buffer.alloc(32, 9) });
    sim.runFor(500, 100);
    expect(host.knownPublicKey("m_forged")).toBeNull();
    expect(sim.relayLog.some((e) => e.from === "m_host" && e.type === "key")).toBe(false);
    expect(forged.holdsKey()).toBe(true);
    expect(forged.currentSafetyCode()?.code).not.toBe(linkJoiner.currentSafetyCode()?.code);

    // Removing a verified member triggers a rekey for verified members only.
    const linkB = sim.addMember("m_link2", { initialKey: TEST_KEY });
    sim.runFor(500, 100);
    expect(host.knownPublicKey("m_link2")?.verified).toBe(true);
    const keyFramesBefore = sim.relayLog.filter(
      (e) => e.from === "m_host" && e.type === "key",
    ).length;
    sim.removeMember("m_link");
    sim.runFor(4500, 100);
    expect(host.currentKeyVersion()).toBe(2);
    expect(linkB.currentKeyVersion()).toBe(2);
    expect(linkB.currentSafetyCode()?.code).toBe(host.currentSafetyCode()?.code);
    expect(
      sim.relayLog.filter((e) => e.from === "m_host" && e.type === "key").length,
    ).toBeGreaterThan(keyFramesBefore);
    expect(host.knownPublicKey("m_forged")).toBeNull();
    expect(codeOnly.holdsKey()).toBe(false);
  });

  it("ignores replayed and older KEY frames", () => {
    const sim = new Simulation();
    const host = sim.addMember("m_host", { createKey: true });
    const alice = sim.addMember("m_alice");
    const bob = sim.addMember("m_bob");
    const carol = sim.addMember("m_carol");
    sim.runFor(2000, 50);
    expect(alice.currentKeyVersion()).toBe(1);

    // First removal bumps to version 2.
    sim.removeMember("m_bob");
    sim.runFor(1000, 50);
    expect(alice.currentKeyVersion()).toBe(2);
    const keyV2 = sim.relayLog.find(
      (e) => e.from === "m_host" && e.type === "key" && e.version === 2,
    );
    expect(keyV2).toBeDefined();
    const messageV2 = decodeMessage(b64urlDecode(keyV2!.ct)!);
    expect(messageV2?.type).toBe("key");

    // Second removal bumps to version 3 after coalescing (2 s).
    sim.removeMember("m_carol");
    sim.runFor(3000, 50);
    expect(alice.currentKeyVersion()).toBe(3);

    // Replay the captured version 2 frame with the same nonce: ignored.
    const replaySame = alice.receiveFrame("m_host", keyV2!.nonce, keyV2!.ct);
    expect(replaySame.handled).toBe(true);
    expect(alice.currentKeyVersion()).toBe(3);

    // Replay the old message under a fresh carrier nonce: version downgrade ignored.
    const freshNonce = b64urlEncode(Buffer.concat([Buffer.from(KEY_SHARE_MAGIC), Buffer.alloc(8, 5)]));
    const replayFresh = alice.receiveFrame("m_host", freshNonce, keyV2!.ct);
    expect(replayFresh.handled).toBe(true);
    expect(alice.currentKeyVersion()).toBe(3);

    // Roster check: a HELLO from a member not in the roster is ignored.
    const ghostPair = keyPairFromPrivate(Buffer.alloc(32, 3));
    const ghostCt = encodeHello({
      publicKey: ghostPair.publicKey,
      keyVersion: 0,
      proof: Buffer.alloc(32),
    });
    const ghostNonce = b64urlEncode(Buffer.concat([Buffer.from(KEY_SHARE_MAGIC), Buffer.alloc(8, 9)]));
    const ghost = host.receiveFrame("m_ghost", ghostNonce, b64urlEncode(ghostCt));
    expect(ghost.handled).toBe(true);
    expect(host.knownPublicKey("m_ghost")).toBeNull();
  });

  it("falls back to ordinary chat decryption for a normal chat nonce that starts with the magic", () => {
    const sim = new Simulation();
    const host = sim.addMember("m_host", { initialKey: TEST_KEY });
    const joiner = sim.addMember("m_joiner");
    sim.runFor(2000, 50);
    expect(joiner.holdsKey()).toBe(true);

    const nonce = Buffer.concat([Buffer.from(KEY_SHARE_MAGIC), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])]);
    const ct = sealChat(TEST_KEY, "magic fallback", nonce, PARTY_CODE, "m_host");
    const nonceText = b64urlEncode(nonce);
    const ctText = b64urlEncode(ct);
    expect(parseCarrier(nonceText, ctText)).toBeNull();
    const result = joiner.receiveFrame("m_host", nonceText, ctText);
    expect(result.handled).toBe(false);
    expect(joiner.decryptChat("m_host", nonceText, ctText)).toBe("magic fallback");
  });

  it("retries with backoff when the server answers chat_rate_limited", () => {
    const fast = seededRandom(42);
    const deterministic = (length: number) => fast(length);
    for (let i = 0; i < 2; i += 1) deterministic(32); // two membership key pairs

    const sim = new Simulation({ burst: 1, refillPerSecond: 0.5 });
    const host = sim.addMember("m_host", { createKey: true });
    const joiner = sim.addMember("m_joiner");
    sim.runFor(5000, 100);
    expect(joiner.holdsKey()).toBe(true);
    expect(joiner.currentSafetyCode()?.code).toBe(host.currentSafetyCode()?.code);
    expect(sim.errorsLog.some((e) => e.error === "chat_rate_limited")).toBe(true);
  });

  it("tolerates loss and reordering while delivering the key", () => {
    const sim = new Simulation({ lossRate: 0.2, reorderMs: 50 });
    const host = sim.addMember("m_host", { createKey: true });
    const joiners = ["m_a", "m_b", "m_c"].map((id) => sim.addMember(id));
    sim.runFor(20000, 100);
    for (const joiner of joiners) {
      expect(joiner.holdsKey()).toBe(true);
      expect(joiner.currentSafetyCode()?.code).toBe(host.currentSafetyCode()?.code);
    }
    expect(maxFramesInWindow(sim.relayLog, "m_host", 5000)).toBeLessThanOrEqual(3);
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

describe("keyshare over the real Node hub", () => {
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

  it("relays key-sharing frames unchanged to three members, then decrypts chat", async () => {
    const createRes = await fetch(`${base}/api/parties`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "u_ks_host", deviceId: "d_ks_host", displayName: "Host" }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { code: string; token: string; you: { memberId: string } };

    const joinRes = async (name: string) => {
      const res = await fetch(`${base}/api/parties/${created.code}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: `u_${name}`, deviceId: `d_${name}`, displayName: name }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { token: string; you: { memberId: string } };
    };
    const second = await joinRes("Second");
    const third = await joinRes("Third");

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
    const clients = [
      { key: "host", conn: conns.host, session: sessions.host, cursor: 0 },
      { key: "second", conn: conns.second, session: sessions.second, cursor: 0 },
      { key: "third", conn: conns.third, session: sessions.third, cursor: 0 },
    ];
    const sentKeyFrames: Array<{ from: string; nonce: string; ct: string }> = [];
    const receivedKeyFrames: Array<{ to: string; from: string; nonce: string; ct: string }> = [];
    const errorFrames: Record<string, unknown>[] = [];
    const chatFrames: Record<string, unknown>[] = [];
    const rosterFor = (key: string): Array<{ memberId: string; isHost: boolean }> => {
      const id = memberIds[key as keyof typeof memberIds];
      const ids = key === "host" ? [id] : key === "second" ? [memberIds.host, id] : [memberIds.host, memberIds.second, id];
      return ids.map((memberId) => ({ memberId, isHost: memberId === memberIds.host }));
    };
    for (const client of clients) {
      const outputs = client.session.start(rosterFor(client.key));
      for (const frame of outputs.frames) {
        sentKeyFrames.push({ from: memberIds[client.key as keyof typeof memberIds], nonce: frame.nonce, ct: frame.ct });
        client.conn.ws.send(
          JSON.stringify({ type: "chat", enc: 1, nonce: frame.nonce, ct: frame.ct }),
        );
      }
    }

    const sendOutputs = (key: string, outputs: Outputs) => {
      for (const frame of outputs.frames) {
        sentKeyFrames.push({ from: memberIds[key as keyof typeof memberIds], nonce: frame.nonce, ct: frame.ct });
        conns[key].ws.send(
          JSON.stringify({ type: "chat", enc: 1, nonce: frame.nonce, ct: frame.ct }),
        );
      }
    };

    const timer = setInterval(() => {
      for (const client of clients) {
        const id = memberIds[client.key as keyof typeof memberIds];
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
            const result = client.session.receiveFrame(from, nonce, ct);
            if (result.handled) {
              const nonceBytes = b64urlDecode(nonce);
              if (nonceBytes !== null && nonceBytes.subarray(0, 4).equals(Buffer.from(KEY_SHARE_MAGIC))) {
                receivedKeyFrames.push({ to: id, from, nonce, ct });
              }
              sendOutputs(client.key, result.outputs);
            } else {
              chatFrames.push(frame);
            }
          }
        }
        sendOutputs(client.key, client.session.tick());
      }
    }, 25);

    try {
      await waitFor(
        () =>
          sessions.host.holdsKey() &&
          sessions.second.holdsKey() &&
          sessions.third.holdsKey(),
        5000,
      );
      expect(sessions.second.currentKeyVersion()).toBe(1);
      expect(sessions.third.currentKeyVersion()).toBe(1);
      expect(sessions.second.currentSafetyCode()?.code).toBe(
        sessions.host.currentSafetyCode()?.code,
      );
      expect(sessions.third.currentSafetyCode()?.code).toBe(
        sessions.host.currentSafetyCode()?.code,
      );

      // Give the hub a moment to echo every key-sharing frame.
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(errorFrames).toEqual([]);
      // The hub relayed every key-sharing frame unchanged to all three members.
      for (const sent of sentKeyFrames) {
        for (const to of Object.values(memberIds)) {
          const match = receivedKeyFrames.find(
            (r) => r.to === to && r.from === sent.from && r.nonce === sent.nonce && r.ct === sent.ct,
          );
          expect(match, `frame ${sent.nonce} should reach ${to} unchanged`).toBeDefined();
        }
      }

      // Ordinary encrypted chat decrypts for all three.
      const message = sessions.second.encryptChat("hello over the real hub");
      conns.second.ws.send(
        JSON.stringify({ type: "chat", enc: 1, nonce: message.nonce, ct: message.ct }),
      );
      await waitFor(
        () => chatFrames.some((f) => f.nonce === message.nonce && f.memberId === memberIds.second),
        3000,
      );
      const received = chatFrames.find(
        (f) => f.nonce === message.nonce && f.memberId === memberIds.second,
      )!;
      for (const key of ["host", "second", "third"] as const) {
        expect(
          sessions[key].decryptChat(
            memberIds.second,
            received.nonce as string,
            received.ct as string,
          ),
        ).toBe("hello over the real hub");
      }

      // The hub stores nothing: the party snapshot has no chat data.
      const snapshotRes = await fetch(`${base}/api/parties/${created.code}`, {
        headers: { Authorization: `Bearer ${created.token}` },
      });
      expect(snapshotRes.status).toBe(200);
      const snapshotText = await snapshotRes.text();
      expect(snapshotText).not.toContain(message.ct);
      expect(snapshotText).not.toContain(sentKeyFrames[0].ct);
    } finally {
      clearInterval(timer);
      for (const client of clients) client.session.leave();
      for (const conn of Object.values(conns)) conn.close();
      await Promise.all(Object.values(conns).map((c) => c.closed));
    }
  }, 20000);
});
