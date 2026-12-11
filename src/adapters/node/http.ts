// Translate one node:http request into an engine request and write the engine
// response. No routing or validation happens here: the engine owns both.

import type { IncomingMessage, ServerResponse } from "node:http";

import type { Effect, Engine, HttpResponse } from "../../engine/index.js";

const TEXT_TYPE = "text/plain; charset=utf-8";
const TOO_LARGE = '{"error":"request_too_large","message":"Request body is too large."}';

export interface HttpContext {
  engine: Engine;
  /** Re-arm the heartbeat timer after the engine call. */
  schedule(): void;
  /** One line per request: method, path and status. */
  log(line: string): void;
  /** Perform the request's effects, if it produced any. */
  applyEffects(effects: Effect[]): void;
}

/** Read the raw body. Returns null when it is over the configured limit. */
function readBody(req: IncomingMessage, limit: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const finish = (value: string | null): void => {
      if (done) return;
      done = true;
      resolve(value);
    };
    req.on("data", (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > limit) {
        // Drain the rest so the connection stays usable, and refuse the body.
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => finish(Buffer.concat(chunks).toString("utf8")));
    req.on("error", (error) => {
      if (done) {
        reject(error);
        return;
      }
      done = true;
      reject(error);
    });
  });
}

function headersOf(req: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers[name] = value;
    else if (Array.isArray(value)) headers[name] = value.join(", ");
  }
  return headers;
}

/** The nearest hop is the first entry. Only an address-shaped value is kept. */
function firstForwarded(value: string | undefined): string {
  if (value === undefined) return "";
  const first = value.split(",")[0]?.trim() ?? "";
  return /^[0-9a-fA-F:.]+$/.test(first) ? first : "";
}

function writeResponse(res: ServerResponse, response: HttpResponse): void {
  const headers: Record<string, string> = { ...(response.headers ?? {}) };
  let payload: Buffer;
  if (response.body !== undefined) {
    payload = Buffer.from(JSON.stringify(response.body), "utf8");
    headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
  } else if (response.text !== undefined) {
    const text = response.text.endsWith("\n") ? response.text : `${response.text}\n`;
    payload = Buffer.from(text, "utf8");
    headers["Content-Type"] = headers["Content-Type"] ?? TEXT_TYPE;
  } else {
    payload = Buffer.alloc(0);
  }
  if (response.status === 204 || response.status === 304) {
    res.writeHead(response.status, headers);
    res.end();
    return;
  }
  headers["Content-Length"] = String(payload.length);
  res.writeHead(response.status, headers);
  res.end(payload);
}

export async function handleHttpRequest(
  ctx: HttpContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = req.url ?? "/";
  const method = (req.method ?? "GET").toUpperCase();
  const path = url.split("?")[0];
  const limit = ctx.engine.config.request_max_bytes;

  let rawBody: string | null;
  try {
    rawBody = await readBody(req, limit);
  } catch {
    rawBody = "";
  }

  if (rawBody === null) {
    // Drain whatever is left, then answer with the documented error body.
    req.resume();
    const payload = Buffer.from(TOO_LARGE, "utf8");
    res.writeHead(413, {
      "Content-Type": "application/json",
      "Content-Length": String(payload.length),
      Connection: "close",
    });
    res.end(payload);
    ctx.log(`${method} ${path} 413`);
    return;
  }

  const headers = headersOf(req);
  // The engine reads the last hop; the adapter setting says first entry.
  if (ctx.engine.config.trust_proxy) {
    const forwarded = firstForwarded(headers["x-forwarded-for"]);
    if (forwarded !== "") headers["x-forwarded-for"] = forwarded;
  }

  const result = ctx.engine.httpRequest({
    method,
    path: url,
    headers,
    rawBody,
    remoteAddress: req.socket.remoteAddress ?? "",
  });
  ctx.applyEffects(result.effects);
  writeResponse(res, result.response);
  ctx.log(`${method} ${path} ${result.response.status}`);
  ctx.schedule();
}
