import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  LIMITS,
  buildPayload,
  checkAddress,
  payloadBytes,
  signEnvelope,
  toBase64Url,
  validateRegistry,
  verifySignedRegistry,
} from "../scripts/lib/registry.mjs";

const root = new URL("..", import.meta.url).pathname;
const serversPath = join(root, "registry/servers.json");
const vectorPath = join(root, "docs/registry-test-vector.json");
const keygenPath = join(root, "scripts/registry-keygen.mjs");
const signPath = join(root, "scripts/registry-sign.mjs");
const validatePath = join(root, "scripts/registry-validate.mjs");
const pubkeyPath = join(root, "scripts/registry-pubkey.mjs");

import {
  compareWithKeys,
  derivePublicKey,
  fingerprintOf,
  rewriteKeysDocument,
} from "../scripts/registry-pubkey.mjs";

const vector = JSON.parse(readFileSync(vectorPath, "utf8"));
const publicKeys = vector.publicKeys;

interface Entry {
  [field: string]: unknown;
}

function entry(over: Entry = {}): Entry {
  return {
    id: "test-hub-1",
    label: "Test hub",
    address: "https://hub.example.test",
    region: "global",
    tier: "official",
    status: "active",
    operator: "maintainer",
    ...over,
  };
}

function rulesOf(servers: Entry[]): string[] {
  return validateRegistry({ servers }).map((problem: { rule: string }) => problem.rule);
}

function one(over: Entry): string[] {
  return rulesOf([entry(over)]);
}

function verify(text: unknown, options: { now?: number; minSeq?: number } = {}) {
  return verifySignedRegistry({
    text,
    keys: publicKeys,
    now: options.now ?? vector.now,
    minSeq: options.minSeq ?? 0,
  });
}

describe("registry source file", () => {
  it("the published servers.json follows every rule", () => {
    const document = JSON.parse(readFileSync(serversPath, "utf8"));
    expect(validateRegistry(document)).toEqual([]);
    expect(document.servers[0].id).toBe("cloudflare-main");
    expect(document.servers[0].tier).toBe("official");
  });

  it("the validate CLI accepts the published file", () => {
    const output = execFileSync(process.execPath, [validatePath], { encoding: "utf8", cwd: root });
    expect(output).toContain("OK registry/servers.json");
  });
});

describe("entry rules", () => {
  it("accepts a minimal valid entry and unknown extra fields", () => {
    expect(rulesOf([entry()])).toEqual([]);
    expect(rulesOf([entry({ note: "ignored", homepage: "https://example.test" })])).toEqual([]);
  });

  it("checks the id format", () => {
    for (const id of ["ab", "a".repeat(33), "Upper", "has space", "under_score", "dot.dot"]) {
      expect(one({ id }), `id ${id}`).toContain("id-format");
    }
    for (const id of ["abc", "a-b-1", "a".repeat(32)]) {
      expect(one({ id }), `id ${id}`).toEqual([]);
    }
  });

  it("checks the label length in characters", () => {
    expect(one({ label: "" })).toContain("label-length");
    expect(one({ label: "a".repeat(41) })).toContain("label-length");
    expect(one({ label: "é".repeat(40) })).toEqual([]);
    expect(one({ label: "a".repeat(40) })).toEqual([]);
  });

  it("checks the region length", () => {
    expect(one({ region: "" })).toContain("region-length");
    expect(one({ region: "x".repeat(25) })).toContain("region-length");
    expect(one({ region: "in" })).toEqual([]);
  });

  it("checks tier and status values", () => {
    expect(one({ tier: "partner" })).toContain("tier-value");
    expect(one({ status: "paused" })).toContain("status-value");
    expect(one({ tier: "community" })).toEqual([]);
    expect(one({ status: "inactive" })).toEqual([]);
  });

  it("checks the operator handle", () => {
    expect(one({ operator: "" })).toContain("operator-format");
    expect(one({ operator: "bad name" })).toContain("operator-format");
    expect(one({ operator: "a".repeat(40) })).toContain("operator-format");
    expect(one({ operator: "A-b-1" })).toEqual([]);
  });

  it("names a missing field", () => {
    const missing = entry();
    delete missing.address;
    expect(rulesOf([missing])).toContain("field-address");
  });

  it("rejects an entry that is not an object", () => {
    expect(rulesOf(["nope" as unknown as Entry])).toContain("entry-object");
  });
});

