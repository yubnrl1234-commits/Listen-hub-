import { parseMessageId } from "./id.js";

/** First character of an envelope plaintext. Ordinary chat never starts with it. */
export const ENVELOPE_PREFIX = "\u0001";

/** Limits, windows and the ciphertext budget for envelopes. */
export interface MessageEnvelopeOptions {
  /** Longest reply or edit text, in Unicode code points (chat_max_length). */
  maxTextCodePoints: number;
  /** Longest reply quote snippet, in Unicode code points. */
  maxSnippetCodePoints: number;
  /** Highest accepted edit counter. */
  maxEditCount: number;
  /** An edit is accepted when envelope.atMs - target.atMs is at most this. */
  editWindowMs: number;
  /** A delete is accepted when envelope.atMs - target.atMs is at most this. */
  deleteWindowMs: number;
  /** How long an edit or delete waits for an unknown target. */
  pendingWindowMs: number;
  /** Largest accepted decoded ciphertext (chat_e2ee_max_bytes). */
  maxCiphertextBytes: number;
  /** AES-GCM tag length inside maxCiphertextBytes. */
  tagBytes: number;
}

export const DEFAULT_MESSAGE_ENVELOPE_OPTIONS: Readonly<MessageEnvelopeOptions> = Object.freeze({
  maxTextCodePoints: 300,
  maxSnippetCodePoints: 80,
  maxEditCount: 5,
  editWindowMs: 15 * 60 * 1000,
  deleteWindowMs: 60 * 60 * 1000,
  pendingWindowMs: 10 * 1000,
  maxCiphertextBytes: 1280,
  tagBytes: 16,
});

export function resolveEnvelopeOptions(
  overrides: Partial<MessageEnvelopeOptions> = {},
): MessageEnvelopeOptions {
  return { ...DEFAULT_MESSAGE_ENVELOPE_OPTIONS, ...overrides };
}

export interface ReplyEnvelope {
  t: "reply";
  to: string;
  q?: string;
  x: string;
}

export interface EditEnvelope {
  t: "edit";
  to: string;
  x: string;
  n: number;
}

export interface DeleteEnvelope {
  t: "del";
  to: string;
}

export type Envelope = ReplyEnvelope | EditEnvelope | DeleteEnvelope;

export type EnvelopeIgnoreReason =
  | "malformed_json"
  | "unknown_type"
  | "invalid_id"
  | "invalid_text"
  | "invalid_snippet"
  | "invalid_counter"
  | "too_long";

export type DecodeResult =
  | { kind: "plain"; text: string }
  | { kind: "envelope"; envelope: Envelope }
  | { kind: "ignored"; reason: EnvelopeIgnoreReason };

export interface ReplyInput {
  to: string;
  text: string;
  /** Full quoted text; the encoder takes its first maxSnippetCodePoints code points. */
  snippet?: string;
}

export interface EditInput {
  to: string;
  text: string;
  n: number;
}

