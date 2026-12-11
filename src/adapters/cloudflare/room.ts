// One party per object. The engine inside holds exactly one party; this class
// only moves bytes, keeps the clock, saves the snapshot and runs the alarm.

import { createEngine, type Effect, type Engine, type EngineSnapshot } from "../../engine/index.js";
import { newCode, normaliseCode } from "../../engine/util.js";
import { workerConfig } from "./config.js";
import { plainResponse, toEngineRequest, toResponse } from "./http.js";
import { offeredProtocols, tokenOf } from "./ws.js";

/** Internal header: the code the Worker picked for this create. */
export const CODE_HEADER = "x-internal-party-code";
/** Internal header: the room already holds a party under that code. */
export const TAKEN_HEADER = "x-room-code-taken";

const SNAPSHOT_KEY = "snapshot";
const CLOCK_KEY = "clockOrigin";

interface Attachment {
  connId: string;
}

/** Uniform in [0, 1) from the system CSPRNG. */
function cryptoRandom(): number {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return buffer[0] / 4294967296;
}

function randomCode(): string {
  return newCode(cryptoRandom);
}

/** A close reason may carry at most 123 bytes on the wire. */
function wireReason(reason: string): string {
  return new TextDecoder().decode(new TextEncoder().encode(reason).slice(0, 123));
}

/** Snapshot text without chat send times, so chat alone never causes a write. */
function digestOf(snapshot: EngineSnapshot): string {
  const copy = JSON.parse(JSON.stringify(snapshot)) as EngineSnapshot;
  for (const party of Object.values(copy.state.parties)) {
    for (const member of party.members) member.chatSends = [];
  }
  return JSON.stringify(copy);
}

export class PartyRoom {
  private readonly state: DurableObjectState;
  private readonly engine: Engine;
  private clockOrigin = Date.now();
  private clockStored = false;
  private hasParty = false;
  private lastDigest = "";
  private forcedCode: string | null = null;

