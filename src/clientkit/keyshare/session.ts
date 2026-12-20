import {
  b64urlDecode,
  b64urlEncode,
  formatSafetyCode,
  generateChatNonce,
  generateKeyPair,
  generateKeyShareNonce,
  isValidPublicKey,
  KEY_BYTES,
  NONCE_BYTES,
  openChat,
  PROOF_BYTES,
  randomInt,
  roomKeyProof,
  safetyCodeNumber,
  sealChat,
  verifyRoomKeyProof,
  wrapRoomKey,
  unwrapRoomKey,
  zeroize,
  type KeyPair,
} from "./crypto.js";
import {
  encodeMessage,
  entryByteLength,
  KEY_HEADER_BYTES,
  parseCarrier,
  type KeyMessage,
  type KeyShareMessage,
} from "./wire.js";

export type RandomSource = (length: number) => Uint8Array;

export interface RosterMember {
  memberId: string;
  isHost: boolean;
  connected?: boolean;
}

export interface KeyShareOptions {
  partyCode: string;
  memberId: string;
  now: () => number;
  random: RandomSource;
  /** Largest accepted decoded chat ciphertext: chat_e2ee_max_bytes, default 1280. */
  maxFrameBytes?: number;
  /** Host setting, default off. Only applies while this member is the host. */
  privateMode?: boolean;
  /** Room key learned from the invite link fragment ("#k="). */
  initialKey?: Uint8Array | null;
  initialKeyVersion?: number;
  /** Creator flow: make key version 1 on start when no key is present. */
  createKey?: boolean;
}

export type KeyChangeReason = "created" | "initial" | "distributed" | "received";

export type KeyShareEvent =
  | { type: "KeyNeeded" }
  | { type: "KeyReceived"; version: number }
  | { type: "SafetyCode"; version: number; digits: number; code: string }
  | { type: "NoKey" }
  | { type: "KeyChanged"; version: number; reason: KeyChangeReason }
  | { type: "KeyRefused"; memberId: string; reason: "needs_invite_link" }
  | { type: "KeyTooLong"; memberId: string };

export interface KeyChange {
  version: number;
  reason: KeyChangeReason;
}

export interface OutgoingFrame {
  /** Unpadded base64url of the 12-byte carrier nonce (magic + 8 random bytes). */
  nonce: string;
  /** Unpadded base64url of the binary key-sharing message. */
  ct: string;
  message: KeyShareMessage;
}

export interface Outputs {
  frames: OutgoingFrame[];
  events: KeyShareEvent[];
  keyChanges: KeyChange[];
}

export interface ReceiveResult {
  /** True when the frame was consumed as key-sharing; false means ordinary chat. */
  handled: boolean;
  outputs: Outputs;
}

interface HeldKey {
  version: number;
  key: Buffer;
  /** null for the current key; absolute time for a previous key. */
  expiresAt: number | null;
}

interface KnownMemberKey {
  publicKey: Buffer;
  keyVersion: number;
  verified: boolean;
}

interface PendingRekey {
  requestedAt: number;
  rateNotBefore: number;
  waitDeadline: number | null;
}

export const DEFAULT_MAX_FRAME_BYTES = 1280;

/** Delays before the five HELLO resends of a member without a key. */
export const HELLO_RETRY_DELAYS_MS = [3000, 3000, 6000, 6000, 12000] as const;
export const HELLO_BATCH_MS = 500;
export const HELLO_REQUEST_ANSWER_MAX_MS = 1500;
export const KEY_ANSWER_TIMEOUT_MS = 4000;
export const FALLBACK_DELAY_MAX_MS = 1000;
export const REKEY_UNKNOWN_WAIT_MS = 3000;
export const REKEY_MIN_INTERVAL_MS = 2000;
export const KEY_GRACE_MS = 30000;
export const MIGRATION_SILENCE_MS = 2000;
export const RATE_WINDOW_MS = 5000;
export const RATE_MAX_FRAMES = 3;
export const RATE_MAX_ENTRIES_PER_FRAME = 255;
export const RATE_BACKOFF_INITIAL_MS = 1000;
export const RATE_BACKOFF_MAX_MS = 8000;

function emptyOutputs(): Outputs {
  return { frames: [], events: [], keyChanges: [] };
}

function shannonRandomInt(random: RandomSource, maxExclusive: number): number {
  return randomInt(random, maxExclusive);
}

