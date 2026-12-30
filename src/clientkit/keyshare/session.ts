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
  MAX_POLICY_SEQ,
  parseCarrier,
  POLICY_ASK,
  POLICY_AUTO,
  POLICY_PRIVATE,
  REFUSE_DECLINED,
  REFUSE_OTHER,
  REFUSE_PRIVATE_ROOM,
  type KeyMessage,
  type KeyShareMessage,
  type PolicyCode,
  type PolicyMessage,
  type RefuseReasonCode,
} from "./wire.js";

export type RandomSource = (length: number) => Uint8Array;

export interface RosterMember {
  memberId: string;
  isHost: boolean;
  connected?: boolean;
  displayName?: string;
}

/** Host distribution setting. Default is "auto". */
export type DistributionPolicy = "auto" | "ask" | "private";

/** Every timing constant used by the session. */
export interface KeyShareTiming {
  /** Delays before the five HELLO resends of a member without a key. */
  helloRetryDelaysMs: readonly number[];
  helloBatchMs: number;
  helloRequestAnswerMaxMs: number;
  /** Base delay of the deterministic rekey/serve ladder: rank 0 waits 1x, rank 1 waits 2x, ... */
  ladderStepMs: number;
  /** Jitter added inside one ladder rank: random 0..ladderJitterMaxMs. */
  ladderJitterMaxMs: number;
  rekeyUnknownWaitMs: number;
  rekeyMinIntervalMs: number;
  keyGraceMs: number;
  refuseCooldownMs: number;
  askTimeoutMs: number;
  /** Window for same-version tie-break: adopt the smaller distributor member id. */
  tieWindowMs: number;
  rateWindowMs: number;
  rateMaxFrames: number;
  rateBackoffInitialMs: number;
  rateBackoffMaxMs: number;
  rateBackoffResetMs: number;
  /** Shared token bucket for all chat-carrying frames. */
  tokenBurst: number;
  tokenRefillPerSecond: number;
}

export const DEFAULT_TIMING: Readonly<KeyShareTiming> = Object.freeze({
  helloRetryDelaysMs: Object.freeze([3000, 3000, 6000, 6000, 12000]),
  helloBatchMs: 500,
  helloRequestAnswerMaxMs: 1500,
  ladderStepMs: 2000,
  ladderJitterMaxMs: 200,
  rekeyUnknownWaitMs: 3000,
  rekeyMinIntervalMs: 2000,
  keyGraceMs: 30000,
  refuseCooldownMs: 60000,
  askTimeoutMs: 60000,
  tieWindowMs: 5000,
  rateWindowMs: 5000,
  rateMaxFrames: 3,
  rateBackoffInitialMs: 1000,
  rateBackoffMaxMs: 8000,
  rateBackoffResetMs: 10000,
  tokenBurst: 5,
  tokenRefillPerSecond: 0.7,
});

export const DEFAULT_MAX_FRAME_BYTES = 1280;
/** Key sharing needs chat_e2ee_max_bytes of at least 256 on the server. */
export const MIN_SERVER_FRAME_BYTES = 256;
export const MAX_KEY_VERSION = 255;
export const RATE_MAX_ENTRIES_PER_FRAME = 255;

// Keep the K1 names available as aliases of the defaults.
export const HELLO_RETRY_DELAYS_MS = DEFAULT_TIMING.helloRetryDelaysMs;
export const HELLO_BATCH_MS = DEFAULT_TIMING.helloBatchMs;
export const HELLO_REQUEST_ANSWER_MAX_MS = DEFAULT_TIMING.helloRequestAnswerMaxMs;
export const REKEY_LADDER_STEP_MS = DEFAULT_TIMING.ladderStepMs;
export const REKEY_LADDER_JITTER_MAX_MS = DEFAULT_TIMING.ladderJitterMaxMs;
export const REKEY_UNKNOWN_WAIT_MS = DEFAULT_TIMING.rekeyUnknownWaitMs;
export const REKEY_MIN_INTERVAL_MS = DEFAULT_TIMING.rekeyMinIntervalMs;
export const KEY_GRACE_MS = DEFAULT_TIMING.keyGraceMs;
export const RATE_WINDOW_MS = DEFAULT_TIMING.rateWindowMs;
export const RATE_MAX_FRAMES = DEFAULT_TIMING.rateMaxFrames;
export const RATE_BACKOFF_INITIAL_MS = DEFAULT_TIMING.rateBackoffInitialMs;
export const RATE_BACKOFF_MAX_MS = DEFAULT_TIMING.rateBackoffMaxMs;
export const DEFAULT_TOKEN_BURST = DEFAULT_TIMING.tokenBurst;
export const DEFAULT_TOKEN_REFILL_PER_SECOND = DEFAULT_TIMING.tokenRefillPerSecond;

