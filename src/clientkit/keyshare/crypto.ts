import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createHash,
  createHmac,
  hkdfSync,
  timingSafeEqual,
} from "node:crypto";

export const KEY_BYTES = 32;
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;
export const PUBLIC_KEY_BYTES = 65;
export const PROOF_BYTES = 32;

/** First four bytes of every key-sharing carrier nonce: "LHKS". */
export const KEY_SHARE_MAGIC = Uint8Array.from([0x4c, 0x48, 0x4b, 0x53]);

const P256_ORDER = BigInt(
  "0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551",
);
const BASE64URL = /^[A-Za-z0-9_-]*$/;
const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export interface KeyPair {
  /** 32-byte P-256 scalar. */
  privateKey: Buffer;
  /** 65-byte uncompressed point, first byte 0x04. */
  publicKey: Buffer;
}

export function b64urlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

/** Strict unpadded base64url: no padding, valid length, zero trailing bits. */
export function b64urlDecode(text: string): Buffer | null {
  if (!BASE64URL.test(text)) return null;
  if (text.length % 4 === 1) return null;
  const bytes = Buffer.alloc(Math.floor((text.length * 3) / 4));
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

function scalarFromBytes(privateKey: Uint8Array): bigint {
  const hex = Buffer.from(privateKey).toString("hex");
  return hex === "" ? 0n : BigInt(`0x${hex}`);
}

export function isValidPrivateKey(privateKey: Uint8Array): boolean {
  if (privateKey.length !== KEY_BYTES) return false;
  const scalar = scalarFromBytes(privateKey);
  return scalar > 0n && scalar < P256_ORDER;
}

export function keyPairFromPrivate(privateKey: Uint8Array): KeyPair {
  if (!isValidPrivateKey(privateKey)) throw new Error("invalid P-256 private key");
  const ecdh = createECDH("prime256v1");
  const priv = Buffer.from(privateKey);
  ecdh.setPrivateKey(priv);
  return { privateKey: priv, publicKey: ecdh.getPublicKey(null, "uncompressed") };
}

/** Make a new key pair from the injected randomness source. */
export function generateKeyPair(random: (length: number) => Uint8Array): KeyPair {
  for (;;) {
    const candidate = Buffer.from(random(KEY_BYTES));
    if (isValidPrivateKey(candidate)) return keyPairFromPrivate(candidate);
  }
}

export function isValidPublicKey(publicKey: Uint8Array): boolean {
  return publicKey.length === PUBLIC_KEY_BYTES && publicKey[0] === 0x04;
}

/** ECDH shared secret: 32 bytes. Throws on an invalid peer point. */
export function ecdhShared(privateKey: Uint8Array, publicKey: Uint8Array): Buffer {
  if (!isValidPrivateKey(privateKey) || !isValidPublicKey(publicKey)) {
    throw new Error("invalid ECDH key");
  }
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(privateKey));
  return ecdh.computeSecret(Buffer.from(publicKey));
}

export function sha256(data: Uint8Array | string): Buffer {
  return createHash("sha256").update(data).digest();
}

export function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string,
  length: number,
): Buffer {
  return Buffer.from(
    hkdfSync("sha256", Buffer.from(ikm), Buffer.from(salt), Buffer.from(info, "utf8"), length),
  );
}

export function hmacSha256(key: Uint8Array, data: Uint8Array | string): Buffer {
  return createHmac("sha256", Buffer.from(key)).update(data).digest();
}

/** HKDF-SHA256(roomKey, info "lh1-hello-key") used as the proof key. */
export function helloProofKey(roomKey: Uint8Array): Buffer {
  return hkdfSha256(roomKey, Buffer.alloc(0), "lh1-hello-key", 32);
}

/** proof = HMAC-SHA256(helloProofKey, "hello|" + partyCode + "|" + memberId + "|" + publicKey). */
export function roomKeyProof(
  roomKey: Uint8Array,
  partyCode: string,
  memberId: string,
  publicKey: Uint8Array,
): Buffer {
  const data = `hello|${partyCode}|${memberId}|${b64urlEncode(publicKey)}`;
  return hmacSha256(helloProofKey(roomKey), data);
}

