import {
  b64urlDecode,
  b64urlEncode,
  KEY_BYTES,
  NONCE_BYTES,
  PROOF_BYTES,
  PUBLIC_KEY_BYTES,
  TAG_BYTES,
  startsWithMagic,
} from "./crypto.js";

export const PROTOCOL_VERSION = 1;
export const TYPE_HELLO = 1;
export const TYPE_KEY = 2;
export const TYPE_HELLO_REQUEST = 3;
export const TYPE_REFUSE = 4;
export const TYPE_POLICY = 5;

/** POLICY policy byte values. */
export const POLICY_AUTO = 0;
export const POLICY_ASK = 1;
export const POLICY_PRIVATE = 2;
export type PolicyCode = 0 | 1 | 2;

/** REFUSE reason byte values. */
export const REFUSE_PRIVATE_ROOM = 1;
export const REFUSE_DECLINED = 2;
export const REFUSE_OTHER = 3;
export type RefuseReasonCode = 1 | 2 | 3;

export const WRAPPED_BYTES = KEY_BYTES + TAG_BYTES;

/** [version 1][type 1][public key 65][key version 1][proof 32] = 100 bytes. */
export const HELLO_BYTES = 2 + PUBLIC_KEY_BYTES + 1 + PROOF_BYTES;
/** [version 1][type 1][distributor public key 65][key version 1][entry count 1] = 69 bytes. */
export const KEY_HEADER_BYTES = 2 + 1 + PUBLIC_KEY_BYTES + 1;
/** Fixed part of one KEY entry: length byte + nonce 12 + wrapped 48. */
export const KEY_ENTRY_FIXED_BYTES = 1 + NONCE_BYTES + WRAPPED_BYTES;
/** HELLO_REQUEST is 2 bytes, padded with 15 zero bytes to meet the 17-byte chat minimum. */
export const HELLO_REQUEST_BYTES = 17;
/** REFUSE is 3 bytes, padded with 14 zero bytes to meet the 17-byte chat minimum. */
export const REFUSE_BYTES = 17;
/** POLICY is 5 bytes, padded with 12 zero bytes to meet the 17-byte chat minimum. */
export const POLICY_BYTES = 17;
/** Highest policySeq value (uint16). */
export const MAX_POLICY_SEQ = 65535;

export interface HelloMessage {
  type: "hello";
  publicKey: Buffer;
  /** 0 when the sender holds no key. */
  keyVersion: number;
  proof: Buffer;
}

export interface HelloRequestMessage {
  type: "hello_request";
}

export interface RefuseMessage {
  type: "refuse";
  reason: RefuseReasonCode;
}

export interface PolicyMessage {
  type: "policy";
  policy: PolicyCode;
  policySeq: number;
}

/** A version 1 message with a type this client does not know. Consume and ignore. */
export interface UnknownMessage {
  type: "unknown";
  messageType: number;
}

export interface KeyEntry {
  recipientMemberId: string;
  nonce: Buffer;
  wrapped: Buffer;
}

export interface KeyMessage {
  type: "key";
  keyVersion: number;
  distributorPublicKey: Buffer;
  entries: KeyEntry[];
}

export type KeyShareMessage =
  | HelloMessage
  | KeyMessage
  | HelloRequestMessage
  | RefuseMessage
  | PolicyMessage
  | UnknownMessage;

export interface ChatCarrier {
  nonce: string;
  ct: string;
}

export function encodeHello(message: HelloMessage): Buffer {
  if (message.publicKey.length !== PUBLIC_KEY_BYTES) throw new Error("bad public key length");
  if (message.proof.length !== PROOF_BYTES) throw new Error("bad proof length");
  if (!Number.isInteger(message.keyVersion) || message.keyVersion < 0 || message.keyVersion > 255) {
    throw new Error("bad key version");
  }
  const out = Buffer.alloc(HELLO_BYTES);
  out[0] = PROTOCOL_VERSION;
  out[1] = TYPE_HELLO;
  message.publicKey.copy(out, 2);
  out[67] = message.keyVersion;
  message.proof.copy(out, 68);
  return out;
}

export function encodeHelloRequest(): Buffer {
  const out = Buffer.alloc(HELLO_REQUEST_BYTES);
  out[0] = PROTOCOL_VERSION;
  out[1] = TYPE_HELLO_REQUEST;
  return out;
}