export interface KeyShareOptions {
  partyCode: string;
  memberId: string;
  now: () => number;
  random: RandomSource;
  /** Largest accepted decoded chat ciphertext: chat_e2ee_max_bytes, default 1280. */
  maxFrameBytes?: number;
  /** Host distribution policy, default "auto". Only applies while this member is the host. */
  policy?: DistributionPolicy;
  /** Timing overrides; every unspecified field uses DEFAULT_TIMING. */
  timing?: Partial<KeyShareTiming>;
  /** Room key learned from the invite link fragment ("#k="). */
  initialKey?: Uint8Array | null;
  /** Key version from the invite link; omit (or 0) when the version is unknown. */
  initialKeyVersion?: number;
  /** Creator flow: make key version 1 on start when no key is present. */
  createKey?: boolean;
}

export type KeyChangeReason = "created" | "initial" | "distributed" | "received";

export type RefuseReasonName = "needs_invite_link" | "declined" | "other";

export function refuseReasonName(reason: RefuseReasonCode): RefuseReasonName {
  if (reason === REFUSE_PRIVATE_ROOM) return "needs_invite_link";
  if (reason === REFUSE_DECLINED) return "declined";
  return "other";
}

function policyToCode(policy: DistributionPolicy): PolicyCode {
  if (policy === "ask") return POLICY_ASK;
  if (policy === "private") return POLICY_PRIVATE;
  return POLICY_AUTO;
}

function policyFromCode(code: PolicyCode): DistributionPolicy {
  if (code === POLICY_ASK) return "ask";
  if (code === POLICY_PRIVATE) return "private";
  return "auto";
}

export type KeyShareEvent =
  | { type: "KeyNeeded" }
  | { type: "KeyReceived"; version: number }
  | { type: "SafetyCode"; version: number; digits: number; code: string }
  | { type: "NoKey" }
  | { type: "KeyChanged"; version: number; reason: KeyChangeReason }
  | {
      type: "KeyRefused";
      memberId: string;
      reason: RefuseReasonName;
      reasonCode: RefuseReasonCode;
    }
  | { type: "KeyRequested"; memberId: string; displayName: string }
  | { type: "KeyTooLong"; memberId: string }
  | { type: "ServerLimitTooLow" }
  | { type: "KeyVersionLimit" }
  | { type: "PolicyChanged"; policy: DistributionPolicy }
  | { type: "PolicyDefaulted" }
  | { type: "PolicySeqLimit" };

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

/** A chat frame request. Send it only after release() returns true. */
export interface ChatFrameRequest {
  nonce: string;
  ct: string;
  release(): boolean;
}

interface HeldKey {
  /** 0 means the key came from an invite link and the version is not known yet. */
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

interface LadderEntry {
  kind: "serve" | "migration";
  targetId: string;
  versionAtStart: number;
  fireAt: number;
}

interface PendingAsk {
  requestedAt: number;
  expiresAt: number;
}

function emptyOutputs(): Outputs {
  return { frames: [], events: [], keyChanges: [] };
}

function isZeroBytes(bytes: Uint8Array): boolean {
  for (const byte of bytes) if (byte !== 0) return false;
  return true;
}

export class KeyShareSession {
  readonly partyCode: string;
  readonly memberId: string;
  readonly timing: Readonly<KeyShareTiming>;
  private readonly now: () => number;
  private readonly random: RandomSource;
  private maxFrameBytes: number;

  private policy: DistributionPolicy;
  /** Last accepted room policy from the current host, or null when none was seen. */
  private roomPolicyValue: DistributionPolicy | null = null;
  /** Highest policySeq seen or sent. Capped at MAX_POLICY_SEQ (65535). */
  private policyCounter = 0;
  private policySeqLimitReported = false;
  private createKeyOnStart: boolean;

  private ephemeral: KeyPair;
  /** Newest first; index 0 is the current version. */
  private keys: HeldKey[] = [];
  private roster = new Map<string, RosterMember>();
  private hostId: string | null = null;
  private knownKeys = new Map<string, KnownMemberKey>();
  /** Member ids that passed current-key proof or received a key from this host. */
  private admitted = new Set<string>();

  private started = false;
  private stopped = false;

  // HELLO state
  private helloNextAt: number | null = null;
  private helloStep = 0;
  private noKeyReported = false;
  private pendingHelloAt: number | null = null;
  private refusedByServer = false;

  // Host batching, refusal cooldown and ask mode
  private pendingKeyBatch = new Set<string>();
  private keyBatchDue: number | null = null;
  private refusedSentAt = new Map<string, number>();
  private pendingAsk = new Map<string, PendingAsk>();

  // Deterministic rekey / serve ladder and same-version tie-break
  private ladders: LadderEntry[] = [];
  private currentDistributor: string | null = null;
  private currentInstalledAt = 0;

  // Rekey state
  private lastRekeyAt: number | null = null;
  private pendingRekey: PendingRekey | null = null;
  private versionLimitReported = false;
  private limitTooLow = false;

