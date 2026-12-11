import type {
  Effect,
  EngineConfig,
  EngineOptions,
  EngineState,
  HttpRequest,
  HttpResult,
  IpLimiter,
  PartyState,
  SocketAuth,
  SocketResult,
} from "./types.js";
import { DEFAULT_CONFIG, resolveConfig } from "./config.js";
import { Runtime } from "./runtime.js";
import { handleHttp } from "./http.js";
import { wsClose, wsConnect, wsMessage } from "./ws.js";
import { expiredMembers, isExpired, removeMember } from "./party.js";
import { cloneJson } from "./util.js";
import type { RandomFn } from "./util.js";
import { membersFrame, stateFrame } from "./views.js";

export const ENGINE_VERSION = "0.0.0";

export interface EngineSnapshot {
  engine: string;
  state: EngineState;
}

export interface Engine {
  readonly config: EngineConfig;
  httpRequest(request: HttpRequest): HttpResult;
  wsConnect(connId: string, partyCode: string, auth: SocketAuth): SocketResult;
  wsMessage(connId: string, frame: unknown): Effect[];
  wsClose(connId: string): Effect[];
  tick(): Effect[];
  nextDeadline(): number | null;
  snapshot(): EngineSnapshot;
  restore(snapshot: EngineSnapshot): void;
}

function emptyState(): EngineState {
  return { parties: {}, conns: {}, limiter: { windows: {}, sweptMs: 0 } };
}

/** Fixed-window per-IP limiter kept inside the snapshot. */
function defaultLimiter(state: EngineState, config: EngineConfig): IpLimiter {
  const windowMs = 60000;
  return {
    allow(key: string, nowMs: number): boolean {
      const limit = config.create_rate_per_minute;
      if (limit <= 0) return true;
      const { windows } = state.limiter;
      const size = Object.keys(windows).length;
      const full = config.rate_limit_max_entries > 0 && size >= config.rate_limit_max_entries;
      if (nowMs - state.limiter.sweptMs >= 1000 || full) {
        for (const [entryKey, entry] of Object.entries(windows)) {
          if (nowMs - entry.startMs >= windowMs) delete windows[entryKey];
        }
        state.limiter.sweptMs = nowMs;
      }
      const entry = windows[key];
      if (entry === undefined || nowMs - entry.startMs >= windowMs) {
        if (
          entry === undefined &&
          config.rate_limit_max_entries > 0 &&
          Object.keys(windows).length >= config.rate_limit_max_entries
        ) {
          return false;
        }
        windows[key] = { startMs: nowMs, count: 1 };
        return true;
      }
      if (entry.count >= limit) return false;
      entry.count += 1;
      return true;
    },
  };
}

function partyHasSocket(state: EngineState, party: PartyState): boolean {
  for (const conn of Object.values(state.conns)) {
    if (conn.partyCode === party.code) return true;
  }
  return false;
}

export function createEngine(options: EngineOptions): Engine {
  if (typeof options.now !== "function") {
    throw new Error("createEngine needs a now() function");
  }
  const config = resolveConfig(options.config ?? {});
  const random: RandomFn = options.random ?? Math.random;
  const state = emptyState();
  const limiter = options.ipLimiter ?? defaultLimiter(state, config);
  const rt = new Runtime(state, config, random, limiter, options.now, options.generateCode);

  function tick(): Effect[] {
    rt.begin();
    const now = rt.now();
    const interval = config.state_heartbeat_ms;

    // 1. Heartbeat: one state frame per due party that has a socket.
    for (const party of Object.values(state.parties)) {
      if (now < party.nextBeatMs) continue;
      if (partyHasSocket(state, party)) {
        rt.broadcast(party, stateFrame(party, rt.now(), rt.now()));
      }
      while (party.nextBeatMs <= now) party.nextBeatMs += interval;
    }

    // 2. Sweep: drop members past the grace period, then expired parties.
    const changed: PartyState[] = [];
    for (const [code, party] of Object.entries(state.parties)) {
      const gone = expiredMembers(party, now, config);
      for (const member of gone) removeMember(party, member.memberId, now);
      if (isExpired(party, now, config)) {
        delete state.parties[code];
        for (const [connId, conn] of Object.entries(state.conns)) {
          if (conn.partyCode === party.code) {
            delete state.conns[connId];
            rt.close(connId, 1000, "expired");
          }
        }
        continue;
      }
      if (gone.length > 0) changed.push(party);
    }
    for (const party of changed) {
      rt.broadcast(party, membersFrame(party, rt.now()));
    }
    return rt.takeEffects();
  }

  return {
    config,
    httpRequest: (request: HttpRequest): HttpResult => handleHttp(rt, request),
    wsConnect: (connId: string, partyCode: string, auth: SocketAuth): SocketResult =>
      wsConnect(rt, connId, partyCode, auth),
    wsMessage: (connId: string, frame: unknown): Effect[] => wsMessage(rt, connId, frame),
    wsClose: (connId: string): Effect[] => wsClose(rt, connId),
    tick,
    nextDeadline(): number | null {
      let next: number | null = null;
      for (const party of Object.values(state.parties)) {
        if (next === null || party.nextBeatMs < next) next = party.nextBeatMs;
      }
      return next;
    },
    snapshot(): EngineSnapshot {
      return { engine: ENGINE_VERSION, state: cloneJson(state) };
    },
    restore(snapshot: EngineSnapshot): void {
      if (snapshot === null || typeof snapshot !== "object" || snapshot.state === undefined) {
        throw new Error("snapshot must contain state");
      }
      const next = cloneJson(snapshot.state);
      if (next.parties === undefined || next.conns === undefined || next.limiter === undefined) {
        throw new Error("snapshot state is incomplete");
      }
      state.parties = next.parties;
      state.conns = next.conns;
      state.limiter = next.limiter;
    },
  };
}

export { DEFAULT_CONFIG };