export class KeyShareSession {
  readonly partyCode: string;
  readonly memberId: string;
  private readonly now: () => number;
  private readonly random: RandomSource;
  private maxFrameBytes: number;

  private privateMode: boolean;
  private createKeyOnStart: boolean;

  private ephemeral: KeyPair;
  /** Newest first; index 0 is the current version. */
  private keys: HeldKey[] = [];
  private roster = new Map<string, RosterMember>();
  private hostId: string | null = null;
  private knownKeys = new Map<string, KnownMemberKey>();

  private started = false;
  private stopped = false;

  // HELLO state
  private helloNextAt: number | null = null;
  private helloStep = 0;
  private noKeyReported = false;
  private pendingHelloAt: number | null = null;

  // Host batching and requester views
  private pendingKeyBatch = new Set<string>();
  private keyBatchDue: number | null = null;
  private refusedNotified = new Set<string>();

  // Non-host key-holder fallback for a keyless joiner
  private fallback = new Map<string, { checkAt: number; sendAt: number | null }>();

  // Rekey and host-migration state
  private lastRekeyAt: number | null = null;
  private pendingRekey: PendingRekey | null = null;
  private migration: { newHostId: string; rekeyAt: number } | null = null;

  // Outbound rate limit and retry state
  private outbox: KeyShareMessage[] = [];
  private sentTimes: number[] = [];
  private backoffUntil = 0;
  private backoffMs = RATE_BACKOFF_INITIAL_MS;
  private lastRateErrorAt: number | null = null;
  private lastAttempt: KeyShareMessage | null = null;

  // Replay guards
  private seenKeyShareNonces = new Set<string>();
  private seenChatNonces = new Set<string>();

  constructor(options: KeyShareOptions) {
    this.partyCode = options.partyCode;
    this.memberId = options.memberId;
    this.now = options.now;
    this.random = options.random;
    this.maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
    this.privateMode = options.privateMode ?? false;
    this.createKeyOnStart = options.createKey ?? false;
    this.ephemeral = generateKeyPair(this.random);
    if (options.initialKey !== undefined && options.initialKey !== null) {
      const key = Buffer.from(options.initialKey);
      if (key.length !== KEY_BYTES) throw new Error("initial key must be 32 bytes");
      const version = options.initialKeyVersion ?? 1;
      if (!Number.isInteger(version) || version < 1 || version > 255) {
        throw new Error("initial key version must be 1..255");
      }
      this.keys.push({ version, key, expiresAt: null });
    }
  }

  // ---------------------------------------------------------------------------
  // Queries

  holdsKey(): boolean {
    return this.keys.length > 0;
  }

  currentKeyVersion(): number | null {
    return this.keys.length > 0 ? this.keys[0].version : null;
  }

  currentSafetyCode(): { version: number; digits: number; code: string } | null {
    if (this.keys.length === 0) return null;
    const held = this.keys[0];
    const digits = safetyCodeNumber(held.key, this.partyCode, held.version);
    return { version: held.version, digits, code: formatSafetyCode(digits) };
  }

  knownPublicKey(memberId: string): KnownMemberKey | null {
    const entry = this.knownKeys.get(memberId);
    if (entry === undefined) return null;
    return { publicKey: Buffer.from(entry.publicKey), keyVersion: entry.keyVersion, verified: entry.verified };
  }

  isHost(): boolean {
    return this.hostId === this.memberId;
  }

  // ---------------------------------------------------------------------------
  // Lifecycle inputs

  start(members: RosterMember[]): Outputs {
    const outputs = emptyOutputs();
    if (this.stopped) return outputs;
    if (this.started) return outputs;
    this.started = true;
    this.installRoster(members);
    const now = this.now();

    if (this.keys.length === 0 && this.createKeyOnStart) {
      const key = Buffer.from(this.random(KEY_BYTES));
      if (key.length !== KEY_BYTES) throw new Error("random returned a short key");
      this.keys.push({ version: 1, key, expiresAt: null });
      this.recordKeyChange("created", 1, outputs);
    } else if (this.keys.length > 0) {
      this.recordKeyChange("initial", this.keys[0].version, outputs);
    }

    this.enqueueHello();
    if (this.keys.length === 0) {
      outputs.events.push({ type: "KeyNeeded" });
      this.helloStep = 0;
      this.helloNextAt = now + HELLO_RETRY_DELAYS_MS[0];
      this.noKeyReported = false;
    }
    this.flush(now, outputs);
    return outputs;
  }