  // Shared outgoing budget: one token bucket and one key-sharing rate window.
  private tokens: number;
  private tokenLast: number;
  private keySentTimes: number[] = [];
  private outbox: KeyShareMessage[] = [];
  private pendingChat: ChatFrameRequest[] = [];
  private backoffUntil = 0;
  private backoffMs: number;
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
    this.policy = options.policy ?? "auto";
    this.timing = Object.freeze({ ...DEFAULT_TIMING, ...(options.timing ?? {}) });
    this.createKeyOnStart = options.createKey ?? false;
    this.tokens = this.timing.tokenBurst;
    this.tokenLast = this.now();
    this.backoffMs = this.timing.rateBackoffInitialMs;
    this.ephemeral = generateKeyPair(this.random);
    if (options.initialKey !== undefined && options.initialKey !== null) {
      const key = Buffer.from(options.initialKey);
      if (key.length !== KEY_BYTES) throw new Error("initial key must be 32 bytes");
      const version = options.initialKeyVersion ?? 0;
      if (!Number.isInteger(version) || version < 0 || version > MAX_KEY_VERSION) {
        throw new Error("initial key version must be 0..255");
      }
      this.keys.push({ version, key, expiresAt: null });
    }
  }

  // ---------------------------------------------------------------------------
  // Queries

  holdsKey(): boolean {
    return this.keys.length > 0;
  }

  /** Current key version, or null when there is no key or the version is unknown. */
  currentKeyVersion(): number | null {
    if (this.keys.length === 0) return null;
    const version = this.keys[0].version;
    return version === 0 ? null : version;
  }

  currentSafetyCode(): { version: number; digits: number; code: string } | null {
    if (this.keys.length === 0) return null;
    const held = this.keys[0];
    if (held.version < 1) return null;
    const digits = safetyCodeNumber(held.key, this.partyCode, held.version);
    return { version: held.version, digits, code: formatSafetyCode(digits) };
  }

  knownPublicKey(memberId: string): KnownMemberKey | null {
    const entry = this.knownKeys.get(memberId);
    if (entry === undefined) return null;
    return {
      publicKey: Buffer.from(entry.publicKey),
      keyVersion: entry.keyVersion,
      verified: entry.verified,
    };
  }

  isAdmitted(memberId: string): boolean {
    return this.admitted.has(memberId);
  }

  isHost(): boolean {
    return this.hostId === this.memberId;
  }

  policyName(): DistributionPolicy {
    return this.policy;
  }

  /** Read-only room policy learned from the current host, or null when none was seen. */
  roomPolicy(): DistributionPolicy | null {
    return this.roomPolicyValue;
  }

  /** Highest policySeq seen or sent. */
  policySeq(): number {
    return this.policyCounter;
  }

  // ---------------------------------------------------------------------------
  // Lifecycle inputs

  start(members: RosterMember[]): Outputs {
    const outputs = emptyOutputs();
    if (this.stopped) return outputs;
    if (this.started) return outputs;
    this.started = true;
    this.installRoster(members);
    if (this.isHost()) {
      // The initial host starts its policy serial at 1 so (c) announcements
      // are newer than the receivers' initial value 0.
      if (this.policyCounter === 0) this.policyCounter = 1;
      if (this.roomPolicyValue === null) this.roomPolicyValue = this.policy;
    }
    const now = this.now();

    if (this.keys.length === 0 && this.createKeyOnStart) {
      const key = Buffer.from(this.random(KEY_BYTES));
      if (key.length !== KEY_BYTES) throw new Error("random returned a short key");
      this.keys.push({ version: 1, key, expiresAt: null });
      this.currentDistributor = this.memberId;
      this.currentInstalledAt = now;
      this.recordKeyChange("created", 1, outputs);
    } else if (this.keys.length > 0) {
      if (this.keys[0].version >= 1) {
        this.recordKeyChange("initial", this.keys[0].version, outputs);
      }
    }

    this.enqueueHello();
    if (this.keys.length === 0) {
      outputs.events.push({ type: "KeyNeeded" });
      this.helloStep = 0;
      this.helloNextAt = now + this.timing.helloRetryDelaysMs[0];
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
      this.admitted.delete(id);
      this.refusedSentAt.delete(id);
      this.pendingAsk.delete(id);
      this.ladders = this.ladders.filter((entry) => entry.targetId !== id);
    }

    const newHost = this.hostId;
    const hostChanged =
      previousHost !== null && newHost !== null && previousHost !== newHost;

    if (hostChanged && newHost !== null) {
      // A new host change replaces any older migration ladder.
      this.ladders = this.ladders.filter((entry) => entry.kind !== "migration");
      if (newHost === this.memberId) {
        this.migratePolicyAsHost(outputs);
        this.enqueueHelloRequest();
        if (this.holdsKey()) this.requestRekey(now);
      } else if (this.holdsKey()) {
        this.scheduleLadder("migration", newHost, now);
      }
    }

    const removedOther = removed.some((id) => id !== this.memberId);
    if (removedOther && this.isHost() && this.holdsKey()) {
      this.requestRekey(now);
    }

    this.flush(now, outputs);
    return outputs;
  }

