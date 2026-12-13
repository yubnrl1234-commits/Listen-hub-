import type { MemberState, PartyState } from "./types.js";
import type { Runtime } from "./runtime.js";
import { errorFrame } from "./views.js";

const CONTROL_CHARS = /[\u0000-\u0009\u000B-\u001F\u007F]/g;
const BASE64URL = /^[A-Za-z0-9_-]*$/;
const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Trim, then drop control characters except newline. */
export function cleanChatText(text: string): string {
  return text.replace(/^\s+|\s+$/g, "").replace(CONTROL_CHARS, "");
}

function codePoints(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/**
 * Decode unpadded base64url, strictly. Padding, characters outside the
 * alphabet, impossible lengths and a non-zero trailing bit group are rejected.
 */
export function decodeBase64Url(text: string): Uint8Array | null {
  if (!BASE64URL.test(text)) return null;
  if (text.length % 4 === 1) return null;
  const bytes = new Uint8Array(Math.floor((text.length * 3) / 4));
  let value = 0;
  let bits = 0;
  let index = 0;
  for (const char of text) {
    const digit = BASE64URL_ALPHABET.indexOf(char);
    if (digit < 0) return null;
    value = (value << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[index] = (value >> bits) & 0xff;
      index += 1;
      value &= (1 << bits) - 1;
    }
  }
  if (bits > 0 && value !== 0) return null;
  return bytes.subarray(0, index);
}

function reject(rt: Runtime, connId: string, error: string, message: string): void {
  rt.send(connId, errorFrame(error, message));
}

/**
 * Charge one chat send. The window and the count are shared by plaintext and
 * encrypted messages. A refusal returns false and is not counted.
 */
function chargeChatRate(
  rt: Runtime,
  member: MemberState,
  connId: string,
  now: number,
): boolean {
  if (!Array.isArray(member.chatSends)) member.chatSends = [];
  const windowMs = rt.config.chat_rate_window_ms;
  member.chatSends = member.chatSends.filter((sentMs) => now - sentMs < windowMs);
  if (member.chatSends.length >= rt.config.chat_rate_count) {
    reject(rt, connId, "chat_rate_limited", "Too many chat messages at once.");
    return false;
  }
  member.chatSends.push(now);
  return true;
}

/** One opaque encrypted chat frame. The nonce and ciphertext are only relayed. */
function handleEncryptedChat(
  rt: Runtime,
  party: PartyState,
  member: MemberState,
  connId: string,
  frame: Record<string, unknown>,
): void {
  if (frame.enc !== 1) {
    reject(rt, connId, "chat_invalid", "Encrypted chat frame is invalid.");
    return;
  }
  const nonce = typeof frame.nonce === "string" ? frame.nonce : null;
  const ct = typeof frame.ct === "string" ? frame.ct : null;
  if (nonce === null || ct === null) {
    reject(rt, connId, "chat_invalid", "Encrypted chat frame is invalid.");
    return;
  }
  const nonceBytes = decodeBase64Url(nonce);
  const ctBytes = decodeBase64Url(ct);
  if (nonceBytes === null || ctBytes === null || nonceBytes.length !== 12) {
    reject(rt, connId, "chat_invalid", "Encrypted chat frame is invalid.");
    return;
  }
  // Ciphertext plus the 16-byte tag: fewer than 17 bytes carries no message.
  if (ctBytes.length < 17) {
    reject(rt, connId, "chat_empty", "Message is empty.");
    return;
  }
  if (ctBytes.length > rt.config.chat_e2ee_max_bytes) {
    reject(rt, connId, "chat_too_long", "Message is too long.");
    return;
  }
  const now = rt.now();
  if (!chargeChatRate(rt, member, connId, now)) return;
  rt.broadcast(party, {
    type: "chat",
    memberId: member.memberId,
    displayName: member.displayName,
    enc: 1,
    nonce,
    ct,
    atMs: now,
  });
}

/**
 * Handle one chat frame for a connected member. Nothing is stored: the cleaned
 * text, or the opaque nonce and ciphertext, goes to the party once and only the
 * send times stay on the member.
 */
export function handleChat(
  rt: Runtime,
  party: PartyState,
  member: MemberState,
  connId: string,
  frame: Record<string, unknown>,
): void {
  if (frame.enc !== undefined) {
    handleEncryptedChat(rt, party, member, connId, frame);
    return;
  }
  if (!rt.config.chat_plaintext_allowed) {
    reject(rt, connId, "chat_plaintext_refused", "This party only accepts encrypted messages.");
    return;
  }
  const text = typeof frame.text === "string" ? frame.text : "";
  const cleaned = cleanChatText(text);
  if (cleaned === "") {
    reject(rt, connId, "chat_empty", "Message is empty.");
    return;
  }
  if (codePoints(cleaned) > rt.config.chat_max_length) {
    reject(rt, connId, "chat_too_long", "Message is too long.");
    return;
  }
  const now = rt.now();
  if (!chargeChatRate(rt, member, connId, now)) return;
  rt.broadcast(party, {
    type: "chat",
    memberId: member.memberId,
    displayName: member.displayName,
    text: cleaned,
    atMs: now,
  });
}
