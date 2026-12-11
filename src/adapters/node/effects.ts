// Perform the engine's send and close effects. Effects for a connection that
// has already gone are ignored, so a late tick cannot throw.

import type { WebSocket } from "ws";

import type { Effect } from "../../engine/index.js";

/** A close reason may carry at most 123 bytes on the wire. */
function wireReason(reason: string): string {
  const bytes = Buffer.from(reason, "utf8").subarray(0, 123);
  return bytes.toString("utf8");
}

export function applyEffects(effects: Effect[], connections: Map<string, WebSocket>): void {
  for (const effect of effects) {
    const socket = connections.get(effect.connId);
    if (socket === undefined) continue;
    if (effect.kind === "send") {
      if (socket.readyState === socket.OPEN) {
        try {
          socket.send(JSON.stringify(effect.frame));
        } catch {
          // A failed write is ignored, as in the reference server.
        }
      }
      continue;
    }
    if (effect.kind === "close" && socket.readyState === socket.OPEN) {
      try {
        socket.close(effect.code, wireReason(effect.reason));
      } catch {
        socket.terminate();
      }
    }
  }
}
