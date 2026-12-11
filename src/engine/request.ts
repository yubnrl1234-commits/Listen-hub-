import type { HttpRequest, HttpResponse } from "./types.js";
import type { Runtime } from "./runtime.js";
import type { Identity } from "./party.js";

export function headerValue(req: HttpRequest, name: string): string {
  const headers = req.headers ?? {};
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) return value;
  }
  return "";
}

export function json(status: number, body: unknown): HttpResponse {
  return { status, headers: { "Content-Type": "application/json" }, body };
}

export function jsonError(status: number, error: string, message: string): HttpResponse {
  return json(status, { error, message });
}

export function plain(status: number, text: string): HttpResponse {
  return { status, text };
}

interface DecodedBody {
  ok: true;
  value: Record<string, unknown>;
}

interface DecodeFailure {
  ok: false;
  response: HttpResponse;
}

function byteLength(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/** Parse one JSON value and report where it ends, to detect a second value. */
function parseFirstJson(text: string): { value: unknown; rest: string } {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth += 1;
    else if (ch === "}" || ch === "]") {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    } else if (depth === 0 && /\s/.test(ch)) {
      continue;
    } else if (depth === 0 && i === 0 && /[0-9\-tfn]/.test(ch)) {
      end = -2;
      break;
    }
  }
  if (end === -2) {
    const value = JSON.parse(text) as unknown;
    return { value, rest: "" };
  }
  if (end <= 0) throw new Error("invalid");
  const value = JSON.parse(text.slice(0, end)) as unknown;
  return { value, rest: text.slice(end) };
}

export function decodeBody(rt: Runtime, req: HttpRequest): DecodedBody | DecodeFailure {
  const raw =
    req.rawBody !== undefined
      ? req.rawBody
      : req.body === undefined
        ? ""
        : JSON.stringify(req.body);
  if (byteLength(raw) > rt.config.request_max_bytes) {
    return {
      ok: false,
      response: jsonError(413, "request_too_large", "Request body is too large."),
    };
  }
  const text = raw.trim();
  if (text === "") {
    return { ok: false, response: jsonError(422, "invalid_json", "Malformed JSON body.") };
  }
  let value: unknown;
  let rest: string;
  try {
    const parsed = parseFirstJson(text);
    value = parsed.value;
    rest = parsed.rest.trim();
  } catch {
    return { ok: false, response: jsonError(422, "invalid_json", "Malformed JSON body.") };
  }
  if (rest !== "") {
    return {
      ok: false,
      response: jsonError(422, "invalid_json", "Request body must contain one JSON object."),
    };
  }
  if (value === null) return { ok: true, value: {} };
  if (typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, response: jsonError(422, "invalid_json", "Malformed JSON body.") };
  }
  return { ok: true, value: value as Record<string, unknown> };
}

export interface ValidatedIdentity {
  ok: boolean;
  message?: string;
  identity?: Identity;
  maxMembers?: number | undefined;
  autoplayEnabled?: boolean | undefined;
}

export function validateIdentity(body: Record<string, unknown>): ValidatedIdentity {
  const userId = typeof body.userId === "string" ? body.userId.trim() : "";
  if (userId === "" || userId.length > 128) {
    return { ok: false, message: "userId must be between 1 and 128 characters" };
  }
  const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
  if (deviceId === "" || deviceId.length > 128) {
    return { ok: false, message: "deviceId must be between 1 and 128 characters" };
  }
  const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
  if (displayName === "" || displayName.length > 80) {
    return { ok: false, message: "displayName must be between 1 and 80 characters" };
  }
  let avatarUrl: string | null = null;
  if (body.avatarUrl !== undefined && body.avatarUrl !== null) {
    if (typeof body.avatarUrl !== "string") {
      return { ok: false, message: "avatarUrl must be an http(s) URL" };
    }
    const trimmed = body.avatarUrl.trim();
    if (trimmed !== "") {
      if (trimmed.length > 1000) {
        return { ok: false, message: "avatarUrl must not exceed 1000 characters" };
      }
      if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
        return { ok: false, message: "avatarUrl must be an http(s) URL" };
      }
      avatarUrl = trimmed;
    }
  }
  let maxMembers: number | undefined;
  if (body.maxMembers !== undefined && body.maxMembers !== null) {
    if (typeof body.maxMembers !== "number" || !Number.isInteger(body.maxMembers)) {
      return { ok: false, message: "maxMembers must be between 2 and 10" };
    }
    if (body.maxMembers < 2 || body.maxMembers > 10) {
      return { ok: false, message: "maxMembers must be between 2 and 10" };
    }
    maxMembers = body.maxMembers;
  }
  let autoplayEnabled: boolean | undefined;
  if (typeof body.autoplayEnabled === "boolean") autoplayEnabled = body.autoplayEnabled;
  return {
    ok: true,
    identity: { userId, deviceId, displayName, avatarUrl },
    maxMembers,
    autoplayEnabled,
  };
}

export function bearerToken(req: HttpRequest): string {
  const auth = headerValue(req, "authorization");
  const space = auth.indexOf(" ");
  if (space === -1) return "";
  if (auth.slice(0, space).toLowerCase() !== "bearer") return "";
  return auth.slice(space + 1).trim();
}

export function clientIp(rt: Runtime, req: HttpRequest): string {
  if (rt.config.trust_proxy) {
    const forwarded = headerValue(req, "x-forwarded-for");
    if (forwarded !== "") {
      const parts = forwarded.split(",");
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const candidate = parts[i].trim();
        if (candidate === "") continue;
        const host = candidate
          .replace(/^\[/, "")
          .replace(/\](:\d+)?$/, "")
          .replace(/:\d+$/, "");
        return /^[0-9a-fA-F:.]+$/.test(host) ? host : "";
      }
    }
  }
  return req.remoteAddress ?? "";
}
