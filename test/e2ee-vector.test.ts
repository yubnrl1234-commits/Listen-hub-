import { createCipheriv, createDecipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Pins the end-to-end encrypted chat scheme of docs/PROTOCOL.md §13 to one
 * answer. The Kotlin client reads the same file in its own test, so a change in
 * either implementation fails here.
 */
interface E2eeVector {
  key: string;
  partyCode: string;
  memberId: string;
  plaintext: string;
  nonce: string;
  ct: string;
  plaintextBytes: number;
  ciphertextBytes: number;
}

const vector = JSON.parse(
  readFileSync(new URL("../docs/e2ee-test-vector.json", import.meta.url), "utf8"),
) as E2eeVector;

const TAG_BYTES = 16;

function aad(partyCode: string, memberId: string): Buffer {
  return Buffer.from(`lh1|${partyCode}|${memberId}`, "utf8");
}

function seal(
  keyText: string,
  nonceText: string,
  plaintext: string,
  partyCode: string,
  memberId: string,
): string {
  const key = Buffer.from(keyText, "base64url");
  const nonce = Buffer.from(nonceText, "base64url");
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad(partyCode, memberId));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([body, cipher.getAuthTag()]).toString("base64url");
}

function open(
  keyText: string,
  nonceText: string,
  ctText: string,
  partyCode: string,
  memberId: string,
): string {
  const key = Buffer.from(keyText, "base64url");
  const nonce = Buffer.from(nonceText, "base64url");
  const sealed = Buffer.from(ctText, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(aad(partyCode, memberId));
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  return Buffer.concat([
    decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
}

describe("e2ee test vector", () => {
  it("has a 32-byte key, a 12-byte nonce and a valid base64url ciphertext", () => {
    expect(Buffer.from(vector.key, "base64url")).toHaveLength(32);
    expect(Buffer.from(vector.nonce, "base64url")).toHaveLength(12);
    expect(Buffer.from(vector.key, "base64url").toString("base64url")).toBe(vector.key);
    expect(Buffer.from(vector.nonce, "base64url").toString("base64url")).toBe(vector.nonce);
    expect(Buffer.from(vector.ct, "base64url").toString("base64url")).toBe(vector.ct);
    expect(Buffer.byteLength(vector.plaintext, "utf8")).toBe(vector.plaintextBytes);
    expect(Buffer.from(vector.ct, "base64url")).toHaveLength(vector.ciphertextBytes);
    expect(vector.ciphertextBytes).toBe(vector.plaintextBytes + TAG_BYTES);
  });

  it("encrypts the documented scheme to the documented ciphertext", () => {
    expect(
      seal(vector.key, vector.nonce, vector.plaintext, vector.partyCode, vector.memberId),
    ).toBe(vector.ct);
  });

  it("decrypts the documented ciphertext to the plaintext", () => {
    expect(
      open(vector.key, vector.nonce, vector.ct, vector.partyCode, vector.memberId),
    ).toBe(vector.plaintext);
  });

  it("fails when the member id, the party code, the nonce or one byte changes", () => {
    const sealed = Buffer.from(vector.ct, "base64url");
    const changed = Buffer.from(sealed);
    changed[0] ^= 0x01;

    expect(() =>
      open(vector.key, vector.nonce, vector.ct, vector.partyCode, `${vector.memberId}x`),
    ).toThrow();
    expect(() =>
      open(vector.key, vector.nonce, vector.ct, "ZYX987", vector.memberId),
    ).toThrow();
    expect(() =>
      open(vector.key, "oKGio6Slpqep", vector.ct, vector.partyCode, vector.memberId),
    ).toThrow();
    expect(() =>
      open(vector.key, vector.nonce, changed.toString("base64url"), vector.partyCode, vector.memberId),
    ).toThrow();
  });
});