export function encodeRefuse(reason: RefuseReasonCode): Buffer {
  if (reason !== REFUSE_PRIVATE_ROOM && reason !== REFUSE_DECLINED && reason !== REFUSE_OTHER) {
    throw new Error("bad refuse reason");
  }
  const out = Buffer.alloc(REFUSE_BYTES);
  out[0] = PROTOCOL_VERSION;
  out[1] = TYPE_REFUSE;
  out[2] = reason;
  return out;
}

export function encodePolicy(policy: PolicyCode, policySeq: number): Buffer {
  if (policy !== POLICY_AUTO && policy !== POLICY_ASK && policy !== POLICY_PRIVATE) {
    throw new Error("bad policy");
  }
  if (!Number.isInteger(policySeq) || policySeq < 0 || policySeq > MAX_POLICY_SEQ) {
    throw new Error("bad policy sequence");
  }
  const out = Buffer.alloc(POLICY_BYTES);
  out[0] = PROTOCOL_VERSION;
  out[1] = TYPE_POLICY;
  out[2] = policy;
  out.writeUInt16BE(policySeq, 3);
  return out;
}

export function entryByteLength(recipientMemberId: string): number {
  return KEY_ENTRY_FIXED_BYTES + Buffer.byteLength(recipientMemberId, "utf8");
}

export function encodeKey(message: KeyMessage): Buffer {
  if (message.distributorPublicKey.length !== PUBLIC_KEY_BYTES) {
    throw new Error("bad distributor public key length");
  }
  if (!Number.isInteger(message.keyVersion) || message.keyVersion < 1 || message.keyVersion > 255) {
    throw new Error("bad key version");
  }
  if (!Number.isInteger(message.entries.length) || message.entries.length < 1 || message.entries.length > 255) {
    throw new Error("bad entry count");
  }
  const parts: Buffer[] = [];
  const header = Buffer.alloc(KEY_HEADER_BYTES);
  header[0] = PROTOCOL_VERSION;
  header[1] = TYPE_KEY;
  header[2] = message.keyVersion;
  message.distributorPublicKey.copy(header, 3);
  header[68] = message.entries.length;
  parts.push(header);
  for (const entry of message.entries) {
    const idBytes = Buffer.from(entry.recipientMemberId, "utf8");
    if (idBytes.length < 1 || idBytes.length > 255) throw new Error("bad recipient id length");
    if (entry.nonce.length !== NONCE_BYTES) throw new Error("bad entry nonce");
    if (entry.wrapped.length !== WRAPPED_BYTES) throw new Error("bad wrapped key length");
    const len = Buffer.alloc(1);
    len[0] = idBytes.length;
    parts.push(len, idBytes, Buffer.from(entry.nonce), Buffer.from(entry.wrapped));
  }
  return Buffer.concat(parts);
}