  updateRoster(members: RosterMember[]): Outputs {
    const outputs = emptyOutputs();
    if (this.stopped) return outputs;
    const now = this.now();
    const previousIds = new Set(this.roster.keys());
    const previousHost = this.hostId;
    this.installRoster(members);
    const nextIds = new Set(this.roster.keys());

    const removed: string[] = [];
    for (const id of previousIds) if (!nextIds.has(id)) removed.push(id);
    for (const id of removed) {
      this.knownKeys.delete(id);
      this.pendingKeyBatch.delete(id);
      this.fallback.delete(id);
      this.refusedNotified.delete(id);
    }

    const newHost = this.hostId;
    const hostChanged =
      previousHost !== null && newHost !== null && previousHost !== newHost;

    if (hostChanged && newHost !== null) {
      if (newHost === this.memberId) {
        // Became host: ask for HELLOs, then rekey.
        this.migration = null;
        this.enqueueHelloRequest();
        if (this.holdsKey()) this.requestRekey(now);
      } else {
        this.migration = null;
        if (this.holdsKey()) {
          this.migration = {
            newHostId: newHost,
            rekeyAt: now + MIGRATION_SILENCE_MS + shannonRandomInt(this.random, 1001),
          };
        }
      }
    }

    const removedOther = removed.some((id) => id !== this.memberId);
    if (removedOther && this.isHost() && this.holdsKey()) {
      this.requestRekey(now);
    }

    this.flush(now, outputs);
    return outputs;
  }

  /** One timer tick: process due timers and flush rate-limited outbound frames. */
  tick(): Outputs {
    const outputs = emptyOutputs();
    if (this.stopped) return outputs;
    const now = this.now();

    this.pruneKeys(now);

    // 1. HELLO retries while we have no key.
    if (this.keys.length === 0 && this.helloNextAt !== null && now >= this.helloNextAt) {
      this.enqueueHello();
      this.helloStep += 1;
      if (this.helloStep >= HELLO_RETRY_DELAYS_MS.length) {
        this.helloNextAt = null;
        if (!this.noKeyReported) {
          this.noKeyReported = true;
          outputs.events.push({ type: "NoKey" });
        }
      } else {
        this.helloNextAt = now + HELLO_RETRY_DELAYS_MS[this.helloStep];
      }
    }

    // 2. Delayed HELLO answer to a HELLO_REQUEST.
    if (this.pendingHelloAt !== null && now >= this.pendingHelloAt) {
      this.pendingHelloAt = null;
      this.enqueueHello();
    }

    // 3. Host batch of key-less (or stale) requesters.
    if (
      this.isHost() &&
      this.holdsKey() &&
      this.keyBatchDue !== null &&
      now >= this.keyBatchDue
    ) {
      const targets: string[] = [];
      for (const id of this.pendingKeyBatch) {
        if (id === this.memberId || !this.roster.has(id)) continue;
        const known = this.knownKeys.get(id);
        if (known === undefined) continue;
        if (this.privateMode && !known.verified) continue;
        targets.push(id);
      }
      this.pendingKeyBatch.clear();
      this.keyBatchDue = null;
      if (targets.length > 0) {
        const current = this.keys[0];
        this.sendKeyForRecipients(targets, current.version, current.key);
      }
    }

    // 4. Fallback distributor for keyless joiners after 4 s of no KEY.
    for (const [joinerId, entry] of [...this.fallback]) {
      if (!this.roster.has(joinerId) || !this.holdsKey() || joinerId === this.memberId) {
        this.fallback.delete(joinerId);
        continue;
      }
      if (entry.sendAt === null) {
        if (now >= entry.checkAt) {
          entry.sendAt = now + shannonRandomInt(this.random, FALLBACK_DELAY_MAX_MS + 1);
        }
      }
      if (entry.sendAt !== null && now >= entry.sendAt) {
        this.fallback.delete(joinerId);
        const current = this.keys[0];
        this.sendKeyForRecipients([joinerId], current.version, current.key);
      }
    }

    // 5. Pending rekey (removal, host migration, became host).
    this.processRekey(now, outputs);

    // 6. Non-host key holder silence fallback after a host change.
    if (this.migration !== null) {
      if (
        this.migration.newHostId !== this.hostId ||
        this.hostId === this.memberId ||
        !this.holdsKey()
      ) {
        this.migration = null;
      } else if (now >= this.migration.rekeyAt) {
        this.migration = null;
        this.requestRekey(now);
      }
    }

    // 7. Relax the server rate-limit backoff after a quiet period.
    if (this.lastRateErrorAt !== null && now - this.lastRateErrorAt >= 10000) {
      this.backoffMs = RATE_BACKOFF_INITIAL_MS;
      this.lastRateErrorAt = null;
    }

    this.flush(now, outputs);
    return outputs;
  }

