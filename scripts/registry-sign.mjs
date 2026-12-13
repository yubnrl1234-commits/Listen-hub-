#!/usr/bin/env node
/**
 * Signs registry/servers.json into registry/dist/servers.signed.json.
 *
 *   REGISTRY_SIGNING_KEY=<pkcs8 der base64> node scripts/registry-sign.mjs
 *   ... [--now <ms>] [--out <path>]
 *
 * The key comes from the environment only. Nothing secret is printed.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  LIMITS,
  buildPayload,
  checkFileSize,
  payloadBytes,
  signEnvelope,
  validateRegistry,
} from "./lib/registry.mjs";

const FILE = fileURLToPath(new URL("../registry/servers.json", import.meta.url));
const DEFAULT_OUT = fileURLToPath(new URL("../registry/dist/servers.signed.json", import.meta.url));
const LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

const args = process.argv.slice(2);
function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const now = option("--now") !== undefined ? Number(option("--now")) : Date.now();
if (!Number.isInteger(now)) {
  console.error("ERROR args: --now must be whole milliseconds");
  process.exit(1);
}
const out = option("--out") ?? DEFAULT_OUT;

const text = readFileSync(FILE, "utf8");
const size = checkFileSize(text);
if (!size.ok) {
  console.error(`ERROR ${size.rule}: ${size.message}`);
  process.exit(1);
}
let document;
try {
  document = JSON.parse(text);
} catch (error) {
  console.error(`ERROR file-not-json: ${error.message}`);
  process.exit(1);
}
const errors = validateRegistry(document);
if (errors.length > 0) {
  for (const error of errors) console.error(`ERROR ${error.rule}: ${error.message}`);
  console.error("FAIL sign: the registry does not pass its own rules");
  process.exit(1);
}

const privateKey = process.env.REGISTRY_SIGNING_KEY ?? "";
if (privateKey === "") {
  console.error("ERROR key-missing: set the environment variable REGISTRY_SIGNING_KEY");
  process.exit(1);
}
const keyId = process.env.REGISTRY_KEY_ID || "k1";

const payload = buildPayload({ servers: document.servers, now, lifetimeMs: LIFETIME_MS });
const bytes = payloadBytes(payload);
const envelope = signEnvelope(bytes, { privateKey, keyId });
const signed = JSON.stringify(envelope) + "\n";

const signedBytes = Buffer.byteLength(signed, "utf8");
if (signedBytes >= LIMITS.maxFileBytes) {
  console.error(`ERROR file-too-large: the signed file is ${signedBytes} bytes, the limit is ${LIMITS.maxFileBytes}`);
  process.exit(1);
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, signed, { mode: 0o644 });

console.log(`OK sign: ${document.servers.length} servers, keyId ${keyId}`);
console.log(`OK sign: seq ${payload.seq}, issued ${new Date(payload.issuedAtMs).toISOString()}`);
console.log(`OK sign: expires ${new Date(payload.expiresAtMs).toISOString()}`);
console.log(`OK sign: wrote ${out} (${signedBytes} bytes)`);