export function codePointLength(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

export function truncateCodePoints(text: string, max: number): string {
  if (max <= 0) return "";
  let out = "";
  let count = 0;
  for (const ch of text) {
    if (count >= max) break;
    out += ch;
    count += 1;
  }
  return out;
}

function maxPlaintextBytes(options: MessageEnvelopeOptions): number {
  return options.maxCiphertextBytes - options.tagBytes;
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function requireTargetId(to: string): void {
  if (!parseMessageId(to)) throw new Error("bad target message id");
}

function normalizeBody(text: string, options: MessageEnvelopeOptions): string {
  const trimmed = text.trim();
  const length = codePointLength(trimmed);
  if (length < 1 || length > options.maxTextCodePoints) {
    throw new Error("message text is empty or too long");
  }
  return trimmed;
}

function compactReply(
  to: string,
  x: string,
  q: string | null,
): { plaintext: string; json: Record<string, unknown> } {
  const json: Record<string, unknown> = { t: "reply", to };
  if (q !== null && q.length > 0) json.q = q;
  json.x = x;
  return { plaintext: ENVELOPE_PREFIX + JSON.stringify(json), json };
}

/**
 * Build a reply plaintext. The snippet is trimmed and cut to the first
 * maxSnippetCodePoints code points. If the plaintext would not fit the
 * ciphertext limit, the snippet is dropped first; if it still does not fit,
 * the encoder throws.
 */
export function encodeReply(
  input: ReplyInput,
  overrides: Partial<MessageEnvelopeOptions> = {},
): string {
  const options = resolveEnvelopeOptions(overrides);
  requireTargetId(input.to);
  const x = normalizeBody(input.text, options);
  const rawSnippet = input.snippet === undefined ? "" : input.snippet.trim();
  const q =
    rawSnippet.length > 0
      ? truncateCodePoints(rawSnippet, options.maxSnippetCodePoints)
      : null;
  const limit = maxPlaintextBytes(options);
  let built = compactReply(input.to, x, q);
  if (utf8Bytes(built.plaintext) > limit) {
    if (q === null) throw new Error("reply envelope is too long");
    built = compactReply(input.to, x, null);
    if (utf8Bytes(built.plaintext) > limit) throw new Error("reply envelope is too long");
  }
  return built.plaintext;
}

/** Build an edit plaintext. Throws when the text, counter or size is invalid. */
export function encodeEdit(
  input: EditInput,
  overrides: Partial<MessageEnvelopeOptions> = {},
): string {
  const options = resolveEnvelopeOptions(overrides);
  requireTargetId(input.to);
  const x = normalizeBody(input.text, options);
  if (
    !Number.isInteger(input.n) ||
    input.n < 1 ||
    input.n > options.maxEditCount
  ) {
    throw new Error("bad edit counter");
  }
  const plaintext =
    ENVELOPE_PREFIX + JSON.stringify({ t: "edit", to: input.to, x, n: input.n });
  if (utf8Bytes(plaintext) > maxPlaintextBytes(options)) {
    throw new Error("edit envelope is too long");
  }
  return plaintext;
}

/** Build a delete plaintext. */
export function encodeDelete(
  to: string,
  overrides: Partial<MessageEnvelopeOptions> = {},
): string {
  const options = resolveEnvelopeOptions(overrides);
  requireTargetId(to);
  const plaintext = ENVELOPE_PREFIX + JSON.stringify({ t: "del", to });
  if (utf8Bytes(plaintext) > maxPlaintextBytes(options)) {
    throw new Error("delete envelope is too long");
  }
  return plaintext;
}

function trimmedLengthOk(text: string, options: MessageEnvelopeOptions): string | null {
  const trimmed = text.trim();
  const length = codePointLength(trimmed);
  if (length < 1 || length > options.maxTextCodePoints) return null;
  return trimmed;
}

/**
 * Classify a decrypted plaintext. U+0001 starts an envelope; anything else is
 * an ordinary message. An envelope that fails validation returns "ignored"
 * with a reason, so the store shows it to nobody and records a diagnostic.
 * Unknown keys and unknown "t" values are ignored.
 */
export function decodeEnvelope(
  plaintext: string,
  overrides: Partial<MessageEnvelopeOptions> = {},
): DecodeResult {
  if (!plaintext.startsWith(ENVELOPE_PREFIX)) return { kind: "plain", text: plaintext };
  const options = resolveEnvelopeOptions(overrides);
  if (utf8Bytes(plaintext) > maxPlaintextBytes(options)) {
    return { kind: "ignored", reason: "too_long" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext.slice(1));
  } catch {
    return { kind: "ignored", reason: "malformed_json" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { kind: "ignored", reason: "malformed_json" };
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.t !== "string") return { kind: "ignored", reason: "malformed_json" };
  if (obj.t !== "reply" && obj.t !== "edit" && obj.t !== "del") {
    return { kind: "ignored", reason: "unknown_type" };
  }
  if (typeof obj.to !== "string" || parseMessageId(obj.to) === null) {
    return { kind: "ignored", reason: "invalid_id" };
  }
  const to = obj.to;

  if (obj.t === "del") {
    return { kind: "envelope", envelope: { t: "del", to } };
  }

  if (typeof obj.x !== "string") return { kind: "ignored", reason: "invalid_text" };
  const x = trimmedLengthOk(obj.x, options);
  if (x === null) return { kind: "ignored", reason: "invalid_text" };

  if (obj.t === "reply") {
    const envelope: ReplyEnvelope = { t: "reply", to, x };
    if (obj.q !== undefined) {
      if (typeof obj.q !== "string") return { kind: "ignored", reason: "invalid_snippet" };
      const q = obj.q.trim();
      if (codePointLength(q) > options.maxSnippetCodePoints) {
        return { kind: "ignored", reason: "invalid_snippet" };
      }
      envelope.q = q;
    }
    return { kind: "envelope", envelope };
  }

  // edit
  if (
    typeof obj.n !== "number" ||
    !Number.isInteger(obj.n) ||
    obj.n < 1 ||
    obj.n > options.maxEditCount
  ) {
    return { kind: "ignored", reason: "invalid_counter" };
  }
  return { kind: "envelope", envelope: { t: "edit", to, x, n: obj.n } };
}