  constructor(state: DurableObjectState, env: Record<string, unknown>) {
    this.state = state;
    this.engine = createEngine({
      config: workerConfig(env),
      now: () => Date.now() - this.clockOrigin,
      random: cryptoRandom,
      generateCode: () => this.forcedCode ?? randomCode(),
      // The Worker owns the per-IP limit; a Durable Object call is async.
      ipLimiter: { allow: () => true },
    });
    void state.blockConcurrencyWhile(async () => {
      const origin = await state.storage.get<number>(CLOCK_KEY);
      if (typeof origin === "number") {
        this.clockOrigin = origin;
        this.clockStored = true;
      }
      const snapshot = await state.storage.get<EngineSnapshot>(SNAPSHOT_KEY);
      if (snapshot !== undefined) {
        this.engine.restore(snapshot);
        this.hasParty = Object.keys(snapshot.state.parties).length > 0;
        this.lastDigest = digestOf(snapshot);
        // The socket list lives outside the snapshot; reconcile it now.
        await this.after(await this.reconcile(), true);
        return;
      }
      await this.armAlarm();
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const internalCode = request.headers.get(CODE_HEADER);
    if (internalCode !== null) return this.handleCreate(request, internalCode);

    const wsCode = /^\/ws\/parties\/([^/]+)$/.exec(url.pathname);
    if (wsCode !== null) return this.handleUpgrade(request, decodeURIComponent(wsCode[1]));

    const remote = request.headers.get("cf-connecting-ip") ?? "";
    const result = this.engine.httpRequest(await toEngineRequest(request, remote));
    await this.after(result.effects, true);
    return toResponse(result.response);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = this.attachmentOf(ws);
    if (attachment === null) return;
    if (typeof message !== "string") return; // binary frames are ignored
    let frame: unknown;
    try {
      frame = JSON.parse(message);
    } catch {
      return;
    }
    await this.after(this.engine.wsMessage(attachment.connId, frame), true);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const attachment = this.attachmentOf(ws);
    if (attachment === null) return;
    await this.after(this.engine.wsClose(attachment.connId), true);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  async alarm(): Promise<void> {
    await this.after(this.engine.tick(), true);
  }

  private async handleCreate(request: Request, rawCode: string): Promise<Response> {
    if (this.hasParty || Object.keys(this.engine.snapshot().state.parties).length > 0) {
      return new Response("code taken\n", {
        status: 409,
        headers: { [TAKEN_HEADER]: "1", "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    if (!this.clockStored) {
      this.clockOrigin = Date.now();
      await this.state.storage.put(CLOCK_KEY, this.clockOrigin);
      this.clockStored = true;
    }
    const code = normaliseCode(rawCode);
    this.forcedCode = code === "" ? null : code;
    const remote = request.headers.get("cf-connecting-ip") ?? "";
    const result = this.engine.httpRequest({
      method: "POST",
      path: "/api/parties",
      headers: headerObject(request),
      rawBody: await request.text(),
      remoteAddress: remote,
    });
    this.forcedCode = null;
    if (result.response.status === 201) this.hasParty = true;
    await this.after(result.effects, true);
    return toResponse(result.response);
  }

  private handleUpgrade(request: Request, partyCode: string): Response {
    const protocols = offeredProtocols(request.headers);
    const connId = crypto.randomUUID();
    const result = this.engine.wsConnect(connId, partyCode, {
      token: tokenOf(request.headers, protocols),
      protocols,
      origin: request.headers.get("origin") ?? "",
    });
    if (!result.ok) {
      void this.after([], false);
      return plainResponse(result.status, result.text);
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    this.state.acceptWebSocket(server, [connId]);
    server.serializeAttachment({ connId } satisfies Attachment);

    const headers = new Headers();
    if (result.subprotocol !== null) headers.set("Sec-WebSocket-Protocol", result.subprotocol);
    this.execute(result.effects);
    void this.persistAndArm();
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  /** Close engine connections with no socket, and sockets the engine lost. */
  private async reconcile(): Promise<Effect[]> {
    const live = new Map<string, WebSocket>();
    for (const socket of this.state.getWebSockets()) {
      const attachment = this.attachmentOf(socket);
      if (attachment !== null) live.set(attachment.connId, socket);
    }
    const effects: Effect[] = [];
    const known = Object.keys(this.engine.snapshot().state.conns);
    for (const connId of known) {
      if (!live.has(connId)) effects.push(...this.engine.wsClose(connId));
    }
    for (const [connId, socket] of live) {
      if (!known.includes(connId)) {
        try {
          socket.close(1000, "stale");
        } catch {
          socket.close(1011);
        }
      }
    }
    return effects;
  }

  private attachmentOf(ws: WebSocket): Attachment | null {
    const raw = ws.deserializeAttachment() as Attachment | null;
    if (raw === null || typeof raw !== "object") return null;
    return typeof raw.connId === "string" ? raw : null;
  }

  private socketFor(connId: string): WebSocket | null {
    const sockets = this.state.getWebSockets(connId);
    return sockets.length > 0 ? sockets[0] : null;
  }

  private execute(effects: Effect[]): void {
    for (const effect of effects) {
      const socket = this.socketFor(effect.connId);
      if (socket === null) continue;
      try {
        if (effect.kind === "send") socket.send(JSON.stringify(effect.frame));
        else socket.close(effect.code, wireReason(effect.reason));
      } catch {
        // A failed write is ignored, as in the reference server.
      }
    }
  }

  private async persistAndArm(): Promise<void> {
    const snapshot = this.engine.snapshot();
    const digest = digestOf(snapshot);
    if (digest !== this.lastDigest) {
      this.lastDigest = digest;
      await this.state.storage.put(SNAPSHOT_KEY, snapshot);
    }
    await this.armAlarm();
  }

  /** Run effects, save when the party changed, and arm the alarm. */
  private async after(effects: Effect[], save: boolean): Promise<void> {
    this.execute(effects);
    if (save) await this.persistAndArm();
    else await this.armAlarm();
    await this.maybeCleanup();
  }

  private async armAlarm(): Promise<void> {
    const deadline = this.engine.nextDeadline();
    if (deadline === null) {
      await this.state.storage.deleteAlarm();
      return;
    }
    await this.state.storage.setAlarm(this.clockOrigin + deadline);
  }

  /** A party that expired or emptied frees its storage and its sockets. */
  private async maybeCleanup(): Promise<void> {
    if (!this.hasParty) return;
    if (Object.keys(this.engine.snapshot().state.parties).length > 0) return;
    for (const socket of this.state.getWebSockets()) {
      try {
        socket.close(1000, "party ended");
      } catch {
        socket.close(1011);
      }
    }
    await this.state.storage.deleteAll();
    await this.state.storage.deleteAlarm();
    this.hasParty = false;
    this.clockStored = false;
    this.lastDigest = "";
    this.clockOrigin = Date.now();
  }
}

function headerObject(request: Request): Record<string, string> {
  const out: Record<string, string> = {};
  request.headers.forEach((value, name) => {
    out[name.toLowerCase()] = value;
  });
  return out;
}
