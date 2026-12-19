import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

/**
 * Shared code of the server registry: the rules of docs/REGISTRY.md, the
 * address normalisation, the signing helper and the client verification.
 *
 * Only node:crypto is used. Nothing here writes a file or touches the network.
 */

export const LIMITS = Object.freeze({
  /** A published list holds at most this many servers. */
  maxServers: 200,
  /** A published signed file must be under 256 KB. */
  maxFileBytes: 256 * 1024,
  /** A cached list may be used this long past expiresAtMs, flagged stale. */
  staleGraceMs: 14 * 24 * 60 * 60 * 1000,
  /** issuedAtMs may be at most this far in the future. */
  futureIssuedMs: 24 * 60 * 60 * 1000,
  /** At most this many active community servers per operator. Official servers have no per-operator limit. */
  maxActivePerOperator: 2,
  /** The only payload version this client accepts. */
  payloadVersion: 1,
});

export const PATTERNS = Object.freeze({
  id: /^[a-z0-9-]{3,32}$/,
  operator: /^[A-Za-z0-9-]{1,39}$/,
});

const PRIVATE_SUFFIXES = [".local", ".internal", ".lan", ".home.arpa"];
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** The fields every registry entry must carry, in the order they are checked. */
export const REQUIRED_FIELDS = ["id", "label", "address", "region", "tier", "status", "operator"];

/** The failure of one rule. [entry] names the server, [rule] is stable for tests. */
function problem(entry, rule, message) {
  return { entry, rule, message: `${entry}: ${message}` };
}

/** A verification failure. */
function failure(code, message) {
  return { ok: false, error: { code, message } };
}

/* ------------------------------------------------------------------ base64url */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const REVERSE = new Map([...ALPHABET].map((char, index) => [char, index]));

/** The unpadded base64url text of [bytes]. */
export function toBase64Url(bytes) {
  const buffer = Buffer.from(bytes);
  let out = "";
  for (let index = 0; index < buffer.length; index += 3) {
    const rest = buffer.length - index;
    const b0 = buffer[index];
    const b1 = rest > 1 ? buffer[index + 1] : 0;
    const b2 = rest > 2 ? buffer[index + 2] : 0;
    out += ALPHABET[b0 >> 2];
    out += ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (rest > 1) out += ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)];
    if (rest > 2) out += ALPHABET[b2 & 0x3f];
  }
  return out;
}

/** The bytes of unpadded base64url [text], or null when the text is not canonical. */
export function fromBase64Url(text) {
  if (typeof text !== "string" || text.length % 4 === 1) return null;
  for (const char of text) if (!REVERSE.has(char)) return null;
  const out = Buffer.alloc(Math.floor((text.length * 3) / 4));
  let target = 0;
  for (let index = 0; index < text.length; index += 4) {
    const rest = text.length - index;
    const v0 = REVERSE.get(text[index]);
    const v1 = rest > 1 ? REVERSE.get(text[index + 1]) : 0;
    const v2 = rest > 2 ? REVERSE.get(text[index + 2]) : 0;
    const v3 = rest > 3 ? REVERSE.get(text[index + 3]) : 0;
    if (rest === 2 && (v1 & 0x0f) !== 0) return null;
    if (rest === 3 && (v2 & 0x03) !== 0) return null;
    const block = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (target < out.length) out[target++] = (block >> 16) & 0xff;
    if (target < out.length) out[target++] = (block >> 8) & 0xff;
    if (target < out.length) out[target++] = block & 0xff;
  }
  return out;
}

/* ------------------------------------------------------------------ addresses */

/**
 * Checks one address against the rules and returns its normal form:
 * lower-case host, no default port, no trailing slash.
 */
