import { afterAll, beforeAll, describe, expect, test } from "vitest";
import WebSocket from "ws";

import { startServer, type RunningServer } from "../src/adapters/node/server.js";
import { parseEnvConfig } from "../src/adapters/shared/config.js";

interface Conn {
  ws: WebSocket;
  frames: Record<string, unknown>[];
  next(predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>;
  closed: Promise<number>;
  close(): void;
}

function connect(
  url: string,
  options: { protocols?: string[]; token?: string } = {},
): Promise<Conn> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.token !== undefined) headers.Authorization = `Bearer ${options.token}`;
    const ws = new WebSocket(url, options.protocols ?? [], { headers });
    const frames: Record<string, unknown>[] = [];
    const waiters: Array<() => void> = [];
    const closed = new Promise<number>((done) => {
      ws.on("close", (code) => {
        waiters.forEach((wake) => wake());
        done(code);
      });
    });
    ws.on("message", (data) => {
      frames.push(JSON.parse(data.toString()) as Record<string, unknown>);
      waiters.forEach((wake) => wake());
    });
    ws.on("error", reject);
    ws.on("open", () => {
      resolve({
        ws,
        frames,
        closed,
        close: () => ws.close(),
        async next(predicate) {
          const deadline = Date.now() + 3000;
          for (;;) {
            const found = frames.find(predicate);
            if (found !== undefined) return found;
            const left = deadline - Date.now();
            if (left <= 0) throw new Error(`no matching frame, got ${JSON.stringify(frames)}`);
            await new Promise<void>((wake) => {
              waiters.push(wake);
              setTimeout(wake, left);
            });
          }
        },
      });
    });
  });
}