describe("address rules", () => {
  const rejected: Array<[string, string]> = [
    ["http://hub.example.test", "address-https"],
    ["ftp://hub.example.test", "address-https"],
    ["https://203.0.113.7", "address-ip-literal"],
    ["https://203.0.113.7:8443/path", "address-ip-literal"],
    ["https://[2001:db8::1]", "address-ip-literal"],
    ["https://localhost:8443", "address-localhost"],
    ["https://hub.local", "address-private-suffix"],
    ["https://hub.internal", "address-private-suffix"],
    ["https://hub.lan", "address-private-suffix"],
    ["https://hub.home.arpa", "address-private-suffix"],
    ["https://user:pass@hub.example.test", "address-credentials"],
    ["https://user@hub.example.test", "address-credentials"],
    ["https://hub.example.test/?a=1", "address-query-fragment"],
    ["https://hub.example.test/#frag", "address-query-fragment"],
    ["", "address-required"],
    ["not a url", "address-https"],
  ];

  it.each(rejected)("rejects %s", (address, rule) => {
    expect(one({ address })).toContain(rule);
  });

  it("accepts a port, a path and an uppercase host", () => {
    expect(one({ address: "https://hub.example.test:8443/rooms" })).toEqual([]);
    expect(one({ address: "https://HUB.Example.TEST" })).toEqual([]);
  });

  it("normalises the host and drops the trailing slash", () => {
    expect(checkAddress("https://HUB.Example.TEST:443/")).toEqual({
      ok: true,
      value: "https://hub.example.test",
      host: "hub.example.test",
    });
    expect(checkAddress("https://hub.example.test:8443/rooms/").value).toBe(
      "https://hub.example.test:8443/rooms",
    );
    expect(checkAddress("http://hub.example.test")).toMatchObject({ ok: false, rule: "address-https" });
  });
});

describe("list rules", () => {
  it("rejects a duplicate id", () => {
    expect(rulesOf([entry(), entry({ address: "https://other.example.test" })])).toContain("duplicate-id");
  });

  it("rejects a duplicate normalised address", () => {
    expect(
      rulesOf([entry(), entry({ id: "test-hub-2", address: "https://HUB.example.TEST/" })]),
    ).toContain("duplicate-address");
  });

  it("allows three active official servers by one operator", () => {
    const list = [
      entry({ id: "hub-a", address: "https://a.example.test", tier: "official" }),
      entry({ id: "hub-b", address: "https://b.example.test", tier: "official" }),
      entry({ id: "hub-c", address: "https://c.example.test", tier: "official" }),
    ];
    expect(rulesOf(list)).toEqual([]);
  });

  it("allows two active community servers and rejects the third", () => {
    const two = [
      entry({ id: "hub-a", address: "https://a.example.test", tier: "community" }),
      entry({ id: "hub-b", address: "https://b.example.test", tier: "community" }),
    ];
    expect(rulesOf(two)).toEqual([]);
    expect(
      rulesOf([...two, entry({ id: "hub-c", address: "https://c.example.test", tier: "community" })]),
    ).toContain("operator-active-limit");
  });

  it("allows two active community servers plus any number of official servers", () => {
    const list = [
      entry({ id: "hub-a", address: "https://a.example.test", tier: "community" }),
      entry({ id: "hub-b", address: "https://b.example.test", tier: "community" }),
      entry({ id: "hub-c", address: "https://c.example.test", tier: "official" }),
      entry({ id: "hub-d", address: "https://d.example.test", tier: "official" }),
      entry({ id: "hub-e", address: "https://e.example.test", tier: "official" }),
      entry({ id: "hub-f", address: "https://f.example.test", tier: "official" }),
    ];
    expect(rulesOf(list)).toEqual([]);
  });

  it("does not count inactive community servers against the operator limit", () => {
    const list = [
      entry({ id: "hub-a", address: "https://a.example.test", tier: "community" }),
      entry({ id: "hub-b", address: "https://b.example.test", tier: "community" }),
      entry({ id: "hub-c", address: "https://c.example.test", tier: "community", status: "inactive" }),
    ];
    expect(rulesOf(list)).toEqual([]);
  });

  it("rejects more than 200 servers", () => {
    const list = Array.from({ length: LIMITS.maxServers + 1 }, (_, index) =>
      entry({
        id: `hub-${index}`,
        address: `https://hub-${index}.example.test`,
        operator: `operator-${index}`,
      }),
    );
    expect(rulesOf(list)).toContain("too-many-servers");
  });
});