export function checkAddress(text) {
  if (typeof text !== "string" || text.trim() === "") {
    return { ok: false, rule: "address-required", message: "address must be a non-empty string" };
  }
  if (!/^https:\/\//i.test(text)) {
    return { ok: false, rule: "address-https", message: "address must start with https://" };
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, rule: "address-url", message: `address is not a valid URL: ${text}` };
  }
  if (url.protocol !== "https:") {
    return { ok: false, rule: "address-https", message: `address must use https, not ${url.protocol}` };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, rule: "address-credentials", message: "address must not carry a username or a password" };
  }
  if (url.search !== "" || url.hash !== "") {
    return { ok: false, rule: "address-query-fragment", message: "address must not carry a query or a fragment" };
  }
  const host = url.hostname.toLowerCase();
  if (host.startsWith("[") || host.includes(":")) {
    return { ok: false, rule: "address-ip-literal", message: `address must use a DNS name, not an IPv6 literal: ${host}` };
  }
  if (IPV4.test(host)) {
    return { ok: false, rule: "address-ip-literal", message: `address must use a DNS name, not an IPv4 literal: ${host}` };
  }
  if (host === "localhost") {
    return { ok: false, rule: "address-localhost", message: "address must not be localhost" };
  }
  for (const suffix of PRIVATE_SUFFIXES) {
    if (host === suffix.slice(1) || host.endsWith(suffix)) {
      return { ok: false, rule: "address-private-suffix", message: `address must not end in ${suffix}` };
    }
  }
  const path = url.pathname.replace(/\/+$/, "");
  return { ok: true, value: `https://${url.host}${path}`, host };
}

/* ------------------------------------------------------------------ validation */

/** Every rule of one entry. Returns a list of problems; empty means valid. */
export function validateEntry(entry, where) {
  const errors = [];
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    return [problem(where, "entry-object", "the entry must be a JSON object")];
  }
  for (const field of REQUIRED_FIELDS) {
    if (entry[field] === undefined) errors.push(problem(where, `field-${field}`, `missing field "${field}"`));
  }
  if (entry.id !== undefined) {
    if (typeof entry.id !== "string" || !PATTERNS.id.test(entry.id)) {
      errors.push(problem(where, "id-format", 'id must match [a-z0-9-]{3,32}'));
    }
  }
  if (entry.label !== undefined) {
    const length = typeof entry.label === "string" ? [...entry.label].length : -1;
    if (length < 1 || length > 40) {
      errors.push(problem(where, "label-length", "label must be 1 to 40 characters"));
    }
  }
  if (entry.address !== undefined) {
    const checked = checkAddress(entry.address);
    if (!checked.ok) errors.push(problem(where, checked.rule, checked.message));
  }
  if (entry.region !== undefined) {
    const length = typeof entry.region === "string" ? [...entry.region].length : -1;
    if (length < 1 || length > 24) {
      errors.push(problem(where, "region-length", "region must be 1 to 24 characters"));
    }
  }
  if (entry.tier !== undefined && entry.tier !== "official" && entry.tier !== "community") {
    errors.push(problem(where, "tier-value", 'tier must be "official" or "community"'));
  }
  if (entry.status !== undefined && entry.status !== "active" && entry.status !== "inactive") {
    errors.push(problem(where, "status-value", 'status must be "active" or "inactive"'));
  }
  if (entry.operator !== undefined) {
    if (typeof entry.operator !== "string" || !PATTERNS.operator.test(entry.operator)) {
      errors.push(problem(where, "operator-format", "operator must match [A-Za-z0-9-]{1,39}"));
    }
  }
  return errors;
}

/**
 * Every rule of the source file registry/servers.json.
 * Unknown fields are allowed and ignored.
 */
export function validateRegistry(document) {
  const errors = [];
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    return [problem("registry", "document-object", "the file must hold one JSON object")];
  }
  const servers = document.servers;
  if (!Array.isArray(servers)) {
    return [problem("registry", "servers-array", 'the file needs a "servers" array')];
  }
  if (servers.length > LIMITS.maxServers) {
    errors.push(
      problem("registry", "too-many-servers", `${servers.length} servers, the limit is ${LIMITS.maxServers}`),
    );
  }
  const ids = new Map();
  const addresses = new Map();
  const activePerOperator = new Map();

  servers.forEach((entry, index) => {
    const id = entry !== null && typeof entry === "object" ? entry.id : undefined;
    const where = `servers[${index}]${typeof id === "string" ? ` (${id})` : ""}`;
    const entryErrors = validateEntry(entry, where);
    if (entryErrors.length > 0) {
      errors.push(...entryErrors);
      return;
    }
    if (ids.has(entry.id)) {
      errors.push(problem(where, "duplicate-id", `id "${entry.id}" is already used by servers[${ids.get(entry.id)}]`));
    } else {
      ids.set(entry.id, index);
    }
    const normalised = checkAddress(entry.address).value;
    if (addresses.has(normalised)) {
      errors.push(
        problem(where, "duplicate-address", `address ${normalised} is already used by servers[${addresses.get(normalised)}]`),
      );
    } else {
      addresses.set(normalised, index);
    }
    if (entry.status === "active" && entry.tier === "community") {
      const count = (activePerOperator.get(entry.operator) ?? 0) + 1;
      activePerOperator.set(entry.operator, count);
      if (count > LIMITS.maxActivePerOperator) {
        errors.push(
          problem(
            where,
            "operator-active-limit",
            `operator ${entry.operator} already has ${LIMITS.maxActivePerOperator} active community servers`,
          ),
        );
      }
    }
  });
  return errors;
}