describe("node adapter", () => {
  let server: RunningServer;
  let base: string;
  let wsBase: string;

  beforeAll(async () => {
    server = await startServer({
      env: {},
      port: 0,
      host: "127.0.0.1",
      log: () => {},
      config: {
        create_rate_per_minute: 0,
        state_heartbeat_ms: 60000,
        chat_rate_count: 100,
        disconnect_grace_ms: 60000,
      },
    });
    base = `http://127.0.0.1:${server.port}`;
    wsBase = `ws://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    await server.close();
  });

  test("encrypted chat settings come from the environment", () => {
    const parsed = parseEnvConfig({
      JAM_CHAT_E2EE_ENABLED: "false",
      JAM_CHAT_PLAINTEXT_ALLOWED: "off",
      JAM_CHAT_E2EE_MAX_BYTES: "64",
    });
    expect(parsed.issues).toEqual([]);
    expect(parsed.settings).toMatchObject({
      chat_e2ee_enabled: false,
      chat_plaintext_allowed: false,
      chat_e2ee_max_bytes: 64,
    });

    const bad = parseEnvConfig({
      JAM_CHAT_E2EE_ENABLED: "maybe",
      JAM_CHAT_E2EE_MAX_BYTES: "63",
    });
    expect(bad.settings.chat_e2ee_enabled).toBeUndefined();
    expect(bad.settings.chat_e2ee_max_bytes).toBeUndefined();
    expect(bad.issues.map((issue) => issue.name)).toEqual([
      "JAM_CHAT_E2EE_ENABLED",
      "chat_e2ee_max_bytes",
    ]);
  });

  test("serves /healthz", async () => {
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; serverMs: number };
    expect(body.ok).toBe(true);
    expect(typeof body.serverMs).toBe("number");
  });

  test("healthz keeps its old body when no capacity limit is set", async () => {
    const unlimited = await startServer({
      env: {},
      port: 0,
      host: "127.0.0.1",
      log: () => {},
      config: { max_parties: 0, max_connections: 0 },
    });
    try {
      const text = await (
        await fetch(`http://127.0.0.1:${unlimited.port}/healthz`)
      ).text();
      expect(Object.keys(JSON.parse(text) as Record<string, unknown>).sort()).toEqual([
        "ok",
        "serverMs",
      ]);
    } finally {
      await unlimited.close();
    }
  });

  test("healthz reports load when a limit is set", async () => {
    const limited = await startServer({
      env: {},
      port: 0,
      host: "127.0.0.1",
      log: () => {},
      config: {
        max_parties: 5,
        max_connections: 100,
        soft_ratio: 0.5,
        create_rate_per_minute: 0,
      },
    });
    const limitedBase = `http://127.0.0.1:${limited.port}`;
    try {
      const empty = (await (await fetch(`${limitedBase}/healthz`)).json()) as {
        load: Record<string, unknown>;
      };
      expect(empty.load).toEqual({
        rooms: 0,
        connections: 0,
        maxRooms: 5,
        maxConnections: 100,
        ratio: 0,
      });

      const created = await fetch(`${limitedBase}/api/parties`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: "u_load", deviceId: "d_load", displayName: "Load" }),
      });
      expect(created.status).toBe(201);
      const body = (await (await fetch(`${limitedBase}/healthz`)).json()) as {
        load: { rooms: number; connections: number; ratio: number };
      };
      expect(body.load.rooms).toBe(1);
      expect(body.load.connections).toBe(1);
      expect(body.load.ratio).toBeCloseTo(0.2);
    } finally {
      await limited.close();
    }
  });

  async function createParty(name: string) {
    const res = await fetch(`${base}/api/parties`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: `u_${name}`, deviceId: `d_${name}`, displayName: name }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { code: string; token: string };
  }

  test("chat, control and shutdown over real sockets", async () => {
    const host = await createParty("Host");
    const first = await connect(`${wsBase}/ws/parties/${host.code}`, {
      protocols: ["bitchord.v1", `bitchord.token.${host.token}`],
    });
    expect(first.ws.protocol).toBe("bitchord.v1");
    const welcome = await first.next((frame) => frame.type === "welcome");
    expect(welcome.features).toEqual(["chat", "chat-e2ee"]);

    const join = await fetch(`${base}/api/parties/${host.code}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "u_guest", deviceId: "d_guest", displayName: "Guest" }),
    });
    expect(join.status).toBe(200);
    const guest = (await join.json()) as { token: string };
    const second = await connect(`${wsBase}/ws/parties/${host.code}`, { token: guest.token });
    expect(second.ws.protocol).toBe("");
    await second.next((frame) => frame.type === "welcome");
    await first.next((frame) => frame.type === "members");

    first.ws.send(JSON.stringify({ type: "chat", text: "hello room" }));
    for (const conn of [first, second]) {
      const chat = await conn.next((frame) => frame.type === "chat");
      expect(chat.text).toBe("hello room");
    }

    first.ws.send(JSON.stringify({ type: "control", action: "play" }));
    const state = await first.next(
      (frame) => frame.type === "state" && (frame.playback as { isPlaying: boolean }).isPlaying,
    );
    expect((state.playback as { isPlaying: boolean }).isPlaying).toBe(true);

    expect(first.frames.some((frame) => frame.type === "error")).toBe(false);

    first.close();
    second.close();
    await Promise.all([first.closed, second.closed]);
  });

  test("rejects a bad token before the upgrade", async () => {
    const party = await createParty("Reject");
    const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const ws = new WebSocket(`${wsBase}/ws/parties/${party.code}`, ["bitchord.v1"], {
        headers: { Authorization: "Bearer not-a-real-token" },
      });
      ws.on("unexpected-response", (_request, res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      ws.on("open", () => reject(new Error("socket should not open")));
      ws.on("error", () => {});
    });
    expect(response.status).toBe(401);
    expect(response.body.trim()).toBe("bad token");
  });

  test("closing the server closes open sockets", async () => {
    const party = await createParty("Close");
    const conn = await connect(`${wsBase}/ws/parties/${party.code}`, { token: party.token });
    await conn.next((frame) => frame.type === "welcome");
    await server.close();
    const code = await conn.closed;
    expect(code).toBe(1001);
    server = await startServer({ env: {}, port: 0, host: "127.0.0.1", log: () => {} });
    base = `http://127.0.0.1:${server.port}`;
    wsBase = `ws://127.0.0.1:${server.port}`;
  });
});
