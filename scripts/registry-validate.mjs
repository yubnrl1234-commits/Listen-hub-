#!/usr/bin/env node
/**
 * Checks registry/servers.json against every rule of docs/REGISTRY.md.
 *
 *   node scripts/registry-validate.mjs
 *   node scripts/registry-validate.mjs --probe [--base origin/main]
 *
 * With --probe, every entry that is new or changed compared with the git ref,
 * and that is active, must answer GET <address>/healthz with {"ok":true} within
 * 5 seconds. Redirects are not followed, and at most 10 entries are probed.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { checkFileSize, checkAddress, validateRegistry } from "./lib/registry.mjs";

const FILE = fileURLToPath(new URL("../registry/servers.json", import.meta.url));
const PROBE_LIMIT = 10;
const PROBE_TIMEOUT_MS = 5000;

const args = process.argv.slice(2);
const probe = args.includes("--probe");
const baseIndex = args.indexOf("--base");
const base = baseIndex >= 0 && args[baseIndex + 1] ? args[baseIndex + 1] : "origin/main";

function readRegistry() {
  const text = readFileSync(FILE, "utf8");
  const size = checkFileSize(text);
  if (!size.ok) {
    console.error(`ERROR registry: ${size.rule}: ${size.message}`);
    process.exit(1);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    console.error(`ERROR registry: file-not-json: ${error.message}`);
    process.exit(1);
  }
}

function previousServers(ref) {
  try {
    const text = execFileSync("git", ["show", `${ref}:registry/servers.json`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const parsed = JSON.parse(text);
    return Array.isArray(parsed.servers) ? parsed.servers : [];
  } catch {
    return [];
  }
}

function changedEntries(servers, ref) {
  const before = previousServers(ref);
  const byId = new Map(before.map((entry) => [entry.id, entry]));
  return servers.filter((entry) => {
    const old = byId.get(entry.id);
    return old === undefined || JSON.stringify(old) !== JSON.stringify(entry);
  });
}

async function probeEntry(entry) {
  const address = checkAddress(entry.address).value;
  const url = `${address}/healthz`;
  let response;
  try {
    response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
  } catch (error) {
    const reason = error.name === "TimeoutError" ? `no answer within ${PROBE_TIMEOUT_MS / 1000} s` : error.message;
    return { ok: false, reason };
  }
  if (response.status >= 300 && response.status < 400) {
    return { ok: false, reason: `HTTP ${response.status} redirect, this check does not follow redirects` };
  }
  if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
  let body;
  try {
    body = await response.json();
  } catch {
    return { ok: false, reason: "the body is not JSON" };
  }
  if (body === null || typeof body !== "object" || body.ok !== true) {
    return { ok: false, reason: 'the body has no "ok": true' };
  }
  return { ok: true };
}

const document = readRegistry();
const errors = validateRegistry(document);
if (errors.length > 0) {
  for (const error of errors) console.error(`ERROR ${error.rule}: ${error.message}`);
  console.error(`FAIL registry: ${errors.length} rule(s) broken`);
  process.exit(1);
}
const servers = document.servers;
console.log(`OK registry/servers.json: ${servers.length} servers, every rule holds`);

if (!probe) process.exit(0);

const changed = changedEntries(servers, base).filter((entry) => entry.status === "active");
if (changed.length === 0) {
  console.log(`OK probe: no new or changed active server compared with ${base}`);
  process.exit(0);
}
const targets = changed.slice(0, PROBE_LIMIT);
const skipped = changed.length - targets.length;
const failures = [];
for (const entry of targets) {
  const result = await probeEntry(entry);
  if (result.ok) {
    console.log(`OK probe ${entry.id}: ${entry.address}/healthz says ok`);
  } else {
    console.error(`ERROR probe ${entry.id}: ${result.reason}`);
    failures.push(entry.id);
  }
}
if (skipped > 0) {
  console.log(`NOTE probe: ${skipped} changed active entr${skipped === 1 ? "y was" : "ies were"} skipped, the limit is ${PROBE_LIMIT} per run`);
}
if (failures.length > 0) {
  console.error(`FAIL probe: ${failures.length} server(s) did not answer: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("OK probe: every changed active server answered");
