import type {
  ConnectionState,
  Effect,
  EngineConfig,
  EngineState,
  Frame,
  IpLimiter,
  PartyState,
} from "./types.js";
import type { RandomFn } from "./util.js";
import { newCode, normaliseCode } from "./util.js";

/** State plus the effect buffer every public call works against. */
export class Runtime {
  state: EngineState;
  config: EngineConfig;
  random: RandomFn;
  limiter: IpLimiter;
  /** The injected server clock, in milliseconds. */
  now: () => number;
  /** Draws a party code, unless the caller supplied its own generator. */
  generateCode: () => string;
  effects: Effect[] = [];

  constructor(
    state: EngineState,
    config: EngineConfig,
    random: RandomFn,
    limiter: IpLimiter,
    now: () => number,
    generateCode?: () => string,
  ) {
    this.state = state;
    this.config = config;
    this.random = random;
    this.limiter = limiter;
    this.now = now;
    this.generateCode = generateCode ?? (() => newCode(this.random));
  }

  begin(): void {
    this.effects = [];
  }

  takeEffects(): Effect[] {
    const effects = this.effects;
    this.effects = [];
    return effects;
  }

  party(code: string): PartyState | undefined {
    return this.state.parties[normaliseCode(code)];
  }

  findPartyByCode(code: string): PartyState | undefined {
    return this.state.parties[code];
  }

  conn(connId: string): ConnectionState | undefined {
    return this.state.conns[connId];
  }

  send(connId: string, frame: Frame): void {
    this.effects.push({ kind: "send", connId, frame });
  }

  close(connId: string, code: number, reason: string): void {
    this.effects.push({ kind: "close", connId, code, reason });
  }

  /** Send one frame to every socket in a party, in connection order. */
  broadcast(party: PartyState, frame: Frame): void {
    for (const [connId, conn] of Object.entries(this.state.conns)) {
      if (conn.partyCode === party.code) this.send(connId, frame);
    }
  }

  /** Broadcast to every socket in a party except those of one member. */
  broadcastExcept(party: PartyState, frame: Frame, memberId: string): void {
    for (const [connId, conn] of Object.entries(this.state.conns)) {
      if (conn.partyCode === party.code && conn.memberId !== memberId) {
        this.send(connId, frame);
      }
    }
  }

  connsOfMember(party: PartyState, memberId: string): string[] {
    return Object.entries(this.state.conns)
      .filter(([, conn]) => conn.partyCode === party.code && conn.memberId === memberId)
      .map(([connId]) => connId);
  }

  /** Remove a connection record without a close effect. */
  detach(connId: string): void {
    delete this.state.conns[connId];
  }

  /** Remove a connection and tell the platform to close it. */
  closeAndDetach(connId: string, code: number, reason: string): void {
    delete this.state.conns[connId];
    this.close(connId, code, reason);
  }

  /** The current socket of a member, if any. */
  socketOf(party: PartyState, memberId: string): string | null {
    for (const [connId, conn] of Object.entries(this.state.conns)) {
      if (conn.partyCode === party.code && conn.memberId === memberId) return connId;
    }
    return null;
  }
}