/** True when [text] is larger than the published file limit. */
export function checkFileSize(text) {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes >= LIMITS.maxFileBytes) {
    return { ok: false, rule: "file-too-large", message: `the file is ${bytes} bytes, the limit is ${LIMITS.maxFileBytes}` };
  }
  return { ok: true, bytes };
}

/* ------------------------------------------------------------------ payload/sign */

/** The payload object of a signed list. seq is the Unix time in seconds at signing. */
export function buildPayload({ servers, now, seq, lifetimeMs = 30 * 24 * 60 * 60 * 1000 }) {
  return {
    v: LIMITS.payloadVersion,
    seq: seq ?? Math.floor(now / 1000),
    issuedAtMs: now,
    expiresAtMs: now + lifetimeMs,
    servers,
  };
}

/** The exact bytes that are signed: the UTF-8 JSON of the payload, no canonicalisation. */
export function payloadBytes(payload) {
  return Buffer.from(JSON.stringify(payload), "utf8");
}

/** Parses a PKCS8 DER private key in standard base64, the format of REGISTRY_SIGNING_KEY. */
export function parsePrivateKey(privateKey) {
  return createPrivateKey({
    key: Buffer.from(privateKey, "base64"),
    format: "der",
    type: "pkcs8",
  });
}

/** Signs [bytes] with a PKCS8 DER key in standard base64 and returns the envelope. */
export function signEnvelope(bytes, { privateKey, keyId }) {
  const key = parsePrivateKey(privateKey);
  const signature = sign("sha256", bytes, { key, dsaEncoding: "der" });
  return { keyId, payload: toBase64Url(bytes), sig: toBase64Url(signature) };
}

/** The public keys document: {"keys":[{"keyId":"k1","publicKey":"<spki base64>"}]}. */
export function findKey(keysDocument, keyId) {
  if (keysDocument === null || typeof keysDocument !== "object") return null;
  const keys = keysDocument.keys;
  if (!Array.isArray(keys)) return null;
  const found = keys.find((key) => key !== null && typeof key === "object" && key.keyId === keyId);
  if (!found || typeof found.publicKey !== "string" || found.publicKey === "") return null;
  return found;
}

/* ------------------------------------------------------------------ verify */

/**
 * The client verification algorithm of docs/REGISTRY.md.
 *
 * @param {object} input
 * @param {string} input.text the published signed file
 * @param {object} input.keys the trusted public keys
 * @param {number} input.now the current time in ms
 * @param {number} [input.minSeq] the highest seq this client already accepted
 */
