import type { Effect, Frame, MemberState, PartyState, SocketAuth, SocketResult } from "./types.js";
import type { Runtime } from "./runtime.js";
import { handleChat } from "./chat.js";
import { applyControl, type ControlContext } from "./controls.js";
import { markConnected, removeMember, spendControlBudget, spendFrameBudget } from "./party.js";
import {
  activityFrame,
  byeFrame,
  errorFrame,
  membersFrame,
  queueFrame,
  stateFrame,
  welcomeFrame,
} from "./views.js";

const SUBPROTOCOL = "bitchord.v1";
const TOKEN_PREFIX = "bitchord.token.";
const MEMBERSHIP_ACTIONS = new Set(["kick", "setMaxMembers", "setHostOnlyControl"]);

function tokenFromAuth(auth: SocketAuth): string {
  if (typeof auth.token === "string" && auth.token !== "") return auth.token;
  for (const protocol of auth.protocols ?? []) {
    if (protocol.startsWith(TOKEN_PREFIX)) return protocol.slice(TOKEN_PREFIX.length);
  }
  return "";
}

function reject(status: number, text: string): SocketResult {
  return { ok: false, status, text, subprotocol: null, effects: [] };
}

export function wsConnect(
  rt: Runtime,
  connId: string,
  partyCode: string,
  auth: SocketAuth,
): SocketResult {
  rt.begin();
  const token = tokenFromAuth(auth);
  if (token === "") return reject(401, "missing token");
  const party = rt.party(partyCode);
  if (party === undefined) return reject(404, "no such party");
  const member = party.members.find((m) => m.token === token);
  if (member === undefined) return reject(401, "bad token");

  const origin = typeof auth.origin === "string" ? auth.origin : "";
  if (origin !== "" && !rt.config.allowed_origins.includes(origin)) {
    return reject(403, "origin not allowed");
  }

  const offered = auth.protocols ?? [];
  const subprotocol = offered.includes(SUBPROTOCOL) ? SUBPROTOCOL : null;

  // One socket per member. The old socket is closed silently: a replacement is
  // not a disconnect, so it must not mark the member away or broadcast.
  const previous = rt.socketOf(party, member.memberId);
  if (previous !== null && previous !== connId) {
    rt.closeAndDetach(previous, 1000, "replaced");
  }

  rt.state.conns[connId] = { partyCode: party.code, memberId: member.memberId };
  markConnected(party, member, true, rt.now());
  rt.send(
    connId,
    welcomeFrame(member, party, rt.now(), rt.config.chat_enabled, rt.config.chat_e2ee_enabled),
  );
  rt.broadcast(party, membersFrame(party, rt.now()));
  return { ok: true, subprotocol, effects: rt.takeEffects() };
}

function dispatchControl(
  rt: Runtime,
  party: PartyState,
  member: MemberState,
  connId: string,
  frame: Record<string, unknown>,
): void {
  const action = typeof frame.action === "string" ? frame.action : "";
  const queueBefore = party.playback.queueSeq;
  const ctx: ControlContext = {
    nowMs: rt.now(),
    config: rt.config,
    kickMember: (memberId: string): Effect[] => {
      const conns = rt.connsOfMember(party, memberId);
      removeMember(party, memberId, rt.now());
      for (const target of conns) {
        rt.send(target, byeFrame("kicked", "The host removed you from this party."));
        rt.closeAndDetach(target, 1000, "kicked");
      }
      return [];
    },
  };
  const result = applyControl(party, member, action, frame, ctx);
  if (!result.ok) {
    rt.send(connId, errorFrame(result.error, result.message));
    return;
  }
  rt.effects.push(...result.effects);
  if (party.playback.queueSeq !== queueBefore) {
    rt.broadcast(party, queueFrame(party, rt.now()));
  }
  rt.broadcast(party, stateFrame(party, rt.now(), rt.now()));
  if (MEMBERSHIP_ACTIONS.has(action)) {
    rt.broadcast(party, membersFrame(party, rt.now()));
  }
  rt.broadcast(party, activityFrame(member, action, result.detail, rt.now()));
}

function partyMember(party: PartyState, memberId: string): MemberState | undefined {
  return party.members.find((m) => m.memberId === memberId);
}

/** Feed one client frame. Unknown and untyped frames are ignored with no cost. */
export function wsMessage(rt: Runtime, connId: string, frame: unknown): Effect[] {
  rt.begin();
  const conn = rt.conn(connId);
  if (conn === undefined) return rt.takeEffects();
  const party = rt.findPartyByCode(conn.partyCode);
  if (party === undefined) return rt.takeEffects();
  const member = partyMember(party, conn.memberId);
  if (member === undefined) return rt.takeEffects();
  if (frame === null || typeof frame !== "object" || Array.isArray(frame)) {
    return rt.takeEffects();
  }
  const raw = frame as Record<string, unknown>;
  const kind = typeof raw.type === "string" ? raw.type : "";
  if (kind === "") return rt.takeEffects();

  // A chat frame needs a connected sender and a party that has chat on; a
  // disabled or unconnected chat frame is ignored like an unknown type.
  if (kind === "chat" && (!rt.config.chat_enabled || !member.connected)) {
    return rt.takeEffects();
  }
  // An encrypted chat frame on a server with the extension off is ignored like
  // an unknown type, so it costs no frame budget.
  if (kind === "chat" && raw.enc !== undefined && !rt.config.chat_e2ee_enabled) {
    return rt.takeEffects();
  }

  const now = rt.now();
  if (!spendFrameBudget(member, now, rt.config)) {
    rt.send(connId, errorFrame("rate_limited", "Too many messages at once."));
    return rt.takeEffects();
  }
  member.lastSeenMs = rt.now();

  switch (kind) {
    case "ping":
      rt.send(connId, {
        type: "pong",
        clientMs: raw.clientMs === undefined ? null : raw.clientMs,
        serverMs: rt.now(),
      });
      break;
    case "sync":
      rt.send(connId, stateFrame(party, rt.now(), rt.now()));
      break;
    case "syncQueue":
      rt.send(connId, queueFrame(party, rt.now()));
      break;
    case "report":
      break;
    case "chat":
      handleChat(rt, party, member, connId, raw);
      break;
    case "control": {
      const controlMember = partyMember(party, conn.memberId)!;
      if (!spendControlBudget(controlMember, rt.now(), rt.config)) {
        rt.send(connId, errorFrame("rate_limited", "Too many controls at once."));
        break;
      }
      dispatchControl(rt, party, controlMember, connId, raw);
      break;
    }
    default:
      break;
  }
  return rt.takeEffects();
}

export function wsClose(rt: Runtime, connId: string): Effect[] {
  rt.begin();
  const conn = rt.conn(connId);
  if (conn === undefined) return rt.takeEffects();
  const party = rt.findPartyByCode(conn.partyCode);
  rt.detach(connId);
  if (party === undefined) return rt.takeEffects();
  const member = partyMember(party, conn.memberId);
  if (member === undefined) return rt.takeEffects();
  // A stale socket (replaced, kicked or left) is already gone.
  if (rt.socketOf(party, member.memberId) !== null) return rt.takeEffects();
  markConnected(party, member, false, rt.now());
  rt.broadcast(party, membersFrame(party, rt.now()));
  return rt.takeEffects();
}