export function verifyRoomKeyProof(
  proof: Uint8Array,
  roomKey: Uint8Array,
  partyCode: string,
  memberId: string,
  publicKey: Uint8Array,
): boolean {
  if (proof.length !== PROOF_BYTES) return false;
  const expected = roomKeyProof(roomKey, partyCode, memberId, publicKey);
  return timingSafeEqual(expected, Buffer.from(proof));
}

export interface WrapInput {
  roomKey: Uint8Array;
  keyVersion: number;
  partyCode: string;
  distributorMemberId: string;
  recipientMemberId: string;
  distributorEphemeralPrivateKey: Uint8Array;
  recipientPublicKey: Uint8Array;
  nonce: Uint8Array;
}

export interface UnwrapInput {
  wrapped: Uint8Array;
  nonce: Uint8Array;
  keyVersion: number;
  partyCode: string;
  distributorMemberId: string;
  recipientMemberId: string;
  recipientPrivateKey: Uint8Array;
  distributorPublicKey: Uint8Array;
}

function wrapKek(input: {
  keyVersion: number;
  partyCode: string;
  distributorMemberId: string;
  recipientMemberId: string;
  shared: Uint8Array;
}): Buffer {
  const salt = sha256(`lh1-ks|${input.partyCode}`);
  const info = `wrap|${input.keyVersion}|${input.distributorMemberId}|${input.recipientMemberId}`;
  return hkdfSha256(input.shared, salt, info, KEY_BYTES);
}

function wrapAad(
  partyCode: string,
  keyVersion: number,
  distributorMemberId: string,
  recipientMemberId: string,
): Buffer {
  return Buffer.from(
    `lh1|ks|${partyCode}|${keyVersion}|${distributorMemberId}|${recipientMemberId}`,
    "utf8",
  );
}

/** wrapped = AES-256-GCM(kek, nonce, roomKey, aad), ciphertext followed by the 16-byte tag. */
export function wrapRoomKey(input: WrapInput): Buffer {
  if (input.nonce.length !== NONCE_BYTES) throw new Error("nonce must be 12 bytes");
  if (input.roomKey.length !== KEY_BYTES) throw new Error("room key must be 32 bytes");
  const shared = ecdhShared(input.distributorEphemeralPrivateKey, input.recipientPublicKey);
  const kek = wrapKek({
    keyVersion: input.keyVersion,
    partyCode: input.partyCode,
    distributorMemberId: input.distributorMemberId,
    recipientMemberId: input.recipientMemberId,
    shared,
  });
  shared.fill(0);
  return sealWithKek(
    kek,
    input.nonce,
    input.roomKey,
    wrapAad(
      input.partyCode,
      input.keyVersion,
      input.distributorMemberId,
      input.recipientMemberId,
    ),
  );
}

function sealWithKek(
  kek: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Buffer {
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(kek), Buffer.from(nonce));
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final()]);
  kek.fill(0);
  return Buffer.concat([body, cipher.getAuthTag()]);
}

/** Returns the 32-byte room key, or null on any authentication or input failure. */
export function unwrapRoomKey(input: UnwrapInput): Buffer | null {
  if (input.nonce.length !== NONCE_BYTES) return null;
  if (input.wrapped.length !== KEY_BYTES + TAG_BYTES) return null;
  try {
    const shared = ecdhShared(input.recipientPrivateKey, input.distributorPublicKey);
    const kek = wrapKek({
      keyVersion: input.keyVersion,
      partyCode: input.partyCode,
      distributorMemberId: input.distributorMemberId,
      recipientMemberId: input.recipientMemberId,
      shared,
    });
    const wrapped = Buffer.from(input.wrapped);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      kek,
      Buffer.from(input.nonce),
    );
    decipher.setAAD(
      wrapAad(
        input.partyCode,
        input.keyVersion,
        input.distributorMemberId,
        input.recipientMemberId,
      ),
    );
    decipher.setAuthTag(wrapped.subarray(wrapped.length - TAG_BYTES));
    const plaintext = Buffer.concat([
      decipher.update(wrapped.subarray(0, wrapped.length - TAG_BYTES)),
      decipher.final(),
    ]);
    kek.fill(0);
    shared.fill(0);
    if (plaintext.length !== KEY_BYTES) return null;
    return plaintext;
  } catch {
    return null;
  }
}