/** Decode a binary key-sharing message. Returns null on any malformed input. */
export function decodeMessage(bytes: Uint8Array): KeyShareMessage | null {
  const buf = Buffer.from(bytes);
  if (buf.length < 2) return null;
  if (buf[0] !== PROTOCOL_VERSION) return null;
  const type = buf[1];
  if (type === TYPE_HELLO) {
    if (buf.length !== HELLO_BYTES) return null;
    const publicKey = buf.subarray(2, 2 + PUBLIC_KEY_BYTES);
    if (publicKey[0] !== 0x04) return null;
    const keyVersion = buf[67];
    const proof = buf.subarray(68, 68 + PROOF_BYTES);
    // keyVersion 0 with a zero proof is keyless. A non-zero proof with
    // keyVersion 0 means the sender holds a key but does not know its version
    // (an invite link joiner), so both forms are valid here.
    return {
      type: "hello",
      publicKey: Buffer.from(publicKey),
      keyVersion,
      proof: Buffer.from(proof),
    };
  }
  if (type === TYPE_HELLO_REQUEST) {
    // 15 trailing zero bytes pad the 2-byte message to the 17-byte chat minimum.
    // Decoders ignore trailing bytes after offset 1.
    if (buf.length < 2) return null;
    return { type: "hello_request" };
  }
  if (type === TYPE_REFUSE) {
    // 14 trailing zero bytes pad the 3-byte message to 17 bytes.
    // Decoders ignore trailing bytes after offset 2.
    if (buf.length < 3) return null;
    const reason = buf[2];
    if (reason !== REFUSE_PRIVATE_ROOM && reason !== REFUSE_DECLINED && reason !== REFUSE_OTHER) {
      return null;
    }
    return { type: "refuse", reason };
  }
  if (type === TYPE_POLICY) {
    // [0] version, [1] type, [2] policy, [3..4] policySeq (uint16 BE),
    // [5..16] zero padding. Decoders ignore trailing bytes after offset 4.
    if (buf.length < 5) return null;
    const policy = buf[2];
    if (policy !== POLICY_AUTO && policy !== POLICY_ASK && policy !== POLICY_PRIVATE) {
      return null;
    }
    const policySeq = buf.readUInt16BE(3);
    return { type: "policy", policy, policySeq };
  }
  if (type === TYPE_KEY) {
    if (buf.length < KEY_HEADER_BYTES) return null;
    const keyVersion = buf[2];
    if (keyVersion < 1) return null;
    const distributorPublicKey = buf.subarray(3, 3 + PUBLIC_KEY_BYTES);
    if (distributorPublicKey[0] !== 0x04) return null;
    const count = buf[68];
    if (count < 1) return null;
    const entries: KeyEntry[] = [];
    let offset = KEY_HEADER_BYTES;
    for (let i = 0; i < count; i += 1) {
      if (offset + 1 > buf.length) return null;
      const idLength = buf[offset];
      offset += 1;
      if (idLength < 1 || offset + idLength > buf.length) return null;
      const idBytes = buf.subarray(offset, offset + idLength);
      offset += idLength;
      let recipientMemberId: string;
      try {
        recipientMemberId = new TextDecoder("utf-8", { fatal: true }).decode(idBytes);
      } catch {
        return null;
      }
      if (offset + NONCE_BYTES + WRAPPED_BYTES > buf.length) return null;
      const nonce = buf.subarray(offset, offset + NONCE_BYTES);
      offset += NONCE_BYTES;
      const wrapped = buf.subarray(offset, offset + WRAPPED_BYTES);
      offset += WRAPPED_BYTES;
      entries.push({
        recipientMemberId,
        nonce: Buffer.from(nonce),
        wrapped: Buffer.from(wrapped),
      });
    }
    if (offset !== buf.length) return null;
    return {
      type: "key",
      keyVersion,
      distributorPublicKey: Buffer.from(distributorPublicKey),
      entries,
    };
  }
  // A valid version byte with an unknown type is consumed and ignored by the
  // receiver. It is never shown as chat and never tried as chat ciphertext.
  return { type: "unknown", messageType: type };
}

export function encodeMessage(message: KeyShareMessage): Buffer {
  if (message.type === "hello") return encodeHello(message);
  if (message.type === "hello_request") return encodeHelloRequest();
  if (message.type === "refuse") return encodeRefuse(message.reason);
  if (message.type === "policy") return encodePolicy(message.policy, message.policySeq);
  if (message.type === "unknown") throw new Error("cannot encode unknown message type");
  return encodeKey(message);
}

/** Wrap a binary message in the existing encrypted chat carrier. */
export function makeCarrier(message: KeyShareMessage, nonce: Uint8Array): ChatCarrier {
  if (nonce.length !== NONCE_BYTES || !startsWithMagic(nonce)) {
    throw new Error("key-sharing nonce must be 12 bytes starting with the magic");
  }
  return {
    nonce: b64urlEncode(nonce),
    ct: b64urlEncode(encodeMessage(message)),
  };
}

export interface ParsedCarrier {
  message: KeyShareMessage;
  nonce: Buffer;
  ct: Buffer;
}

/**
 * Try to parse a chat frame as a key-sharing carrier. Returns null when the
 * nonce is not magic, the encoding is invalid or the message does not parse;
 * the caller then treats the frame as ordinary chat ciphertext.
 */
export function parseCarrier(nonceText: string, ctText: string): ParsedCarrier | null {
  const nonce = b64urlDecode(nonceText);
  if (nonce === null || nonce.length !== NONCE_BYTES) return null;
  if (!startsWithMagic(nonce)) return null;
  const ct = b64urlDecode(ctText);
  if (ct === null || ct.length < 17) return null;
  const message = decodeMessage(ct);
  if (message === null) return null;
  return { message, nonce, ct };
}

