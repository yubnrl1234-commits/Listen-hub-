// The Worker: health, create, forwarding. No room logic lives here. A party is
// one PartyRoom object, addressed by its code; the per-IP creation limit is one
// IpLimiter object, addressed by the client IP.

import { newCode } from "../../engine/util.js";
import type { EngineConfig } from "../../engine/types.js";
import { workerConfig } from "./config.js";
import { jsonError, plainResponse } from "./http.js";
import { parseRestRoute, parseWebSocketPath } from "../shared/routes.js";
import { CODE_HEADER, TAKEN_HEADER } from "./room.js";

export { PartyRoom } from "./room.js";
export { IpLimiter } from "./limiter.js";

/** One create plus five retries. */
const CREATE_ATTEMPTS = 6;
const HINTS: Record<string, string> = {
  NA: "enam",
  SA: "sam",
  EU: "weur",
  AS: "apac",
  OC: "oc",
  AF: "afr",
};

export interface Env {
  PARTY: DurableObjectNamespace;
  IP_LIMITER: DurableObjectNamespace;
  [key: string]: unknown;
}

interface RoomStub {
  fetch(request: Request, init?: RequestInit & { cf?: { locationHint?: string } }): Promise<Response>;
}

/** Milliseconds since this Worker instance started, set on the first request. */
let startedAt = 0;
function serverMs(): number {
  if (startedAt === 0) startedAt = Date.now();
  return Date.now() - startedAt;
}

function cryptoRandom(): number {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return buffer[0] / 4294967296;
}

function roomStub(env: Env, code: string): RoomStub {
  return env.PARTY.get(env.PARTY.idFromName(code)) as unknown as RoomStub;
}

/** A location hint is advisory and used only for a create. */
function hintOf(request: Request): string | null {
  const cf = (request as unknown as { cf?: { continent?: string } }).cf;
  const continent = typeof cf?.continent === "string" ? cf.continent : "";
  return HINTS[continent] ?? null;
}

function initFor(hint: string | null): RequestInit & { cf?: { locationHint?: string } } {
  return hint === null ? {} : { cf: { locationHint: hint } };
}

/** Copy the client headers, minus the internal header only the Worker sets. */
function forwardedHeaders(request: Request): Headers {
  const headers = new Headers(request.headers);
  headers.delete(CODE_HEADER);
  headers.delete(TAKEN_HEADER);
  headers.delete("host");
  return headers;
}

/** The 429 body the engine sends, so both adapters answer with one text. */
function creationLimited(limit: number): Response {
  const noun = limit === 1 ? "party" : "parties";
  return jsonError(
    429,
    "create_rate_limited",
    `You can create up to ${limit} ${noun} per minute. Please try again shortly.`,
  );
}

/** CORS preflight without a party, as the engine answers it. */
function preflight(request: Request, config: EngineConfig): Response {
  const origin = request.headers.get("origin") ?? "";
  const allowed = origin !== "" && config.allowed_origins.includes(origin);
  if (origin !== "" && !allowed) return plainResponse(403, "origin not allowed");
  const headers = new Headers();
  if (allowed) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  }
  return new Response(null, { status: 204, headers });
}

async function createParty(request: Request, env: Env, config: EngineConfig): Promise<Response> {
  const ip = request.headers.get("cf-connecting-ip") ?? "";
  if (config.create_rate_per_minute > 0) {
    const limiter = env.IP_LIMITER.get(env.IP_LIMITER.idFromName(ip || "unknown"));
    const reply = await limiter.fetch("https://limiter/allow", { method: "POST" });
    const verdict = (await reply.json()) as { allowed?: boolean; limit?: number };
    if (verdict.allowed !== true) return creationLimited(verdict.limit ?? config.create_rate_per_minute);
  }

  const body = await request.arrayBuffer();
  const origin = request.headers.get("origin");
  const hint = hintOf(request);
  for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
    const code = newCode(cryptoRandom);
    const headers = forwardedHeaders(request);
    headers.set(CODE_HEADER, code);
    if (origin !== null) headers.set("origin", origin);
    const forwarded = new Request("https://party.internal/api/parties", {
      method: "POST",
      headers,
      body,
    });
    const response = await roomStub(env, code).fetch(forwarded, initFor(hint));
    if (response.headers.get(TAKEN_HEADER) === "1") continue;
    return response;
  }
  return jsonError(503, "code_exhausted", "Could not allocate a party code.");
}

async function forward(env: Env, code: string, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const forwarded = new Request(`https://party.internal${url.pathname}${url.search}`, {
    method: request.method,
    headers: forwardedHeaders(request),
    body: hasBody ? await request.arrayBuffer() : undefined,
    redirect: "manual",
  });
  return roomStub(env, code).fetch(forwarded);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const config = workerConfig(env);

    if (request.method === "GET" && url.pathname === "/healthz") {
      return new Response(JSON.stringify({ ok: true, serverMs: serverMs() }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (request.method === "OPTIONS") return preflight(request, config);

    const wsCode = parseWebSocketPath(url.pathname);
    if (wsCode !== null) return forward(env, wsCode, request);

    const route = parseRestRoute(request.method, url.pathname);
    switch (route.kind) {
      case "create":
        return createParty(request, env, config);
      case "join":
      case "preview":
      case "leave":
      case "party":
        return forward(env, route.code, request);
      default:
        return plainResponse(404, "404 page not found");
    }
  },
};