  /** One timer tick: process due timers and flush the shared outgoing budget. */
  tick(): Outputs {
    const outputs = emptyOutputs();
    if (this.stopped) return outputs;
    const now = this.now();

    this.pruneKeys(now);

    // 1. HELLO retries while we have no key and were not refused.
    if (
      this.keys.length === 0 &&
      !this.refusedByServer &&
      this.helloNextAt !== null &&
      now >= this.helloNextAt
    ) {
      this.enqueueHello();
      this.helloStep += 1;
      if (this.helloStep >= this.timing.helloRetryDelaysMs.length) {
        this.helloNextAt = null;
        if (!this.noKeyReported) {
          this.noKeyReported = true;
          outputs.events.push({ type: "NoKey" });
        }
      } else {
        this.helloNextAt = now + this.timing.helloRetryDelaysMs[this.helloStep];
      }
    }

    // 2. Delayed HELLO answer to a HELLO_REQUEST.
    if (this.pendingHelloAt !== null && now >= this.pendingHelloAt) {
      this.pendingHelloAt = null;
      this.enqueueHello();
    }

    // 3. ASK mode: auto-deny requests that wait longer than askTimeoutMs.
    for (const [id, pending] of [...this.pendingAsk]) {
      if (now >= pending.expiresAt) {
        this.pendingAsk.delete(id);
        this.knownKeys.delete(id);
        this.sendRefuse(id, REFUSE_DECLINED, now, outputs);
      }
    }

    // 4. Host batch of requesters.
    if (
      this.isHost() &&
      this.holdsKey() &&
      !this.limitTooLow &&
      this.keyBatchDue !== null &&
      now >= this.keyBatchDue
    ) {
      const targets: string[] = [];
      for (const id of this.pendingKeyBatch) {
        if (id === this.memberId || !this.roster.has(id)) continue;
        if (this.knownKeys.get(id) === undefined) continue;
        targets.push(id);
      }
      this.pendingKeyBatch.clear();
      this.keyBatchDue = null;
      if (targets.length > 0) {
        const current = this.keys[0];
        this.sendKeyForRecipients(targets, current.version < 1 ? 1 : current.version, current.key);
        // (c) Tell the batch the current mode, right after the KEY frames.
        this.queueBatchPolicy(now);
      }
    }

    // 5. Deterministic rekey / serve ladder.
    if (this.ladders.length > 0) {
      for (const entry of [...this.ladders]) {
        if (now < entry.fireAt) continue;
        this.ladders = this.ladders.filter((value) => value !== entry);
        if (this.limitTooLow || !this.holdsKey()) continue;
        if (entry.kind === "serve") {
          if (!this.roster.has(entry.targetId) || entry.targetId === this.memberId) continue;
          const known = this.knownKeys.get(entry.targetId);
          if (known === undefined) continue;
          if (this.isHost() && this.policy !== "auto" && !this.admitted.has(entry.targetId)) {
            continue;
          }
          const current = this.keys[0];
          this.sendKeyForRecipients([entry.targetId], current.version, current.key);
        } else {
          if (entry.targetId !== this.hostId || this.isHost() || !this.holdsKey()) continue;
          this.requestRekey(now);
        }
      }
    }

    // 6. Pending rekey (removal, host migration, became host).
    this.processRekey(now, outputs);

    // 7. Relax the server rate-limit backoff after a quiet period.
    if (
      this.lastRateErrorAt !== null &&
      now - this.lastRateErrorAt >= this.timing.rateBackoffResetMs
    ) {
      this.backoffMs = this.timing.rateBackoffInitialMs;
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
      return { handled: true, outputs };
    }
    this.seenKeyShareNonces.add(replayKey);

    if (fromMemberId === this.memberId) {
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
    } else if (message.type === "refuse") {
      this.handleRefuse(message.reason, outputs);
    } else if (message.type === "policy") {
      this.handlePolicy(fromMemberId, message, outputs);
    } else if (message.type === "unknown") {
      // Valid version byte with an unknown type: consumed and ignored.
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
      // Empty the shared bucket and back off both key-sharing and chat frames.
      this.refillTokens(now);
      this.tokens = 0;
      if (this.lastAttempt !== null) {
        this.outbox.unshift(this.lastAttempt);
        this.lastAttempt = null;
      }
      this.backoffMs = Math.min(this.backoffMs * 2, this.timing.rateBackoffMaxMs);
      this.backoffUntil = now + this.backoffMs;
      this.lastRateErrorAt = now;
    } else if (error === "chat_too_long") {
      const last = this.lastAttempt;
      this.lastAttempt = null;
      if (last !== null && last.type === "hello") {
        // The server limit is below the 256-byte key-sharing floor.
        this.limitTooLow = true;
        this.outbox = [];
        this.pendingKeyBatch.clear();
        this.keyBatchDue = null;
        this.pendingAsk.clear();
        this.ladders = [];
        this.helloNextAt = null;
        this.pendingHelloAt = null;
        outputs.events.push({ type: "ServerLimitTooLow" });
      } else if (last !== null && last.type === "key") {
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

  /** Host policy change. The current host sends POLICY with policySeq + 1. */
  setPolicy(policy: DistributionPolicy): Outputs {
    const outputs = emptyOutputs();
    if (this.stopped) return outputs;
    if (!this.isHost()) {
      // Only the host announces. A later host migration adopts roomPolicy.
      this.policy = policy;
      return outputs;
    }
    if (this.policy === policy) return outputs;
    this.policy = policy;
    this.announcePolicy(outputs);
    this.flush(this.now(), outputs);
    return outputs;
  }

  /** K1 compatibility wrapper: true maps to "private", false to "auto". */
  setPrivateMode(enabled: boolean): Outputs {
    return this.setPolicy(enabled ? "private" : "auto");
  }

  /** ASK mode: allow a pending member. All allowed members share one KEY batch. */
  allow(memberId: string): Outputs {
    const outputs = emptyOutputs();
    if (this.stopped) return outputs;
    const now = this.now();
    const pending = this.pendingAsk.get(memberId);
    if (pending === undefined) return outputs;
    this.pendingAsk.delete(memberId);
    if (!this.roster.has(memberId) || memberId === this.memberId) return outputs;
    this.pendingKeyBatch.add(memberId);
    if (this.keyBatchDue === null) this.keyBatchDue = now + this.timing.helloBatchMs;
    this.flush(now, outputs);
    return outputs;
  }

  /** ASK mode: deny a pending member. Sends REFUSE reason 2 (once per cooldown). */
  deny(memberId: string): Outputs {
    const outputs = emptyOutputs();
    if (this.stopped) return outputs;
    const now = this.now();
    if (!this.pendingAsk.has(memberId)) return outputs;
    this.pendingAsk.delete(memberId);
    this.knownKeys.delete(memberId);
    this.sendRefuse(memberId, REFUSE_DECLINED, now, outputs);
    this.flush(now, outputs);
    return outputs;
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
    this.admitted.clear();
    this.roster.clear();
    this.outbox = [];
    this.pendingChat = [];
    this.pendingKeyBatch.clear();
    this.pendingAsk.clear();
    this.ladders = [];
    this.pendingRekey = null;
    this.refusedSentAt.clear();
    this.roomPolicyValue = null;
    this.policyCounter = 0;
    this.seenKeyShareNonces.clear();
    this.seenChatNonces.clear();
    this.lastAttempt = null;
  }

  // ---------------------------------------------------------------------------
  // Chat helpers: the same frame format as before, now through the shared budget.

  encryptChat(plaintext: string): ChatFrameRequest {
    if (this.stopped || this.keys.length === 0) throw new Error("no room key");
    const nonce = generateChatNonce(this.random);
    const ct = sealChat(this.keys[0].key, plaintext, nonce, this.partyCode, this.memberId);
    const request: ChatFrameRequest = {
      nonce: b64urlEncode(nonce),
      ct: b64urlEncode(ct),
      release: () => this.releaseChat(request),
    };
    this.pendingChat.push(request);
    return request;
  }

  private releaseChat(request: ChatFrameRequest): boolean {
    if (this.stopped) return false;
    if (this.pendingChat.length === 0 || this.pendingChat[0] !== request) return false;
    const now = this.now();
    this.refillTokens(now);
    if (now < this.backoffUntil) return false;
    // Key-sharing frames have priority while any are waiting to go out.
    if (this.outbox.length > 0) return false;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    this.pendingChat.shift();
    this.lastAttempt = null;
    return true;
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
    const kept: HeldKey[] = [];
    for (const held of this.keys) {
      if (held === this.keys[0]) {
        kept.push(held);
      } else if (held.expiresAt !== null && held.expiresAt > now) {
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
        // 0 means "I hold a key but do not know its version" (invite link joiner).
        keyVersion: current.version >= 1 ? current.version : 0,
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

  private refillTokens(now: number): void {
    const elapsed = Math.max(0, now - this.tokenLast);
    if (elapsed > 0) {
      this.tokens = Math.min(
        this.timing.tokenBurst,
        this.tokens + (elapsed / 1000) * this.timing.tokenRefillPerSecond,
      );
      this.tokenLast = now;
    }
  }

  private flush(now: number, outputs: Outputs): void {
    if (this.limitTooLow) return;
    this.refillTokens(now);
    this.pruneSentTimes(now);
    while (this.outbox.length > 0) {
      if (now < this.backoffUntil) break;
      if (this.keySentTimes.length >= this.timing.rateMaxFrames) break;
      if (this.tokens < 1) break;
      const message = this.outbox.shift()!;
      const nonce = generateKeyShareNonce(this.random);
      const ct = encodeMessage(message);
      this.tokens -= 1;
      this.keySentTimes.push(now);
      this.lastAttempt = message;
      outputs.frames.push({
        nonce: b64urlEncode(nonce),
        ct: b64urlEncode(ct),
        message,
      });
    }
  }

  private pruneSentTimes(now: number): void {
    while (
      this.keySentTimes.length > 0 &&
      now - this.keySentTimes[0] >= this.timing.rateWindowMs
    ) {
      this.keySentTimes.shift();
    }
  }

  private handleHelloRequest(senderId: string, now: number): void {
    if (!this.roster.has(senderId)) return;
    const delay = randomInt(this.random, this.timing.helloRequestAnswerMaxMs + 1);
    const at = now + delay;
    if (this.pendingHelloAt === null || at < this.pendingHelloAt) this.pendingHelloAt = at;
  }

  private handleRefuse(reason: RefuseReasonCode, outputs: Outputs): void {
    // A member that already holds a known-version key does not need a key.
    if (this.keys.length > 0 && this.keys[0].version >= 1) return;
    this.refusedByServer = true;
    this.helloNextAt = null;
    this.pendingHelloAt = null;
    outputs.events.push({
      type: "KeyRefused",
      memberId: this.memberId,
      reason: refuseReasonName(reason),
      reasonCode: reason,
    });
  }

  private sendRefuse(
    memberId: string,
    reason: RefuseReasonCode,
    now: number,
    outputs: Outputs,
  ): void {
    const last = this.refusedSentAt.get(memberId);
    if (last !== undefined && now - last < this.timing.refuseCooldownMs) return;
    this.refusedSentAt.set(memberId, now);
    this.enqueue({ type: "refuse", reason });
    // (c) Tell the refused member the current mode, right after REFUSE.
    this.queueBatchPolicy(now);
    outputs.events.push({
      type: "KeyRefused",
      memberId,
      reason: refuseReasonName(reason),
      reasonCode: reason,
    });
  }

  /** Announce the local policy as the current host: policySeq + 1 and POLICY. */
  private announcePolicy(outputs: Outputs): void {
    this.roomPolicyValue = this.policy;
    outputs.events.push({ type: "PolicyChanged", policy: this.policy });
    if (this.policyCounter >= MAX_POLICY_SEQ) {
      if (!this.policySeqLimitReported) {
        this.policySeqLimitReported = true;
        outputs.events.push({ type: "PolicySeqLimit" });
      }
      return;
    }
    this.policyCounter += 1;
    this.enqueue({
      type: "policy",
      policy: policyToCode(this.policy),
      policySeq: this.policyCounter,
    });
  }

  /** Migration rule: adopt the last roomPolicy, or default to ASK when none was seen. */
  private migratePolicyAsHost(outputs: Outputs): void {
    // Members whose current-key proof this member saw are admitted to a
    // private or ask room, so a rekey from the new host still reaches them.
    for (const [id, known] of this.knownKeys) {
      if (known.verified) this.admitted.add(id);
    }
    if (this.roomPolicyValue !== null) {
      this.policy = this.roomPolicyValue;
    } else {
      this.policy = "ask";
      outputs.events.push({ type: "PolicyDefaulted" });
    }
    this.announcePolicy(outputs);
  }

  /** (c) One POLICY after a KEY or REFUSE answer, unless the 3-per-5-s cap would be exceeded. */
  private queueBatchPolicy(now: number): void {
    if (!this.isHost()) return;
    this.pruneSentTimes(now);
    if (this.keySentTimes.length + this.outbox.length + 1 > this.timing.rateMaxFrames) {
      return;
    }
    this.enqueue({
      type: "policy",
      policy: policyToCode(this.policy),
      policySeq: this.policyCounter,
    });
  }

  /** Accept POLICY only from the current host and only when policySeq is newer. */
  private handlePolicy(senderId: string, message: PolicyMessage, outputs: Outputs): void {
    if (senderId !== this.hostId) return;
    if (message.policySeq <= this.policyCounter) return;
    this.policyCounter = message.policySeq;
    this.roomPolicyValue = policyFromCode(message.policy);
    outputs.events.push({ type: "PolicyChanged", policy: this.roomPolicyValue });
  }

  private handleHello(
    senderId: string,
    message: Extract<KeyShareMessage, { type: "hello" }>,
    now: number,
    outputs: Outputs,
  ): boolean {
    if (!isValidPublicKey(message.publicKey)) return false;

    const keyless = message.keyVersion === 0 && isZeroBytes(message.proof);
    let verified = false;
    if (!keyless) {
      // Proofs for older key versions are never accepted: check the CURRENT key only.
      if (this.holdsKey()) {
        verified = verifyRoomKeyProof(
          message.proof,
          this.keys[0].key,
          this.partyCode,
          senderId,
          message.publicKey,
        );
      }
    }

    if (this.isHost() && this.holdsKey()) {
      if (verified) {
        this.admitted.add(senderId);
        this.refusedSentAt.delete(senderId);
      }

      const currentVersion = this.keys[0].version;
      let allowed = false;
      if (this.policy === "auto") {
        allowed = true;
      } else if (this.policy === "private") {
        allowed = verified || this.admitted.has(senderId);
        if (!allowed) {
          this.sendRefuse(senderId, REFUSE_PRIVATE_ROOM, now, outputs);
          return true;
        }
      } else {
        // ask mode
        if (verified || this.admitted.has(senderId)) {
          allowed = true;
        } else if (!this.pendingAsk.has(senderId)) {
          const member = this.roster.get(senderId);
          this.knownKeys.set(senderId, {
            publicKey: Buffer.from(message.publicKey),
            keyVersion: message.keyVersion,
            verified: false,
          });
          this.pendingAsk.set(senderId, {
            requestedAt: now,
            expiresAt: now + this.timing.askTimeoutMs,
          });
          outputs.events.push({
            type: "KeyRequested",
            memberId: senderId,
            displayName: member?.displayName ?? "",
          });
        }
      }

      if (allowed) {
        this.knownKeys.set(senderId, {
          publicKey: Buffer.from(message.publicKey),
          keyVersion: message.keyVersion,
          verified,
        });
        const needsKey =
          keyless ||
          !verified ||
          message.keyVersion === 0 ||
          message.keyVersion < currentVersion ||
          message.keyVersion > currentVersion;
        if (needsKey) {
          this.pendingKeyBatch.add(senderId);
          if (this.keyBatchDue === null) this.keyBatchDue = now + this.timing.helloBatchMs;
        }
      }
      return true;
    }

    // Non-host path.
    if (!keyless && !verified) {
      if (!this.holdsKey()) {
        // No key yet: we cannot check the proof, but keep the public key.
        this.knownKeys.set(senderId, {
          publicKey: Buffer.from(message.publicKey),
          keyVersion: message.keyVersion,
          verified: false,
        });
        return true;
      }
      // A proof that fails against the current key: treat the frame as chat.
      return false;
    }

    if (keyless) {
      this.knownKeys.set(senderId, {
        publicKey: Buffer.from(message.publicKey),
        keyVersion: 0,
        verified: false,
      });
      if (this.holdsKey()) this.scheduleLadder("serve", senderId, now);
    } else {
      this.knownKeys.set(senderId, {
        publicKey: Buffer.from(message.publicKey),
        keyVersion: message.keyVersion,
        verified: true,
      });
    }
    return true;
  }

  /** Deterministic ladder: key holders sorted by member id, rank r waits (r+1) * step. */
  private scheduleLadder(kind: "serve" | "migration", targetId: string, now: number): void {
    if (!this.holdsKey()) return;
    const versionAtStart = this.keys[0].version;
    // Rank against the whole roster so the order is the same on every member:
    // a member known to be keyless (key version 0) is skipped, and a member
    // with an unknown public key still counts as a possible key holder.
    const holders: string[] = [];
    for (const id of this.roster.keys()) {
      if (id === this.memberId) {
        holders.push(id);
        continue;
      }
      const known = this.knownKeys.get(id);
      if (known === undefined || known.keyVersion > 0) holders.push(id);
    }
    holders.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const rank = holders.indexOf(this.memberId);
    if (rank < 0) return;
    if (this.ladders.some((entry) => entry.kind === kind && entry.targetId === targetId)) {
      return;
    }
    const jitter = randomInt(this.random, this.timing.ladderJitterMaxMs + 1);
    this.ladders.push({
      kind,
      targetId,
      versionAtStart,
      fireAt: now + this.timing.ladderStepMs * (rank + 1) + jitter,
    });
  }

  private cancelLadders(version: number): void {
    this.ladders = this.ladders.filter((entry) =>
      entry.kind === "migration"
        ? version <= entry.versionAtStart
        : version < entry.versionAtStart,
    );
  }

  private handleKey(
    senderId: string,
    message: KeyMessage,
    now: number,
    outputs: Outputs,
  ): boolean {
    const currentVersion = this.keys.length > 0 ? this.keys[0].version : 0;

    for (const entry of message.entries) {
      this.pendingKeyBatch.delete(entry.recipientMemberId);
      this.ladders = this.ladders.filter(
        (ladder) => !(ladder.kind === "serve" && ladder.targetId === entry.recipientMemberId),
      );
    }
    // A serve ladder rank cancels on a KEY for the same or a newer version.
    // A migration rank cancels only on a newer KEY: a same-version KEY sent
    // to a keyless joiner does not replace the needed rekey.
    this.ladders = this.ladders.filter((entry) =>
      entry.kind === "migration"
        ? message.keyVersion <= entry.versionAtStart
        : message.keyVersion < entry.versionAtStart,
    );

    const entry = message.entries.find((e) => e.recipientMemberId === this.memberId);
    if (entry === undefined) return true;

    const current = this.keys.length > 0 ? this.keys[0] : null;
    if (
      message.keyVersion === currentVersion &&
      current !== null &&
      currentVersion > 0 &&
      this.currentDistributor !== null &&
      senderId !== this.currentDistributor &&
      now - this.currentInstalledAt <= this.timing.tieWindowMs
    ) {
      // Same-version tie: adopt the key from the smaller distributor member id.
      const candidate = this.unwrapEntry(senderId, message, entry);
      if (candidate === null) return true;
      if (candidate.equals(current.key)) return true;
      if (senderId < this.currentDistributor) {
        if (current.expiresAt === null) current.expiresAt = now + this.timing.keyGraceMs;
        this.keys.unshift({ version: message.keyVersion, key: candidate, expiresAt: null });
        this.currentDistributor = senderId;
        this.currentInstalledAt = now;
        outputs.events.push({ type: "KeyReceived", version: message.keyVersion });
        this.recordKeyChange("received", message.keyVersion, outputs);
      } else {
        // Keep the other key in a previous-key slot for the grace period.
        this.addPreviousKey(message.keyVersion, candidate, now);
      }
      return true;
    }

    if (message.keyVersion <= currentVersion) return true;

    const roomKey = this.unwrapEntry(senderId, message, entry);
    if (roomKey === null) return false;

    if (current !== null && current.expiresAt === null) {
      current.expiresAt = now + this.timing.keyGraceMs;
    }
    this.keys.unshift({ version: message.keyVersion, key: roomKey, expiresAt: null });
    this.currentDistributor = senderId;
    this.currentInstalledAt = now;
    this.helloNextAt = null;
    this.noKeyReported = false;
    this.refusedByServer = false;
    outputs.events.push({ type: "KeyReceived", version: message.keyVersion });
    this.recordKeyChange("received", message.keyVersion, outputs);
    return true;
  }

  private unwrapEntry(
    senderId: string,
    message: KeyMessage,
    entry: { recipientMemberId: string; nonce: Buffer; wrapped: Buffer },
  ): Buffer | null {
    return unwrapRoomKey({
      wrapped: entry.wrapped,
      nonce: entry.nonce,
      keyVersion: message.keyVersion,
      partyCode: this.partyCode,
      distributorMemberId: senderId,
      recipientMemberId: this.memberId,
      recipientPrivateKey: this.ephemeral.privateKey,
      distributorPublicKey: message.distributorPublicKey,
    });
  }

  private addPreviousKey(version: number, key: Buffer, now: number): void {
    for (const held of this.keys) {
      if (held.key.equals(key)) {
        zeroize(key);
        return;
      }
    }
    this.keys.push({ version, key, expiresAt: now + this.timing.keyGraceMs });
  }

  private requestRekey(now: number): void {
    if (!this.holdsKey() || this.pendingRekey !== null || this.versionLimitReported) return;
    const rateNotBefore =
      this.lastRekeyAt === null
        ? now
        : Math.max(now, this.lastRekeyAt + this.timing.rekeyMinIntervalMs);
    const unknown = this.unknownMembers();
    let waitDeadline: number | null = null;
    if (unknown.length > 0) {
      this.enqueueHelloRequest();
      waitDeadline = now + this.timing.rekeyUnknownWaitMs;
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
    if (this.pendingRekey === null || !this.holdsKey() || this.limitTooLow) return;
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
    const version = current === undefined ? 1 : Math.max(1, current.version) + 1;
    this.pendingRekey = null;
    if (version > MAX_KEY_VERSION) {
      // Versions never wrap: the room must start a new party.
      if (!this.versionLimitReported) {
        this.versionLimitReported = true;
        outputs.events.push({ type: "KeyVersionLimit" });
      }
      return;
    }
    const key = Buffer.from(this.random(KEY_BYTES));
    if (key.length !== KEY_BYTES) throw new Error("random returned a short key");

    if (current !== undefined) current.expiresAt = now + this.timing.keyGraceMs;
    this.keys.unshift({ version, key, expiresAt: null });
    this.currentDistributor = this.memberId;
    this.currentInstalledAt = now;
    this.lastRekeyAt = now;
    this.pendingKeyBatch.clear();
    this.keyBatchDue = null;

    const targets: string[] = [];
    for (const id of this.roster.keys()) {
      if (id === this.memberId) continue;
      const known = this.knownKeys.get(id);
      if (known === undefined) continue;
      if (this.policy !== "auto" && !this.admitted.has(id)) continue;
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

    this.cancelLadders(version);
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
        if (this.isHost()) this.admitted.add(spec.id);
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
