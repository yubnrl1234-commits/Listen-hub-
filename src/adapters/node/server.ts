// Start the hub: build the config, create the engine, wire HTTP and WebSocket
// to it, and keep the heartbeat running. All room logic stays in the engine.

import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { pathToFileURL } from "node:url";

import { ConfigError, createEngine, type Effect, type Engine, type EngineConfig } from "../../engine/index.js";
import { applyEffects, type SlowConsumerCounters } from "./effects.js";
import { handleHttpRequest } from "./http.js";
import { createScheduler } from "./scheduler.js";
import { readConfig } from "./config.js";
import { attachWebSocket } from "./ws.js";

/** Uniform in [0, 1) from the system CSPRNG, for codes, tokens and ids. */
function cryptoRandom(): number {
  return randomBytes(6).readUIntBE(0, 6) / 0x1000000000000;
}

/** Milliseconds since process start, monotonic and whole, as the spec wants. */
const clock = (): number => Math.floor(performance.now());

export interface StartServerOptions {
  /** Environment to read settings from. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Settings that override the environment, for tests. */
  config?: Partial<EngineConfig>;
  /** Overrides PORT. Use 0 to listen on a free port. */
  port?: number;
  /** Overrides HOST. */
  host?: string;
  /** Receives one line per request and per connect or disconnect. */
  log?: (line: string) => void;
  /** Overrides the 60 s summary interval, for tests. */
  summaryIntervalMs?: number;
}

export interface RunningServer {
  port: number;
  host: string;
  /** Stop accepting, close every socket with 1001, and resolve. */
  close(): Promise<void>;
}

export async function startServer(options: StartServerOptions = {}): Promise<RunningServer> {
  const settings = readConfig(options.env ?? process.env);
  const engine: Engine = createEngine({
    config: { ...settings.engine, ...(options.config ?? {}) },
    now: clock,
    random: cryptoRandom,
  });

  const log = options.log ?? ((line: string) => console.log(line));
  const sockets = new Set<Socket>();
  const connections = new Map<string, import("ws").WebSocket>();
  const counters: SlowConsumerCounters = { droppedChatFrames: 0, closedSlowConnections: 0 };
  let requestCount = 0;
  const perform = (effects: Effect[]): void =>
    applyEffects(effects, connections, { maxBufferedBytes: settings.wsMaxBufferedBytes, counters });
  const scheduler = createScheduler(engine, perform, clock);
  const context = {
    engine,
    connections,
    schedule: (): void => scheduler.kick(),
    log,
    applyEffects: perform,
  };

  const server: Server = createServer((req, res) => {
    requestCount += 1;
    handleHttpRequest(context, req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("server_error\n");
    });
  });
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  const stopWebSocket = attachWebSocket(context, server);

  const summaryTimer = setInterval(() => {
    log(
      `request summary: requests=${requestCount} dropped_chat_frames=${counters.droppedChatFrames} ` +
        `closed_slow_connections=${counters.closedSlowConnections}`,
    );
  }, options.summaryIntervalMs ?? 60_000);
  summaryTimer.unref();

  const host = options.host ?? settings.host;
  const port = options.port ?? settings.port;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : port;

  let closed = false;
  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    clearInterval(summaryTimer);
    scheduler.stop();
    stopWebSocket();
    const done = new Promise<void>((resolve) => server.close(() => resolve()));
    for (const socket of sockets) socket.destroy();
    await done;
    // Give the close frames a moment to leave before the process may exit.
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  return { port: boundPort, host, close };
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  let running: RunningServer;
  try {
    running = await startServer();
  } catch (error) {
    const message = error instanceof ConfigError ? error.message : String(error);
    console.error(`listen-hub: invalid configuration: ${message}`);
    process.exit(1);
  }
  console.log(`listen-hub listening on http://${running.host}:${running.port}`);

  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    console.log("listen-hub shutting down");
    running.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (isDirectRun()) {
  void main();
}
