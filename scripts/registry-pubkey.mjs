#!/usr/bin/env node
/**
 * Derives the public key from the private key in the environment variable
 * REGISTRY_SIGNING_KEY, in the format that scripts/registry-keygen.mjs prints
 * and scripts/registry-sign.mjs reads.
 *
 * Prints public data only: the key id, the public key, its fingerprint and,
 * with --json, the snippet for registry/public-keys.json. The private key is
 * never printed, logged or written.
 *
 *   REGISTRY_SIGNING_KEY=<pkcs8 der base64> node scripts/registry-pubkey.mjs
 *   ... [--json] [--compare registry/public-keys.json]
 *   ... [--repair registry/public-keys.json]
 *
 * --compare prints Result: MATCH, MISMATCH (both fingerprints) or MISSING.
 * It exits 0 only for MATCH.
 *
 * --repair rewrites the given public-keys.json: it adds or replaces the entry
 * for the key id and keeps every other key.
 */
import { createHash, createPublicKey } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { findKey, parsePrivateKey } from "./lib/registry.mjs";

const KEY_ERROR = "ERROR key-invalid: REGISTRY_SIGNING_KEY is unset or is not a PKCS8 DER base64 private key";

/** The first 12 hex characters of the SHA-256 of the SPKI DER public key. */
export function fingerprintOf(publicKeyBase64) {
  const der = Buffer.from(publicKeyBase64, "base64");
  return createHash("sha256").update(der).digest("hex").slice(0, 12);
}

/** Derives the SPKI DER base64 public key and its fingerprint from the private key. */
export function derivePublicKey(privateKeyBase64) {
  const privateKey = parsePrivateKey(privateKeyBase64);
  const publicKey = createPublicKey(privateKey);
  const der = publicKey.export({ format: "der", type: "spki" });
  return {
    publicKey: der.toString("base64"),
    fingerprint: createHash("sha256").update(der).digest("hex").slice(0, 12),
  };
}

/** Compares the derived key with the entry for [keyId] in a public-keys document. */
export function compareWithKeys(document, keyId, derivedPublicKey, derivedFingerprint) {
  const entry = findKey(document, keyId);
  if (entry === null) {
    return {
      result: "MISSING",
      derivedFingerprint,
      registryFingerprint: null,
      line: `MISSING no entry for key id ${keyId}`,
    };
  }
  const registryFingerprint = fingerprintOf(entry.publicKey);
  if (entry.publicKey === derivedPublicKey) {
    return {
      result: "MATCH",
      derivedFingerprint,
      registryFingerprint,
      line: "MATCH",
    };
  }
  return {
    result: "MISMATCH",
    derivedFingerprint,
    registryFingerprint,
    line: `MISMATCH secret ${derivedFingerprint}, registry/public-keys.json ${registryFingerprint}`,
  };
}

/**
 * Returns a copy of the public-keys document with the entry for [keyId] set to
 * [publicKey]. Other keys, and other top-level fields, are kept.
 */
export function rewriteKeysDocument(document, keyId, publicKey) {
  const source =
    document !== null && typeof document === "object" && !Array.isArray(document) ? document : {};
  const keys = Array.isArray(source.keys)
    ? source.keys.filter((key) => key !== null && typeof key === "object" && !Array.isArray(key))
    : [];
  const next = [];
  let placed = false;
  for (const entry of keys) {
    if (entry.keyId === keyId) {
      if (!placed) {
        next.push({ ...entry, keyId, publicKey });
        placed = true;
      }
    } else {
      next.push(entry);
    }
  }
  if (!placed) next.push({ keyId, publicKey });
  return { ...source, keys: next };
}

/** Runs the command. Returns the exit code. Prints only public data. */
export function run(argv) {
  const args = argv;
  const json = args.includes("--json");
  const compareIndex = args.indexOf("--compare");
  const repairIndex = args.indexOf("--repair");
  const comparePath = compareIndex >= 0 ? args[compareIndex + 1] : undefined;
  const repairPath = repairIndex >= 0 ? args[repairIndex + 1] : undefined;
  for (const [flag, value] of [
    ["--compare", comparePath],
    ["--repair", repairPath],
  ]) {
    if (args.includes(flag) && (value === undefined || value.startsWith("--"))) {
      console.error(`ERROR args: ${flag} needs a file path`);
      return 1;
    }
  }

  const raw = process.env.REGISTRY_SIGNING_KEY ?? "";
  if (raw === "") {
    console.error(KEY_ERROR);
    return 1;
  }
  let derived;
  try {
    derived = derivePublicKey(raw);
  } catch {
    console.error(KEY_ERROR);
    return 1;
  }
  const keyId = process.env.REGISTRY_KEY_ID || "k1";
  const snippet = { keyId, publicKey: derived.publicKey };

  console.log("Key id: " + keyId);
  console.log("Public key: " + derived.publicKey);
  console.log("Fingerprint: " + derived.fingerprint);
  if (json) console.log(JSON.stringify(snippet));

  if (repairPath !== undefined) {
    let document = null;
    try {
      document = JSON.parse(readFileSync(repairPath, "utf8"));
    } catch {
      document = null;
    }
    const next = rewriteKeysDocument(document, keyId, derived.publicKey);
    writeFileSync(repairPath, JSON.stringify(next, null, 2) + "\n", { mode: 0o644 });
    console.log("Wrote: " + repairPath);
  }

  if (comparePath !== undefined) {
    let document;
    try {
      document = JSON.parse(readFileSync(comparePath, "utf8"));
    } catch {
      console.error("ERROR keys-file: cannot read JSON from " + comparePath);
      return 1;
    }
    const compared = compareWithKeys(document, keyId, derived.publicKey, derived.fingerprint);
    console.log("Result: " + compared.line);
    return compared.result === "MATCH" ? 0 : 1;
  }
  return 0;
}

const isMain =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) process.exit(run(process.argv.slice(2)));
