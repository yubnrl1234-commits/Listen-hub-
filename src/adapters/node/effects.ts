// Perform the engine's send and close effects. Effects for a connection that
// has already gone are ignored, so a late tick cannot throw.
//
// A connection that does not read makes ws.bufferedAmount grow. Chat frames are
// dropped for that connection once it exceeds the cap, and any frame that finds
// it above four times the cap closes the connection as a slow consumer. Every
// effect runs in its own try, so one bad socket never stops the others.

import type { WebSocket } from "ws";

import type { Effect } from "../../engine/index.js";

/** Counters for the periodic one-line summary. Counts only, never content. */
export interface SlowConsumerCounters {
  droppedChatFrames: number;
  closedSlowConnections: number;
}

export interface EffectsOptions {
  /** WS_MAX_BUFFERED_BYTES. */
  maxBufferedBytes: number;
  counters: SlowConsumerCounters;
}

export const SLOW_CONSUMER_CLOSE_CODE = 1013;
export const SLOW_CONSUMER_CLOSE_REASON = "slow consumer";

/** A close reason may carry at most 123 bytes on the wire. */
function wireReason(reason: string): string {
  const bytes = Buffer.from(reason, "utf8").subarray(0, 123);
  return bytes.toString("utf8");
}

function isChatFrame(frame: unknown): boolean {
  return (
    frame !== null &&
    typeof frame === "object" &&
    (frame as { type?: unknown }).type === "chat"
  );
}

function closeSlow(socket: WebSocket): void {
  try {
    socket.close(SLOW_CONSUMER_CLOSE_CODE, SLOW_CONSUMER_CLOSE_REASON);
  } catch {
    try {
      socket.terminate();
    } catch {
      // Nothing more can be done for this socket.
    }
  }
}

export function applyEffects(
  effects: Effect[],
  connections: Map<string, WebSocket>,
  options: EffectsOptions,
): void {
  const cap = options.maxBufferedBytes;
  const hardCap = cap * 4;
  for (const effect of effects) {
    const socket = connections.get(effect.connId);
    if (socket === undefined) continue;
    try {
      if (effect.kind === "send") {
        if (socket.readyState !== socket.OPEN) continue;
        const buffered = socket.bufferedAmount;
        if (buffered > hardCap) {
          options.counters.closedSlowConnections += 1;
          closeSlow(socket);
          continue;
        }
        if (isChatFrame(effect.frame) && buffered > cap) {
          options.counters.droppedChatFrames += 1;
          continue;
        }
        socket.send(JSON.stringify(effect.frame));
        continue;
      }
      if (effect.kind === "close" && socket.readyState === socket.OPEN) {
        socket.close(effect.code, wireReason(effect.reason));
      }
    } catch {
      try {
        socket.terminate();
      } catch {
        // A failed write or close is ignored, as in the reference server.
      }
    }
  }
}