export function verifySignedRegistry({ text, keys, now, minSeq = 0 }) {
  if (typeof text !== "string") return failure("file-not-text", "the signed file must be text");
  const size = checkFileSize(text);
  if (!size.ok) return failure(size.rule, size.message);

  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    return failure("envelope-not-json", "the signed file is not JSON");
  }
  if (envelope === null || typeof envelope !== "object" || Array.isArray(envelope)) {
    return failure("envelope-object", "the signed file must hold one JSON object");
  }
  for (const field of ["keyId", "payload", "sig"]) {
    if (typeof envelope[field] !== "string" || envelope[field] === "") {
      return failure("envelope-fields", `the envelope needs a non-empty string "${field}"`);
    }
  }

  const trusted = findKey(keys, envelope.keyId);
  if (trusted === null) return failure("unknown-key", `no trusted public key for keyId "${envelope.keyId}"`);

  const payloadRaw = fromBase64Url(envelope.payload);
  if (payloadRaw === null) return failure("payload-base64url", "the payload is not unpadded base64url");
  const signature = fromBase64Url(envelope.sig);
  if (signature === null) return failure("sig-base64url", "the signature is not unpadded base64url");

  let publicKey;
  try {
    publicKey = createPublicKey({
      key: Buffer.from(trusted.publicKey, "base64"),
      format: "der",
      type: "spki",
    });
  } catch {
    return failure("public-key-invalid", `the public key of "${envelope.keyId}" is not SPKI DER base64`);
  }
  let signatureValid = false;
  try {
    signatureValid = verify("sha256", payloadRaw, { key: publicKey, dsaEncoding: "der" }, signature);
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) return failure("signature-invalid", "the signature does not match the payload bytes");

  let payload;
  try {
    payload = JSON.parse(payloadRaw.toString("utf8"));
  } catch {
    return failure("payload-not-json", "the payload is not JSON");
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return failure("payload-object", "the payload must hold one JSON object");
  }
  if (payload.v !== LIMITS.payloadVersion) {
    return failure("payload-version", `payload v is ${JSON.stringify(payload.v)}, this client accepts v 1`);
  }
  if (!Number.isInteger(payload.seq) || payload.seq < 0) {
    return failure("payload-seq", "seq must be a whole number of seconds");
  }
  for (const field of ["issuedAtMs", "expiresAtMs"]) {
    if (!Number.isInteger(payload[field])) return failure("payload-times", `${field} must be whole milliseconds`);
  }
  if (payload.expiresAtMs <= payload.issuedAtMs) {
    return failure("payload-times", "expiresAtMs must be after issuedAtMs");
  }

  let stale = false;
  if (now >= payload.expiresAtMs) {
    if (now - payload.expiresAtMs > LIMITS.staleGraceMs) {
      return failure(
        "expired",
        `the list expired at ${payload.expiresAtMs} ms and the ${LIMITS.staleGraceMs / 86400000}-day grace is over`,
      );
    }
    stale = true;
  }
  if (payload.issuedAtMs > now + LIMITS.futureIssuedMs) {
    return failure("issued-in-future", `issuedAtMs is more than 24 hours after now (${payload.issuedAtMs})`);
  }
  if (minSeq > 0 && payload.seq < minSeq) {
    return failure("seq-rollback", `seq ${payload.seq} is lower than the last accepted seq ${minSeq}`);
  }
  if (!Array.isArray(payload.servers)) {
    return failure("payload-servers", "the payload needs a servers array");
  }

  const servers = [];
  const skipped = [];
  const ids = new Set();
  const addresses = new Set();
  payload.servers.forEach((entry, index) => {
    const id = entry !== null && typeof entry === "object" ? entry.id : undefined;
    const where = `servers[${index}]${typeof id === "string" ? ` (${id})` : ""}`;
    const errors = validateEntry(entry, where);
    if (errors.length === 0) {
      if (ids.has(entry.id)) {
        errors.push(problem(where, "duplicate-id", `id "${entry.id}" appears twice`));
      } else if (addresses.has(checkAddress(entry.address).value)) {
        errors.push(
          problem(where, "duplicate-address", `address ${checkAddress(entry.address).value} appears twice`),
        );
      }
    }
    if (errors.length > 0) {
      skipped.push({
        id: typeof id === "string" ? id : null,
        index,
        rule: errors[0].rule,
        reason: errors[0].message,
      });
      return;
    }
    ids.add(entry.id);
    addresses.add(checkAddress(entry.address).value);
    servers.push(entry);
  });

  return {
    ok: true,
    seq: payload.seq,
    issuedAtMs: payload.issuedAtMs,
    expiresAtMs: payload.expiresAtMs,
    stale,
    servers,
    skipped,
  };
}

/** A one-line summary of a successful verification. */
export function describeResult(result) {
  if (!result.ok) return `FAIL ${result.error.code}: ${result.error.message}`;
  const skipped = result.skipped.length === 0 ? "0" : `${result.skipped.length} (${result.skipped.map((s) => s.reason).join("; ")})`;
  const stale = result.stale ? ", stale" : "";
  return `OK seq ${result.seq}, ${result.servers.length} servers, ${skipped} skipped${stale}`;
}
