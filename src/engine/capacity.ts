// Extension: soft and hard capacity limits.
//
// A limit is active only when it is set: max_parties > 0 or max_connections > 0.
// With no limit the engine behaves exactly as before.
//
// - A create is refused with `server_full` once the party count or the
//   connection count reaches `soft_ratio` of its limit.
// - A join, including a rejoin with a token, is refused with `server_full` only
//   once the connection count reaches `hard_ratio` of max_connections.
// A connection is one member record, connected or inside its grace period.

import type { EngineConfig, EngineState } from "./types.js";

/** The service-wide load that `/healthz` reports when a limit is set. */
export interface LoadReport {
  rooms: number;
  connections: number;
  maxRooms: number;
  maxConnections: number;
  ratio: number;
}

/** True when at least one capacity limit is set. */
export function hasCapacityLimits(config: EngineConfig): boolean {
  return config.max_parties > 0 || config.max_connections > 0;
}

/** Party count. */
export function roomCount(state: EngineState): number {
  return Object.keys(state.parties).length;
}

/** One connection per member record, whether or not its socket is open. */
export function connectionCount(state: EngineState): number {
  let total = 0;
  for (const party of Object.values(state.parties)) total += party.members.length;
  return total;
}

/** True when a new party must be refused at the soft limit. */
export function createRefused(state: EngineState, config: EngineConfig): boolean {
  if (config.max_parties > 0 && roomCount(state) >= config.max_parties * config.soft_ratio) {
    return true;
  }
  return (
    config.max_connections > 0 &&
    connectionCount(state) >= config.max_connections * config.soft_ratio
  );
}

/** True when a join or a rejoin must be refused at the hard limit. */
export function joinRefused(state: EngineState, config: EngineConfig): boolean {
  return (
    config.max_connections > 0 &&
    connectionCount(state) >= config.max_connections * config.hard_ratio
  );
}

/** The load body of `/healthz`, or null when no limit is set. */
export function loadReport(state: EngineState, config: EngineConfig): LoadReport | null {
  if (!hasCapacityLimits(config)) return null;
  const rooms = roomCount(state);
  const connections = connectionCount(state);
  const ratios: number[] = [];
  if (config.max_parties > 0) ratios.push(rooms / config.max_parties);
  if (config.max_connections > 0) ratios.push(connections / config.max_connections);
  return {
    rooms,
    connections,
    maxRooms: config.max_parties,
    maxConnections: config.max_connections,
    ratio: Math.max(...ratios),
  };
}
