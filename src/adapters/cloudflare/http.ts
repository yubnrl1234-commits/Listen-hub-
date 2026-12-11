// Translate between a Worker Request/Response and the engine's plain objects.

import type { HttpRequest, HttpResponse } from "../../engine/index.js";

const TEXT_TYPE = "text/plain; charset=utf-8";

export function headersToObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, name) => {
    out[name.toLowerCase()] = value;
  });
  return out;
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** The documented error body: {"error": <code>, "message": <text>}. */
export function jsonError(status: number, error: string, message: string): Response {
  return jsonResponse(status, { error, message });
}

/** Plain text, with the newline the reference server adds. */
export function plainResponse(status: number, text: string): Response {
  return new Response(`${text}\n`, {
    status,
    headers: { "Content-Type": TEXT_TYPE },
  });
}

export async function toEngineRequest(
  request: Request,
  remoteAddress: string,
): Promise<HttpRequest> {
  const url = new URL(request.url);
  return {
    method: request.method,
    path: `${url.pathname}${url.search}`,
    headers: headersToObject(request.headers),
    rawBody: await request.text(),
    remoteAddress,
  };
}

/** Write an engine response as a Worker Response. */
export function toResponse(response: HttpResponse): Response {
  const headers = new Headers(response.headers ?? {});
  if (response.body !== undefined) {
    if (headers.get("Content-Type") === null) headers.set("Content-Type", "application/json");
    return new Response(JSON.stringify(response.body), {
      status: response.status,
      headers,
    });
  }
  if (response.text !== undefined) {
    if (headers.get("Content-Type") === null) headers.set("Content-Type", TEXT_TYPE);
    const text = response.text.endsWith("\n") ? response.text : `${response.text}\n`;
    return new Response(text, { status: response.status, headers });
  }
  return new Response(null, { status: response.status, headers });
}
