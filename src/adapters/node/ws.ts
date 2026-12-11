// Handle the HTTP upgrade by hand, with ws in noServer mode, so a rejection
// can still be a plain-text HTTP response before any socket is upgraded.

import type { IncomingMessage, Server } from "node:http";
import { STATUS_CODES } from "node:http";
import type { Duplex } from "node:stream";
import { randomUUID } from "node:crypto";

import { WebSocketServer, type WebSocket } from "ws";

import type { Effect, Engine } from "../../engine/index.js";

const SUBPROTOCOL = "bitchord.v1";
const TOKEN_PREFIX = "bitchord.token.";
const PARTY_PATH = /^\/ws\/parties\/([^/]+)$/;
const TEXT_TYPE = "text/plain; charset=utf-8";

export interface WsContext {
  engine: Engine;
  /** Every live socket, keyed by connId. Shared with the effect executor. */
  connections: Map<string, WebSocket>;
  schedule(): void;
  log(line: string): void;
  applyEffects(effects: Effect[]): void;
}

interface ConnInfo {
  partyCode: string;
  memberId: string;
}

function headerText(req: IncomingMessage, name: string): string {
  const value = req.headers[name];
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.join(", ");
  return "";
}

function offeredProtocols(req: IncomingMessage): string[] {
  return headerText(req, "sec-websocket-protocol")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value !== "");
}

function tokenOf(req: IncomingMessage, protocols: string[]): string {
  const auth = headerText(req, "authorization");
  const space = auth.indexOf(" ");
  if (space !== -1 && auth.slice(0, space).toLowerCase() === "bearer") {
    const token = auth.slice(space + 1).trim();
    if (token !== "") return token;
  }
  for (const protocol of protocols) {
    if (protocol.startsWith(TOKEN_PREFIX)) return protocol.slice(TOKEN_PREFIX.length);
  }
  return "";
}

/** A rejection before the upgrade: plain text, no JSON, no close frame. */
function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  const reason = STATUS_CODES[status] ?? "Error";
  const body = Buffer.from(`${text}\n`, "utf8");
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\n` +
      `Content-Type: ${TEXT_TYPE}\r\n` +
      `Content-Length: ${body.length}\r\n` +
      "Connection: close\r\n\r\n" +
      body.toString("utf8"),
  );
  socket.end();
}

/** The member id of the socket comes from the welcome frame the engine sent. */
function memberOf(effects: Effect[]): string {
  for (const effect of effects) {
    if (effect.kind !== "send") continue;
    if (effect.frame.type !== "welcome") continue;
    const you = effect.frame.you;
    if (you !== null && typeof you === "object" && "memberId" in you) {
      const memberId = (you as { memberId: unknown }).memberId;
      if (typeof memberId === "string") return memberId;
    }
  }
  return "";
}

/**
 * Wire the upgrade handler and return a shutdown function that closes every
 * socket with 1001 and stops accepting new upgrades.
 */
export function attachWebSocket(ctx: WsContext, server: Server): () => void {
  const { connections } = ctx;
  const info = new Map<string, ConnInfo>();
  const wanted = new Map<IncomingMessage, string | null>();

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: ctx.engine.config.websocket_max_bytes,
    handleProtocols: (protocols: Set<string>, request: IncomingMessage) => {
      const selected = wanted.get(request);
      if (selected === undefined || selected === null) return false;
      return protocols.has(selected) ? selected : false;
    },
  });

  function accept(connId: string, ws: WebSocket): void {
    connections.set(connId, ws);
    const idleMs = ctx.engine.config.connection_idle_ms;
    let timer: NodeJS.Timeout | null = null;
    let lastMs = performance.now();

    function arm(): void {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (idleMs <= 0) return;
      const left = idleMs - (performance.now() - lastMs);
      if (left <= 0) {
        ws.terminate();
        return;
      }
      const wait = Math.min(left, Math.max(1, Math.floor(idleMs / 2)));
      timer = setTimeout(() => {
        timer = null;
        if (performance.now() - lastMs >= idleMs) {
          ws.terminate();
          return;
        }
        if (ws.readyState === ws.OPEN) ws.ping();
        arm();
      }, wait);
      timer.unref();
    }

    function touch(): void {
      lastMs = performance.now();
      arm();
    }

    ws.on("message", (data: Buffer, isBinary: boolean) => {
      touch();
      if (isBinary) return; // binary frames are ignored, as the spec says
      let frame: unknown;
      try {
        frame = JSON.parse(data.toString("utf8"));
      } catch {
        return; // the engine ignores frames that are not JSON objects
      }
      ctx.applyEffects(ctx.engine.wsMessage(connId, frame));
      ctx.schedule();
    });
    ws.on("pong", touch);
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      connections.delete(connId);
      const known = info.get(connId);
      info.delete(connId);
      ctx.applyEffects(ctx.engine.wsClose(connId));
      ctx.schedule();
      if (known !== undefined) {
        ctx.log(`disconnect ${known.partyCode} ${known.memberId || "-"}`);
      }
    });
    arm();
  }

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const match = PARTY_PATH.exec(url.pathname);
    if (match === null) {
      rejectUpgrade(socket, 404, "404 page not found");
      return;
    }
    const partyCode = decodeURIComponent(match[1]);
    const protocols = offeredProtocols(req);
    const connId = randomUUID();
    const result = ctx.engine.wsConnect(connId, partyCode, {
      token: tokenOf(req, protocols),
      protocols,
      origin: headerText(req, "origin"),
    });
    ctx.schedule();
    if (!result.ok) {
      rejectUpgrade(socket, result.status, result.text);
      return;
    }
    wanted.set(req, result.subprotocol);
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      wanted.delete(req);
      const memberId = memberOf(result.effects);
      info.set(connId, { partyCode, memberId });
      accept(connId, ws);
      ctx.applyEffects(result.effects);
      ctx.log(`connect ${partyCode} ${memberId || "-"}`);
    });
  });

  return function shutdown(): void {
    server.removeAllListeners("upgrade");
    for (const [connId, ws] of [...connections]) {
      connections.delete(connId);
      try {
        ws.close(1001, "server shutting down");
      } catch {
        ws.terminate();
      }
    }
    wss.close();
  };
}
