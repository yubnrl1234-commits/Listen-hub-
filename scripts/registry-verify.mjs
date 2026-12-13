#!/usr/bin/env node
/**
 * Verifies a signed server list, as a client does.
 *
 *   node scripts/registry-verify.mjs <signed file> <public-keys file> [--now <ms>] [--min-seq <n>]
 *
 * Prints OK with the seq, the server count and the skipped entries, or the exact
 * failure. Exit code 1 on any failure.
 */
import { readFileSync } from "node:fs";

import { describeResult, verifySignedRegistry } from "./lib/registry.mjs";

const args = process.argv.slice(2);
const positional = [];
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--now") {
    index += 1;
    continue;
  }
  if (arg === "--min-seq") {
    index += 1;
    continue;
  }
  if (arg.startsWith("--")) continue;
  positional.push(arg);
}

function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

if (positional.length !== 2) {
  console.error("usage: node scripts/registry-verify.mjs <signed file> <public-keys file> [--now <ms>] [--min-seq <n>]");
  process.exit(2);
}

const [signedPath, keysPath] = positional;
const now = option("--now") !== undefined ? Number(option("--now")) : Date.now();
const minSeq = option("--min-seq") !== undefined ? Number(option("--min-seq")) : 0;
if (!Number.isInteger(now) || !Number.isInteger(minSeq)) {
  console.error("ERROR args: --now and --min-seq must be whole numbers");
  process.exit(2);
}

let text;
let keys;
try {
  text = readFileSync(signedPath, "utf8");
} catch (error) {
  console.error(`ERROR input: cannot read ${signedPath}: ${error.message}`);
  process.exit(1);
}
try {
  keys = JSON.parse(readFileSync(keysPath, "utf8"));
} catch (error) {
  console.error(`ERROR input: cannot read ${keysPath}: ${error.message}`);
  process.exit(1);
}

const result = verifySignedRegistry({ text, keys, now, minSeq });
if (!result.ok) {
  console.error(`FAIL ${result.error.code}: ${result.error.message}`);
  process.exit(1);
}
console.log(describeResult(result));
for (const skipped of result.skipped) console.log(`  skipped ${skipped.reason}`);
if (result.stale) console.log("NOTE the list is past its expiry but inside the 14-day grace: it is stale");
console.log(`OK seq ${result.seq}: ${result.servers.length} servers accepted`);