  /** A frame from the server ({type:"chat", enc:1, nonce, ct}) addressed from a member. */
  receiveFrame(fromMemberId: string, nonceText: string, ctText: string): ReceiveResult {
    const outputs = emptyOutputs();
    if (this.stopped) return { handled: false, outputs };
    const now = this.now();

    const parsed = parseCarrier(nonceText, ctText);
    if (parsed === null) return { handled: false, outputs };

    const replayKey = `${fromMemberId}|${nonceText}`;
    if (this.seenKeyShareNonces.has(replayKey)) {
      // Replayed carrier: consume and ignore.
      return { handled: true, outputs };
    }
    this.seenKeyShareNonces.add(replayKey);

    if (fromMemberId === this.memberId) {
      // Our own broadcast; the local state already changed when it was created.
      return { handled: true, outputs };
    }
    if (!this.roster.has(fromMemberId)) {
      return { handled: true, outputs };
    }

    const message = parsed.message;
    let handled = true;
    if (message.type === "hello") {
      handled = this.handleHello(fromMemberId, message, now, outputs);
    } else if (message.type === "hello_request") {
      this.handleHelloRequest(fromMemberId, now);
    } else {
      handled = this.handleKey(fromMemberId, message, now, outputs);
    }
    this.flush(now, outputs);
    return { handled, outputs };
  }

  /** Server error frame sent to this member: "chat_rate_limited" or "chat_too_long". */
  onServerError(error: string): Outputs {
    const outputs = emptyOutputs();
    if (this.stopped) return outputs;
    const now = this.now();
    if (error === "chat_rate_limited") {
      if (this.lastAttempt !== null) {
        this.outbox.unshift(this.lastAttempt);
        this.lastAttempt = null;
      }
      this.backoffMs = Math.min(this.backoffMs * 2, RATE_BACKOFF_MAX_MS);
      this.backoffUntil = now + this.backoffMs;
      this.lastRateErrorAt = now;
    } else if (error === "chat_too_long") {
      const last = this.lastAttempt;
      this.lastAttempt = null;
      if (last !== null && last.type === "key") {
        if (last.entries.length > 1) {
          const mid = Math.ceil(last.entries.length / 2);
          const first: KeyMessage = { ...last, entries: last.entries.slice(0, mid) };
          const second: KeyMessage = { ...last, entries: last.entries.slice(mid) };
          this.outbox.unshift(first, second);
        } else {
          outputs.events.push({
            type: "KeyTooLong",
            memberId: last.entries[0].recipientMemberId,
          });
        }
      }
    }
    this.flush(now, outputs);
    return outputs;
  }

  setPrivateMode(enabled: boolean): Outputs {
    this.privateMode = enabled;
    return emptyOutputs();
  }

  /** Local leave: discard private keys, room keys and pending state (best effort). */
  leave(): void {
    if (this.stopped) return;
    this.stopped = true;
    zeroize(this.ephemeral.privateKey);
    zeroize(this.ephemeral.publicKey);
    for (const held of this.keys) zeroize(held.key);
    this.keys = [];
    this.knownKeys.clear();
    this.roster.clear();
    this.outbox = [];
    this.fallback.clear();
    this.pendingKeyBatch.clear();
    this.pendingRekey = null;
    this.migration = null;
    this.seenKeyShareNonces.clear();
    this.seenChatNonces.clear();
    this.lastAttempt = null;
  }

  // ---------------------------------------------------------------------------
  // Chat helpers (unchanged chat format, tries newest then previous key)

  encryptChat(plaintext: string): { nonce: string; ct: string } {
    if (this.stopped || this.keys.length === 0) throw new Error("no room key");
    const nonce = generateChatNonce(this.random);
    const ct = sealChat(this.keys[0].key, plaintext, nonce, this.partyCode, this.memberId);
    return { nonce: b64urlEncode(nonce), ct: b64urlEncode(ct) };
  }

