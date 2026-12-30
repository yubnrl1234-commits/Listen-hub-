// Apply engine effects to WebSocket-like sockets. Every per-connection send
// and close is wrapped in try and catch, so one failing socket never prevents
// the effects for the other connections.

import type { Effect } from "../../engine/index.js";

export interface EffectSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/** A close reason may carry at most 123 bytes on the wire. */
export function wireReason(reason: string): string {
  return new TextDecoder().decode(new TextEncoder().encode(reason).slice(0, 123));
}

/** Close one socket and ignore any failure from that socket. */
export function safeClose(socket: EffectSocket, code: number, reason: string): void {
  try {
    socket.close(code, wireReason(reason));
  } catch {
    // A failed close is ignored; the other sockets must still get their effects.
  }
}

/** Run each effect for its own socket, with a try and catch per socket. */
export function applyEffectsToSockets(
  effects: Effect[],
  socketFor: (connId: string) => EffectSocket | null,
): void {
  for (const effect of effects) {
    const socket = socketFor(effect.connId);
    if (socket === null) continue;
    try {
      if (effect.kind === "send") {
        socket.send(JSON.stringify(effect.frame));
      } else {
        socket.close(effect.code, wireReason(effect.reason));
      }
    } catch {
      // A failed write or close is ignored, as in the reference server.
    }
  }
}
