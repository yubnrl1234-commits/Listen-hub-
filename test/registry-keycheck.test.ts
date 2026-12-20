import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { fingerprintOf } from "../scripts/registry-pubkey.mjs";

const root = new URL("..", import.meta.url).pathname;
const scriptPath = join(root, "scripts/registry-keycheck.sh");

interface KeyPair {
  publicKey: string;
  privateKey: string;
}

function makeKeyPair(): KeyPair {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  };
}

interface Setup {
  privateKey?: string;
  keysFile?: string;
  keyId?: string;
  fixPublicKey?: string;
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  log: string;
  summary: string;
  output: string;
}

function runScript(setup: Setup, bashFlags: string[] = ["-e"]): RunResult {
  const dir = mkdtempSync(join(tmpdir(), "registry-keycheck-"));
  try {
    cpSync(join(root, "scripts"), join(dir, "scripts"), { recursive: true });
    mkdirSync(join(dir, "registry"), { recursive: true });
    const keysPath = join(dir, "registry/public-keys.json");
    if (setup.keysFile !== undefined) writeFileSync(keysPath, setup.keysFile);

    const summaryPath = join(dir, "summary.md");
    const outputPath = join(dir, "output.txt");
    writeFileSync(summaryPath, "");
    writeFileSync(outputPath, "");

    const env: Record<string, string | undefined> = { ...process.env };
    delete env.REGISTRY_SIGNING_KEY;
    delete env.REGISTRY_KEY_ID;
    delete env.FIX_PUBLIC_KEY;
    env.GITHUB_STEP_SUMMARY = summaryPath;
    env.GITHUB_OUTPUT = outputPath;
    env.FIX_PUBLIC_KEY = setup.fixPublicKey ?? "false";
    if (setup.privateKey !== undefined) env.REGISTRY_SIGNING_KEY = setup.privateKey;
    if (setup.keyId !== undefined) env.REGISTRY_KEY_ID = setup.keyId;

    const result = spawnSync("bash", [...bashFlags, scriptPath], {
      cwd: dir,
      encoding: "utf8",
      env,
    });
    const stdout = result.stdout ?? "";
    const stderr = result.stderr ?? "";
    return {
      status: result.status,
      stdout,
      stderr,
      log: stdout + stderr,
      summary: readFileSync(summaryPath, "utf8"),
      output: readFileSync(outputPath, "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function keysFile(entries: Array<{ keyId: string; publicKey: string }>): string {
  return JSON.stringify({ keys: entries }, null, 2) + "\n";
}

/** Asserts that no 12-character window of the private key appears in any text. */
function expectNoPrivateKey(pair: KeyPair, ...texts: string[]): void {
  const starts = [
    0,
    10,
    20,
    40,
    60,
    Math.floor(pair.privateKey.length / 2),
    pair.privateKey.length - 12,
  ];
  for (const text of texts) {
    for (const start of starts) {
      const window = pair.privateKey.slice(start, start + 12);
      expect(window, `window at ${start}`).toHaveLength(12);
      expect(text, `private key window at ${start}`).not.toContain(window);
    }
  }
}

function expectOutput(result: RunResult, lines: string[]): void {
  const present = result.output.split("\n").filter((line: string) => line.length > 0);
  for (const line of lines) expect(present).toContain(line);
}

describe("key check script", () => {
  it("MATCH: exits 0, writes result=MATCH and the derived snippet", () => {
    const pair = makeKeyPair();
    const result = runScript({
      privateKey: pair.privateKey,
      keysFile: keysFile([{ keyId: "k1", publicKey: pair.publicKey }]),
    });
    expect(result.status).toBe(0);
    expectOutput(result, ["result=MATCH", "key_id=k1"]);
    expect(result.output).toContain("fingerprint=" + fingerprintOf(pair.publicKey));
    expect(result.log).toContain("Key comparison: MATCH");
    expect(result.summary).toContain("- Result: **MATCH**");
    expect(result.summary).toContain(JSON.stringify({ keyId: "k1", publicKey: pair.publicKey }));
    expectNoPrivateKey(pair, result.log, result.summary, result.output);
  });

  it("MISMATCH with FIX_PUBLIC_KEY=false: exits 1, writes files, tells how to repair", () => {
    const pair = makeKeyPair();
    const other = makeKeyPair();
    const result = runScript({
      privateKey: pair.privateKey,
      keysFile: keysFile([{ keyId: "k1", publicKey: other.publicKey }]),
      fixPublicKey: "false",
    });
    expect(result.status).toBe(1);
    expectOutput(result, ["result=MISMATCH", "key_id=k1"]);
    expect(result.summary).toContain("- Result: **MISMATCH**");
    expect(result.summary).toContain("Fingerprint in registry/public-keys.json");
    expect(result.summary).toContain(fingerprintOf(pair.publicKey));
    expect(result.summary).toContain(fingerprintOf(other.publicKey));
    expect(result.summary).toContain(JSON.stringify({ keyId: "k1", publicKey: pair.publicKey }));
    expect(result.log).toContain("::error title=Registry key check::MISMATCH");
    expect(result.log).toContain("fix_public_key");
    expect(result.log).toContain("merge the pull request");
    expect(result.summary).toContain("fix_public_key");
    expectNoPrivateKey(pair, result.log, result.summary, result.output);
  });

  it("MISMATCH with FIX_PUBLIC_KEY=true: exits 0 so the repair step can run", () => {
    const pair = makeKeyPair();
    const other = makeKeyPair();
    const result = runScript({
      privateKey: pair.privateKey,
      keysFile: keysFile([{ keyId: "k1", publicKey: other.publicKey }]),
      fixPublicKey: "true",
    });
    expect(result.status).toBe(0);
    expectOutput(result, ["result=MISMATCH", "key_id=k1"]);
    expect(result.summary).toContain("- Result: **MISMATCH**");
    expect(result.log).not.toContain("::error");
    expectNoPrivateKey(pair, result.log, result.summary, result.output);
  });

  it("MISSING: exits 1 when the key id is absent from the keys file", () => {
    const pair = makeKeyPair();
    const result = runScript({
      privateKey: pair.privateKey,
      keysFile: keysFile([{ keyId: "k1", publicKey: pair.publicKey }]),
      keyId: "k2",
      fixPublicKey: "false",
    });
    expect(result.status).toBe(1);
    expectOutput(result, ["result=MISSING", "key_id=k2"]);
    expect(result.summary).toContain("- Result: **MISSING**");
    expect(result.summary).toContain(JSON.stringify({ keyId: "k2", publicKey: pair.publicKey }));
    expect(result.log).toContain("::error title=Registry key check::MISSING");
    expect(result.log).toContain("no entry for key id k2");
    expect(result.log).toContain("fix_public_key");
    expectNoPrivateKey(pair, result.log, result.summary, result.output);
  });

  it("MISSING with FIX_PUBLIC_KEY=true: exits 0 so the repair step can run", () => {
    const pair = makeKeyPair();
    const result = runScript({
      privateKey: pair.privateKey,
      keysFile: keysFile([{ keyId: "k1", publicKey: pair.publicKey }]),
      keyId: "k2",
      fixPublicKey: "true",
    });
    expect(result.status).toBe(0);
    expectOutput(result, ["result=MISSING", "key_id=k2"]);
    expect(result.log).not.toContain("::error");
    expectNoPrivateKey(pair, result.log, result.summary, result.output);
  });

  it("NOTSET: empty secret exits 0 with a notice and result=NOTSET", () => {
    const pair = makeKeyPair();
    const result = runScript({
      privateKey: "",
      keysFile: keysFile([{ keyId: "k1", publicKey: pair.publicKey }]),
    });
    expect(result.status).toBe(0);
    expectOutput(result, ["result=NOTSET"]);
    expect(result.summary).toContain("- Result: **NOTSET**");
    expect(result.log).toContain("::notice title=Registry key check::");
    expectNoPrivateKey(pair, result.log, result.summary, result.output);
  });

  it("garbage secret: exits 1 with a specific message and no key material", () => {
    const pair = makeKeyPair();
    const garbage = "not-a-key-ABCDEF0123456789";
    const result = runScript({
      privateKey: garbage,
      keysFile: keysFile([{ keyId: "k1", publicKey: pair.publicKey }]),
    });
    expect(result.status).toBe(1);
    expect(result.log).toContain("ERROR key-invalid:");
    expect(result.log).toContain("not a PKCS8 DER base64 private key");
    expect(result.log).not.toContain(garbage);
    expect(result.summary).toBe("");
    expect(result.output).toBe("");
    expectNoPrivateKey(pair, result.log, result.summary, result.output);
  });

  it("unreadable keys file: exits 1 with a specific message", () => {
    const pair = makeKeyPair();
    const result = runScript({ privateKey: pair.privateKey, keysFile: "{not json" });
    expect(result.status).toBe(1);
    expect(result.log).toContain("ERROR keys-file:");
    expect(result.log).toContain("registry/public-keys.json could not be read as JSON");
    expect(result.summary).toBe("");
    expect(result.output).toBe("");
    expectNoPrivateKey(pair, result.log, result.summary, result.output);
  });

  it("under bash -e: does not abort silently when the compare script exits non-zero", () => {
    const pair = makeKeyPair();
    const other = makeKeyPair();
    const result = runScript(
      {
        privateKey: pair.privateKey,
        keysFile: keysFile([{ keyId: "k1", publicKey: other.publicKey }]),
        fixPublicKey: "false",
      },
      ["-e"],
    );
    expect(result.status).toBe(1);
    expect(result.summary).toContain("- Result: **MISMATCH**");
    expectOutput(result, ["result=MISMATCH", "key_id=k1"]);
    expect(result.log).toContain("::error title=Registry key check::MISMATCH");
    expectNoPrivateKey(pair, result.log, result.summary, result.output);
  });
});