/** uint32 from HKDF-SHA256(roomKey, "lh1-safety|" + partyCode + "|" + keyVersion, 4 bytes) % 1_000_000. */
export function safetyCodeNumber(
  roomKey: Uint8Array,
  partyCode: string,
  keyVersion: number,
): number {
  const info = `lh1-safety|${partyCode}|${keyVersion}`;
  const bytes = hkdfSha256(roomKey, Buffer.alloc(0), info, 4);
  return bytes.readUInt32BE(0) % 1_000_000;
}

export function formatSafetyCode(digits: number): string {
  const text = String(digits).padStart(6, "0");
  return `${text.slice(0, 3)} ${text.slice(3)}`;
}

/** Chat frame associated data: "lh1|<partyCode>|<senderMemberId>". */
export function chatAad(partyCode: string, senderMemberId: string): Buffer {
  return Buffer.from(`lh1|${partyCode}|${senderMemberId}`, "utf8");
}

/** AES-256-GCM room chat: ciphertext followed by the 16-byte tag. */
export function sealChat(
  roomKey: Uint8Array,
  plaintext: string,
  nonce: Uint8Array,
  partyCode: string,
  senderMemberId: string,
): Buffer {
  if (nonce.length !== NONCE_BYTES) throw new Error("nonce must be 12 bytes");
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(roomKey), Buffer.from(nonce));
  cipher.setAAD(chatAad(partyCode, senderMemberId));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([body, cipher.getAuthTag()]);
}

export function openChat(
  roomKey: Uint8Array,
  nonce: Uint8Array,
  ct: Uint8Array,
  partyCode: string,
  senderMemberId: string,
): string | null {
  if (nonce.length !== NONCE_BYTES || ct.length < TAG_BYTES + 1) return null;
  try {
    const sealed = Buffer.from(ct);
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(roomKey), Buffer.from(nonce));
    decipher.setAAD(chatAad(partyCode, senderMemberId));
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
    const plaintext = Buffer.concat([
      decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)),
      decipher.final(),
    ]);
    return plaintext.toString("utf8");
  } catch {
    return null;
  }
}

/** A fresh 12-byte chat nonce whose first four bytes are not the key-sharing magic. */
export function generateChatNonce(random: (length: number) => Uint8Array): Buffer {
  for (;;) {
    const nonce = Buffer.from(random(NONCE_BYTES));
    if (nonce.length !== NONCE_BYTES) throw new Error("random returned a short nonce");
    let magic = true;
    for (let i = 0; i < KEY_SHARE_MAGIC.length; i += 1) {
      if (nonce[i] !== KEY_SHARE_MAGIC[i]) {
        magic = false;
        break;
      }
    }
    if (!magic) return nonce;
  }
}

/** 12-byte key-sharing carrier nonce: 4 magic bytes followed by 8 random bytes. */
export function generateKeyShareNonce(random: (length: number) => Uint8Array): Buffer {
  const tail = Buffer.from(random(8));
  if (tail.length !== 8) throw new Error("random returned short bytes");
  return Buffer.concat([Buffer.from(KEY_SHARE_MAGIC), tail]);
}

export function startsWithMagic(bytes: Uint8Array): boolean {
  if (bytes.length < KEY_SHARE_MAGIC.length) return false;
  for (let i = 0; i < KEY_SHARE_MAGIC.length; i += 1) {
    if (bytes[i] !== KEY_SHARE_MAGIC[i]) return false;
  }
  return true;
}

/** Uniform integer in [0, maxExclusive) from the injected randomness source. */
export function randomInt(random: (length: number) => Uint8Array, maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) return 0;
  const bytes = Buffer.from(random(4));
  if (bytes.length !== 4) throw new Error("random returned short bytes");
  return Math.floor((bytes.readUInt32BE(0) / 0x1_0000_0000) * maxExclusive);
}

/** Best-effort zeroing: overwrite the buffer in place. */
export function zeroize(bytes: Uint8Array | null | undefined): void {
  if (bytes === null || bytes === undefined) return;
  bytes.fill(0);
}