describe("signing and verification", () => {
  it("signs a payload and reads it back", () => {
    const now = Date.parse("2026-12-02T00:00:00Z");
    const payload = buildPayload({ servers: [entry()], now });
    const envelope = signEnvelope(payloadBytes(payload), {
      privateKey: vector.privateKey,
      keyId: vector.keyId,
    });
    const result = verify(JSON.stringify(envelope), { now });
    expect(result.ok).toBe(true);
    expect(result.seq).toBe(payload.seq);
    expect(result.servers).toHaveLength(1);
    expect(result.skipped).toEqual([]);
    expect(result.stale).toBe(false);
  });

  it("refuses a payload signed with another key", () => {
    const now = Date.parse("2026-12-02T00:00:00Z");
    const payload = buildPayload({ servers: [entry()], now });
    const envelope = signEnvelope(payloadBytes(payload), {
      privateKey: vector.privateKey,
      keyId: vector.keyId,
    });
    envelope.sig = toBase64Url(Buffer.alloc(70, 1));
    expect(verify(JSON.stringify(envelope), { now })).toMatchObject({
      ok: false,
      error: { code: "signature-invalid" },
    });
  });

  it("signs and verifies through the CLI", () => {
    const dir = mkdtempSync(join(tmpdir(), "registry-sign-"));
    try {
      const out = join(dir, "servers.signed.json");
      execFileSync(
        process.execPath,
        [signPath, "--now", String(vector.now), "--out", out],
        {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, REGISTRY_SIGNING_KEY: vector.privateKey, REGISTRY_KEY_ID: vector.keyId },
        },
      );
      const result = verify(readFileSync(out, "utf8"));
      expect(result.ok).toBe(true);
      expect(result.servers.map((server: Entry) => server.id)).toEqual(["cloudflare-main"]);
      expect(result.seq).toBe(Math.floor(vector.now / 1000));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("shared test vector", () => {
  it("warns that the key pair is test-only", () => {
    expect(vector.warning.toLowerCase()).toContain("test-only");
    expect(vector.privateKey).toBeTruthy();
  });

  for (const testCase of vector.cases) {
    it(testCase.name, () => {
      const text = testCase.generator === "oversize" ? "x".repeat(300 * 1024) : testCase.input;
      const result = verify(text, { now: testCase.now, minSeq: testCase.minSeq });
      const expected = testCase.expect;
      if (expected.ok) {
        expect(result.ok, JSON.stringify(result)).toBe(true);
        expect(result.servers).toHaveLength(expected.servers);
        expect(result.skipped).toHaveLength(expected.skipped);
        expect(result.stale).toBe(expected.stale);
      } else {
        expect(result.ok).toBe(false);
        expect(result.error.code).toBe(expected.error);
      }
    });
  }
});

describe("pubkey script", () => {
  function makeKeyPair() {
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    return {
      publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
      privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    };
  }

  function runPubkey(args: string[], env: Record<string, string | undefined> = {}) {
    const base: Record<string, string | undefined> = { ...process.env };
    delete base.REGISTRY_SIGNING_KEY;
    delete base.REGISTRY_KEY_ID;
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete base[name];
      else base[name] = value;
    }
    return spawnSync(process.execPath, [pubkeyPath, ...args], { cwd: root, encoding: "utf8", env: base });
  }

  function withKeysFile(keys: unknown[]): { dir: string; path: string } {
    const dir = mkdtempSync(join(tmpdir(), "registry-pubkey-"));
    const path = join(dir, "public-keys.json");
    writeFileSync(path, JSON.stringify({ keys }, null, 2));
    return { dir, path };
  }

  it("derives the public key and fingerprint of the same pair", () => {
    const pair = makeKeyPair();
    const derived = derivePublicKey(pair.privateKey);
    expect(derived.publicKey).toBe(pair.publicKey);
    expect(derived.fingerprint).toBe(fingerprintOf(pair.publicKey));
  });

  it("reports MATCH for the same key pair and exits 0", () => {
    const pair = makeKeyPair();
    const { dir, path } = withKeysFile([{ keyId: "k1", publicKey: pair.publicKey }]);
    try {
      const result = runPubkey(["--compare", path], { REGISTRY_SIGNING_KEY: pair.privateKey });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Result: MATCH");
      expect(result.stdout).toContain("Fingerprint: " + fingerprintOf(pair.publicKey));
      expect(result.stdout).toContain("Public key: " + pair.publicKey);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports MISMATCH with both fingerprints and exits non-zero", () => {
    const pair = makeKeyPair();
    const other = makeKeyPair();
    const { dir, path } = withKeysFile([{ keyId: "k1", publicKey: other.publicKey }]);
    try {
      const result = runPubkey(["--compare", path], { REGISTRY_SIGNING_KEY: pair.privateKey });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain("Result: MISMATCH");
      expect(result.stdout).toContain(fingerprintOf(pair.publicKey));
      expect(result.stdout).toContain(fingerprintOf(other.publicKey));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports MISSING for an unknown key id and exits non-zero", () => {
    const pair = makeKeyPair();
    const { dir, path } = withKeysFile([{ keyId: "k1", publicKey: pair.publicKey }]);
    try {
      const result = runPubkey(["--compare", path], {
        REGISTRY_SIGNING_KEY: pair.privateKey,
        REGISTRY_KEY_ID: "k2",
      });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain("Result: MISSING");
      expect(result.stdout).toContain("k2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prints a valid JSON snippet that verification accepts", () => {
    const pair = makeKeyPair();
    const result = runPubkey(["--json"], { REGISTRY_SIGNING_KEY: pair.privateKey });
    expect(result.status).toBe(0);
    const line = result.stdout.split("\n").find((text: string) => text.startsWith('{"keyId":'));
    expect(line).toBeTruthy();
    const snippet = JSON.parse(line as string);
    expect(snippet).toEqual({ keyId: "k1", publicKey: pair.publicKey });

    const now = Date.parse("2026-12-02T00:00:00Z");
    const payload = buildPayload({ servers: [entry()], now });
    const envelope = signEnvelope(payloadBytes(payload), { privateKey: pair.privateKey, keyId: "k1" });
    const verified = verifySignedRegistry({
      text: JSON.stringify(envelope),
      keys: { keys: [snippet] },
      now,
    });
    expect(verified.ok).toBe(true);
  });

  it("exits non-zero with no key material for an unset or garbage variable", () => {
    const garbage = "not-a-key-ABCDEF0123456789";
    for (const env of [{}, { REGISTRY_SIGNING_KEY: garbage }]) {
      const result = runPubkey(["--json"], env);
      expect(result.status).not.toBe(0);
      const output = result.stdout + result.stderr;
      expect(output).toContain("REGISTRY_SIGNING_KEY");
      expect(output).not.toContain(garbage);
      expect(output).not.toContain("Public key:");
      expect(output).not.toContain("PublicKey");
    }
  });

  it("never prints any part of the private key on stdout or stderr", () => {
    const pair = makeKeyPair();
    const result = runPubkey(["--json"], { REGISTRY_SIGNING_KEY: pair.privateKey });
    expect(result.status).toBe(0);
    const output = result.stdout + result.stderr;
    const windows = [0, 10, 20, 40, 60, Math.floor(pair.privateKey.length / 2), pair.privateKey.length - 12];
    for (const start of windows) {
      const window = pair.privateKey.slice(start, start + 12);
      expect(window).toHaveLength(12);
      expect(output, `window at ${start}`).not.toContain(window);
    }
  });

  it("rewrites an empty keys list, replaces a wrong entry and keeps other key ids", () => {
    const newKey = makeKeyPair();
    const oldKey = makeKeyPair();
    const other = makeKeyPair();

    const empty = rewriteKeysDocument({ keys: [] }, "k1", newKey.publicKey);
    expect(empty).toEqual({ keys: [{ keyId: "k1", publicKey: newKey.publicKey }] });

    const replaced = rewriteKeysDocument(
      { keys: [{ keyId: "k1", publicKey: oldKey.publicKey }, { keyId: "k2", publicKey: other.publicKey }] },
      "k1",
      newKey.publicKey,
    );
    expect(replaced.keys).toHaveLength(2);
    expect(replaced.keys[0]).toEqual({ keyId: "k1", publicKey: newKey.publicKey });
    expect(replaced.keys[1]).toEqual({ keyId: "k2", publicKey: other.publicKey });

    const added = rewriteKeysDocument(
      { keys: [{ keyId: "k1", publicKey: other.publicKey }] },
      "k2",
      newKey.publicKey,
    );
    expect(added.keys).toEqual([
      { keyId: "k1", publicKey: other.publicKey },
      { keyId: "k2", publicKey: newKey.publicKey },
    ]);

    const fromInvalid = rewriteKeysDocument([], "k1", newKey.publicKey);
    expect(fromInvalid).toEqual({ keys: [{ keyId: "k1", publicKey: newKey.publicKey }] });

    const compared = compareWithKeys(added, "k2", newKey.publicKey, fingerprintOf(newKey.publicKey));
    expect(compared.result).toBe("MATCH");
  });
});

describe("keygen script", () => {
  it("prints the keys and writes no file", () => {
    const dir = mkdtempSync(join(tmpdir(), "registry-keygen-"));
    try {
      const output = execFileSync(process.execPath, [keygenPath], { encoding: "utf8", cwd: dir });
      expect(output).toContain("Key id suggestion: k1");
      expect(output).toContain("publicKey");
      expect(output).toContain("REGISTRY_SIGNING_KEY");
      expect(output).toContain("never commit or share it");
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