  decryptChat(senderMemberId: string, nonceText: string, ctText: string): string | null {
    if (this.stopped) return null;
    const now = this.now();
    this.pruneKeys(now);
    if (this.seenChatNonces.has(nonceText)) return null;
    const nonce = b64urlDecode(nonceText);
    const ct = b64urlDecode(ctText);
    if (nonce === null || ct === null || nonce.length !== NONCE_BYTES || ct.length < 17) {
      return null;
    }
    for (const held of [...this.keys].sort((a, b) => b.version - a.version)) {
      if (held.expiresAt !== null && held.expiresAt <= now) continue;
      const plaintext = openChat(held.key, nonce, ct, this.partyCode, senderMemberId);
      if (plaintext !== null) {
        this.seenChatNonces.add(nonceText);
        return plaintext;
      }
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Internal helpers

  private installRoster(members: RosterMember[]): void {
    const next = new Map<string, RosterMember>();
    for (const member of members) next.set(member.memberId, { ...member });
    this.roster = next;
    let host: string | null = null;
    for (const member of members) {
      if (member.isHost) {
        host = member.memberId;
        break;
      }
    }
    this.hostId = host;
  }

  private pruneKeys(now: number): void {
    if (this.keys.length <= 1) return;
    const kept: HeldKey[] = [this.keys[0]];
    for (let i = 1; i < this.keys.length; i += 1) {
      const held = this.keys[i];
      if (held.expiresAt !== null && held.expiresAt > now) {
        kept.push(held);
      } else {
        zeroize(held.key);
      }
    }
    this.keys = kept;
  }

  private recordKeyChange(reason: KeyChangeReason, version: number, outputs: Outputs): void {
    outputs.keyChanges.push({ version, reason });
    outputs.events.push({ type: "KeyChanged", version, reason });
    const code = this.currentSafetyCode();
    if (code !== null) {
      outputs.events.push({
        type: "SafetyCode",
        version: code.version,
        digits: code.digits,
        code: code.code,
      });
    }
  }

  private enqueue(message: KeyShareMessage): void {
    this.outbox.push(message);
  }

  private enqueueHello(): void {
    if (this.stopped) return;
    if (this.keys.length > 0) {
      const current = this.keys[0];
      const proof = roomKeyProof(
        current.key,
        this.partyCode,
        this.memberId,
        this.ephemeral.publicKey,
      );
      this.enqueue({
        type: "hello",
        publicKey: Buffer.from(this.ephemeral.publicKey),
        keyVersion: current.version,
        proof,
      });
    } else {
      this.enqueue({
        type: "hello",
        publicKey: Buffer.from(this.ephemeral.publicKey),
        keyVersion: 0,
        proof: Buffer.alloc(PROOF_BYTES),
      });
    }
  }

  private enqueueHelloRequest(): void {
    this.enqueue({ type: "hello_request" });
  }

  private flush(now: number, outputs: Outputs): void {
    this.pruneSentTimes(now);
    while (this.outbox.length > 0) {
      if (now < this.backoffUntil) break;
      if (this.sentTimes.length >= RATE_MAX_FRAMES) break;
      const message = this.outbox.shift()!;
      const nonce = generateKeyShareNonce(this.random);
      const ct = encodeMessage(message);
      this.sentTimes.push(now);
      this.lastAttempt = message;
      outputs.frames.push({
        nonce: b64urlEncode(nonce),
        ct: b64urlEncode(ct),
        message,
      });
    }
  }

  private pruneSentTimes(now: number): void {
    while (this.sentTimes.length > 0 && now - this.sentTimes[0] >= RATE_WINDOW_MS) {
      this.sentTimes.shift();
    }
  }

  private handleHelloRequest(senderId: string, now: number): void {
    if (!this.roster.has(senderId)) return;
    const delay = shannonRandomInt(this.random, HELLO_REQUEST_ANSWER_MAX_MS + 1);
    const at = now + delay;
    if (this.pendingHelloAt === null || at < this.pendingHelloAt) this.pendingHelloAt = at;
  }

  private handleHello(
    senderId: string,
    message: Extract<KeyShareMessage, { type: "hello" }>,
    now: number,
    outputs: Outputs,
  ): boolean {
    if (!isValidPublicKey(message.publicKey)) return false;

    if (message.keyVersion === 0) {
      this.knownKeys.set(senderId, {
        publicKey: Buffer.from(message.publicKey),
        keyVersion: 0,
        verified: false,
      });
      if (this.isHost() && this.holdsKey()) {
        if (this.privateMode) {
          if (!this.refusedNotified.has(senderId)) {
            this.refusedNotified.add(senderId);
            outputs.events.push({
              type: "KeyRefused",
              memberId: senderId,
              reason: "needs_invite_link",
            });
          }
        } else {
          this.pendingKeyBatch.add(senderId);
          if (this.keyBatchDue === null) this.keyBatchDue = now + HELLO_BATCH_MS;
        }
      } else if (this.holdsKey() && !this.isHost()) {
        if (!this.fallback.has(senderId)) {
          this.fallback.set(senderId, { checkAt: now + KEY_ANSWER_TIMEOUT_MS, sendAt: null });
        }
      }
      return true;
    }

    // A HELLO that claims to hold a key must carry a valid proof.
    let verified = false;
    const held = this.keys.find((k) => k.version === message.keyVersion);
    if (held !== undefined) {
      verified = verifyRoomKeyProof(
        message.proof,
        held.key,
        this.partyCode,
        senderId,
        message.publicKey,
      );
      if (!verified) {
        // Verification failed: treat the frame as ordinary chat ciphertext.
        return false;
      }
    } else {
      for (const key of this.keys) {
        if (
          verifyRoomKeyProof(
            message.proof,
            key.key,
            this.partyCode,
            senderId,
            message.publicKey,
          )
        ) {
          verified = true;
          break;
        }
      }
      if (!verified) {
        if (this.privateMode && this.isHost()) return false;
        // We hold no matching old version; accept the public key as unverified.
      }
    }

    this.knownKeys.set(senderId, {
      publicKey: Buffer.from(message.publicKey),
      keyVersion: message.keyVersion,
      verified,
    });
    this.refusedNotified.delete(senderId);
    // A proof HELLO means the member has a key; no fallback is needed.
    this.fallback.delete(senderId);

    if (this.isHost() && this.holdsKey()) {
      const currentVersion = this.keys[0].version;
      const allowed = !this.privateMode || verified;
      if (allowed && message.keyVersion < currentVersion) {
        // The member holds an older key (for example an old invite link).
        this.pendingKeyBatch.add(senderId);
        if (this.keyBatchDue === null) this.keyBatchDue = now + HELLO_BATCH_MS;
      }
    }
    return true;
  }

  private handleKey(
    senderId: string,
    message: KeyMessage,
    now: number,
    outputs: Outputs,
  ): boolean {
    const currentVersion = this.keys.length > 0 ? this.keys[0].version : 0;

    for (const entry of message.entries) {
      this.fallback.delete(entry.recipientMemberId);
      this.pendingKeyBatch.delete(entry.recipientMemberId);
    }
    if (message.keyVersion > currentVersion) {
      // Somebody rekeyed; a pending host-silence fallback is no longer needed.
      this.migration = null;
    }

    const entry = message.entries.find((e) => e.recipientMemberId === this.memberId);
    if (entry === undefined) return true;
    if (message.keyVersion <= currentVersion) return true;

    const roomKey = unwrapRoomKey({
      wrapped: entry.wrapped,
      nonce: entry.nonce,
      keyVersion: message.keyVersion,
      partyCode: this.partyCode,
      distributorMemberId: senderId,
      recipientMemberId: this.memberId,
      recipientPrivateKey: this.ephemeral.privateKey,
      distributorPublicKey: message.distributorPublicKey,
    });
    if (roomKey === null) return false;

    // Install the new key and keep the previous one for 30 s.
    if (this.keys.length > 0 && this.keys[0].expiresAt === null) {
      this.keys[0].expiresAt = now + KEY_GRACE_MS;
    }
    this.keys.unshift({ version: message.keyVersion, key: roomKey, expiresAt: null });
    this.migration = null;
    this.helloNextAt = null;
    this.noKeyReported = false;
    outputs.events.push({ type: "KeyReceived", version: message.keyVersion });
    this.recordKeyChange("received", message.keyVersion, outputs);
    return true;
  }

  private requestRekey(now: number): void {
    if (!this.holdsKey() || this.pendingRekey !== null) return;
    const rateNotBefore =
      this.lastRekeyAt === null
        ? now
        : Math.max(now, this.lastRekeyAt + REKEY_MIN_INTERVAL_MS);
    const unknown = this.unknownMembers();
    let waitDeadline: number | null = null;
    if (unknown.length > 0) {
      this.enqueueHelloRequest();
      waitDeadline = now + REKEY_UNKNOWN_WAIT_MS;
    }
    this.pendingRekey = { requestedAt: now, rateNotBefore, waitDeadline };
  }

  private unknownMembers(): string[] {
    const unknown: string[] = [];
    for (const id of this.roster.keys()) {
      if (id === this.memberId) continue;
      if (!this.knownKeys.has(id)) unknown.push(id);
    }
    return unknown;
  }

  private processRekey(now: number, outputs: Outputs): void {
    if (this.pendingRekey === null || !this.holdsKey()) return;
    const unknown = this.unknownMembers();
    let readyAt = this.pendingRekey.rateNotBefore;
    if (unknown.length > 0 && this.pendingRekey.waitDeadline !== null) {
      readyAt = Math.max(readyAt, this.pendingRekey.waitDeadline);
    }
    if (now < readyAt) return;
    this.executeRekey(now, outputs);
  }

  private executeRekey(now: number, outputs: Outputs): void {
    const current = this.keys[0];
    const version = current === undefined ? 1 : current.version + 1;
    this.pendingRekey = null;
    if (version > 255) return;
    const key = Buffer.from(this.random(KEY_BYTES));
    if (key.length !== KEY_BYTES) throw new Error("random returned a short key");

    if (current !== undefined) current.expiresAt = now + KEY_GRACE_MS;
    this.keys.unshift({ version, key, expiresAt: null });
    this.lastRekeyAt = now;
    this.pendingKeyBatch.clear();
    this.keyBatchDue = null;

    const targets: string[] = [];
    for (const id of this.roster.keys()) {
      if (id === this.memberId) continue;
      const known = this.knownKeys.get(id);
      if (known === undefined) continue;
      if (this.privateMode && !known.verified) continue;
      targets.push(id);
    }
    if (targets.length > 0) this.sendKeyForRecipients(targets, version, key);
    this.recordKeyChange("distributed", version, outputs);
  }

  private sendKeyForRecipients(recipientIds: string[], version: number, key: Buffer): void {
    interface EntrySpec {
      id: string;
      publicKey: Buffer;
      size: number;
    }
    const specs: EntrySpec[] = [];
    for (const id of recipientIds) {
      if (id === this.memberId) continue;
      const known = this.knownKeys.get(id);
      if (known === undefined) continue;
      specs.push({ id, publicKey: known.publicKey, size: entryByteLength(id) });
    }
    if (specs.length === 0) return;

    // Pack entries into frames that fit chat_e2ee_max_bytes.
    const budget = Math.max(1, this.maxFrameBytes - KEY_HEADER_BYTES);
    const groups: EntrySpec[][] = [];
    let group: EntrySpec[] = [];
    let groupBytes = 0;
    for (const spec of specs) {
      if (
        group.length > 0 &&
        (groupBytes + spec.size > budget || group.length >= RATE_MAX_ENTRIES_PER_FRAME)
      ) {
        groups.push(group);
        group = [];
        groupBytes = 0;
      }
      group.push(spec);
      groupBytes += spec.size;
    }
    if (group.length > 0) groups.push(group);

    for (const entriesSpec of groups) {
      const ephemeral = generateKeyPair(this.random);
      const entries = entriesSpec.map((spec) => {
        const nonce = Buffer.from(this.random(NONCE_BYTES));
        if (nonce.length !== NONCE_BYTES) throw new Error("random returned a short nonce");
        const wrapped = wrapRoomKey({
          roomKey: key,
          keyVersion: version,
          partyCode: this.partyCode,
          distributorMemberId: this.memberId,
          recipientMemberId: spec.id,
          distributorEphemeralPrivateKey: ephemeral.privateKey,
          recipientPublicKey: spec.publicKey,
          nonce,
        });
        return { recipientMemberId: spec.id, nonce, wrapped };
      });
      zeroize(ephemeral.privateKey);
      this.enqueue({
        type: "key",
        keyVersion: version,
        distributorPublicKey: Buffer.from(ephemeral.publicKey),
        entries,
      });
    }
  }
}
