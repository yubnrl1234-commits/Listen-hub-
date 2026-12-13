import type { HttpRequest, HttpResponse } from "./types.js";
import type { Runtime } from "./runtime.js";
import { defaultMaxMembers } from "./config.js";
import { joinParty, newParty, removeMember } from "./party.js";
import { bearerToken, clientIp, decodeBody, json, jsonError, validateIdentity } from "./request.js";
import { createRefused, joinRefused } from "./capacity.js";
import { byeFrame, joinedOrder, memberView, membersFrame, partySnapshot } from "./views.js";

export function createParty(rt: Runtime, req: HttpRequest): HttpResponse {
  const ip = clientIp(rt, req);
  if (!rt.limiter.allow(ip, rt.now())) {
    const limit = rt.config.create_rate_per_minute;
    const noun = limit === 1 ? "party" : "parties";
    return jsonError(
      429,
      "create_rate_limited",
      `You can create up to ${limit} ${noun} per minute. Please try again shortly.`,
    );
  }
  const decoded = decodeBody(rt, req);
  if (!decoded.ok) return decoded.response;
  const validated = validateIdentity(decoded.value);
  if (!validated.ok) return jsonError(422, "validation_error", validated.message ?? "");

  if (createRefused(rt.state, rt.config)) {
    return jsonError(
      503,
      "server_full",
      "The party server is busy. Please try again in a few minutes.",
    );
  }

  let code = "";
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = rt.generateCode();
    if (rt.state.parties[candidate] === undefined) {
      code = candidate;
      break;
    }
  }
  if (code === "") return jsonError(503, "code_exhausted", "Could not allocate a party code.");

  const maxMembers = validated.maxMembers ?? defaultMaxMembers(rt.config);
  const party = newParty(code, maxMembers, rt.now(), rt.config.state_heartbeat_ms);
  if (validated.autoplayEnabled !== undefined) {
    party.playback.autoplayEnabled = validated.autoplayEnabled;
  }
  rt.state.parties[code] = party;

  const joined = joinParty(party, validated.identity!, "", rt.now(), rt.random, rt.config);
  if (!joined.ok) {
    delete rt.state.parties[code];
    return jsonError(joined.status, joined.error, joined.message);
  }
  return json(201, {
    code,
    token: joined.member.token,
    you: memberView(joined.member),
    party: partySnapshot(party, rt.now()),
  });
}

export function joinRoute(rt: Runtime, code: string, req: HttpRequest): HttpResponse {
  const decoded = decodeBody(rt, req);
  if (!decoded.ok) return decoded.response;
  const validated = validateIdentity(decoded.value);
  if (!validated.ok) return jsonError(422, "validation_error", validated.message ?? "");
  const party = rt.party(code);
  if (party === undefined) {
    return jsonError(404, "no_such_party", "No party with that code.");
  }
  if (joinRefused(rt.state, rt.config)) {
    return jsonError(
      503,
      "server_full",
      "The party server is busy. Please try again in a few minutes.",
    );
  }
  const joined = joinParty(
    party,
    validated.identity!,
    bearerToken(req),
    rt.now(),
    rt.random,
    rt.config,
  );
  if (!joined.ok) return jsonError(joined.status, joined.error, joined.message);
  return json(200, {
    code: party.code,
    token: joined.member.token,
    you: memberView(joined.member),
    party: partySnapshot(party, rt.now()),
  });
}

export function getParty(rt: Runtime, code: string, req: HttpRequest): HttpResponse {
  const token = bearerToken(req);
  if (token === "") return jsonError(401, "unauthorized", "Missing bearer token.");
  const party = rt.party(code);
  if (party === undefined) return jsonError(404, "no_such_party", "No party with that code.");
  const member = party.members.find((m) => m.token === token);
  if (member === undefined) {
    return jsonError(401, "bad_token", "This device is not a member of that party.");
  }
  return json(200, partySnapshot(party, rt.now()));
}

export function previewParty(rt: Runtime, code: string): HttpResponse {
  const party = rt.party(code);
  if (party === undefined) return jsonError(404, "no_such_party", "No party with that code.");
  const ordered = joinedOrder(party.members);
  const host = ordered.find((member) => member.isHost);
  return json(200, {
    code: party.code,
    hostName: host ? host.displayName : "",
    memberCount: party.members.length,
    maxMembers: party.maxMembers,
    isFull: party.members.length >= party.maxMembers,
    members: ordered.map((member) => ({
      displayName: member.displayName,
      avatarUrl: member.avatarUrl,
      isHost: member.isHost,
    })),
  });
}

export function leaveParty(rt: Runtime, code: string, req: HttpRequest): HttpResponse {
  const token = bearerToken(req);
  if (token === "") return jsonError(401, "unauthorized", "Missing bearer token.");
  const party = rt.party(code);
  if (party === undefined) return jsonError(404, "no_such_party", "No party with that code.");
  const member = party.members.find((m) => m.token === token);
  if (member === undefined) {
    return jsonError(401, "bad_token", "This device is not a member of that party.");
  }
  const memberId = member.memberId;
  removeMember(party, memberId, rt.now());
  const frame = membersFrame(party, rt.now());
  for (const connId of rt.connsOfMember(party, memberId)) {
    rt.send(connId, byeFrame("left"));
    rt.detach(connId);
  }
  rt.broadcastExcept(party, frame, memberId);
  return json(200, { ok: true });
}
