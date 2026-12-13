import type { HttpRequest, HttpResult, HttpResponse } from "./types.js";
import type { Runtime } from "./runtime.js";
import { createParty, getParty, joinRoute, leaveParty, previewParty } from "./rest.js";
import { headerValue, json, plain } from "./request.js";
import { loadReport } from "./capacity.js";

/** Route one REST request. Pure: effects are returned, never performed. */
export function handleHttp(rt: Runtime, req: HttpRequest): HttpResult {
  rt.begin();
  const path = req.path.split("?")[0];
  const method = req.method.toUpperCase();
  const origin = headerValue(req, "origin");
  const allowedOrigin = origin !== "" && rt.config.allowed_origins.includes(origin);

  let response: HttpResponse;
  if (method === "OPTIONS") {
    if (origin !== "" && !allowedOrigin) {
      response = plain(403, "origin not allowed\n");
    } else {
      response = { status: 204 };
    }
  } else if (method === "GET" && path === "/") {
    const members = Object.values(rt.state.parties).reduce(
      (total, party) => total + party.members.length,
      0,
    );
    response = json(200, {
      service: "bitchord-listen-together",
      members,
      parties: Object.keys(rt.state.parties).length,
      serverMs: rt.now(),
    });
  } else if (method === "GET" && path === "/healthz") {
    const load = loadReport(rt.state, rt.config);
    response = json(200, load === null ? { ok: true, serverMs: rt.now() } : { ok: true, serverMs: rt.now(), load });
  } else if (method === "GET" && path === "/api/time") {
    response = json(200, { serverMs: rt.now() });
  } else if (method === "POST" && path === "/api/parties") {
    response = createParty(rt, req);
  } else {
    const join = /^\/api\/parties\/([^/]+)\/join$/.exec(path);
    const preview = /^\/api\/parties\/([^/]+)\/preview$/.exec(path);
    const leave = /^\/api\/parties\/([^/]+)\/leave$/.exec(path);
    const get = /^\/api\/parties\/([^/]+)$/.exec(path);
    if (method === "POST" && join !== null) {
      response = joinRoute(rt, decodeURIComponent(join[1]), req);
    } else if (method === "GET" && preview !== null) {
      response = previewParty(rt, decodeURIComponent(preview[1]));
    } else if (method === "POST" && leave !== null) {
      response = leaveParty(rt, decodeURIComponent(leave[1]), req);
    } else if (method === "GET" && get !== null) {
      response = getParty(rt, decodeURIComponent(get[1]), req);
    } else {
      response = plain(404, "404 page not found\n");
    }
  }

  if (allowedOrigin) {
    response.headers = {
      ...(response.headers ?? {}),
      "Access-Control-Allow-Origin": origin,
      Vary: "Origin",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    };
  }
  return { response, effects: rt.takeEffects() };
}
