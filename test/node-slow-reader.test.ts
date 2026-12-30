import { afterAll, beforeAll, describe, expect, test } from "vitest";
import WebSocket from "ws";

import { ConfigError } from "../src/engine/config.js";
import { readConfig } from "../src/adapters/node/config.js";
import { applyEffects } from "../src/adapters/node/effects.js";
import { startServer, type RunningServer } from "../src/adapters/node/server.js";

class FakeSocket {
  OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  closed: Array<{ code: number; reason?: string }> = [];
  terminated = false;
  failSend = false;

  send(data: string): void {
    if (this.failSend) throw new Error("send failed");
    this.sent.push(data);
  }

  close(code: number, reason?: string): void {
    this.closed.push({ code, reason });
    this.readyState = 2;
  }

  terminate(): void {
    this.terminated = true;
    this.readyState = 3;
  }
}

function asConnections(sockets: Record<string, FakeSocket>): Map<string, WebSocket> {
  return new Map(Object.entries(sockets).map(([id, socket]) => [id, socket as unknown as WebSocket]));
}

describe("node slow-reader protection", () => {
  test("WS_MAX_BUFFERED_BYTES has documented default and bounds", () => {
    expect(readConfig({}).wsMaxBufferedBytes).toBe(524288);
    expect(readConfig({ WS_MAX_BUFFERED_BYTES: "65536" }).wsMaxBufferedBytes).toBe(65536);
    expect(readConfig({ WS_MAX_BUFFERED_BYTES: "16777216" }).wsMaxBufferedBytes).toBe(16777216);
    expect(() => readConfig({ WS_MAX_BUFFERED_BYTES: "65535" })).toThrow(ConfigError);
    expect(() => readConfig({ WS_MAX_BUFFERED_BYTES: "16777217" })).toThrow(ConfigError);
    expect(() => readConfig({ WS_MAX_BUFFERED_BYTES: "many" })).toThrow(ConfigError);
  });

  test("chat frames drop above the cap and any frame closes above four times it", () => {
    const slow = new FakeSocket();
    const healthy = new FakeSocket();
    const counters = { droppedChatFrames: 0, closedSlowConnections: 0 };
    const connections = asConnections({ slow, healthy });
    const options = { maxBufferedBytes: 100, counters };

    slow.bufferedAmount = 101;
    applyEffects(
      [
        { kind: "send", connId: "slow", frame: { type: "chat", text: "dropped" } } as never,
        { kind: "send", connId: "healthy", frame: { type: "chat", text: "kept" } } as never,
      ],
      connections,
      options,
    );
    expect(counters.droppedChatFrames).toBe(1);
    expect(slow.sent).toEqual([]);
    expect(healthy.sent).toEqual([JSON.stringify({ type: "chat", text: "kept" })]);

    slow.bufferedAmount = 150;
    applyEffects(
      [{ kind: "send", connId: "slow", frame: { type: "state" } } as never],
      connections,
      options,
    );
    expect(slow.sent).toEqual([JSON.stringify({ type: "state" })]);

    slow.bufferedAmount = 401;
    applyEffects(
      [
        { kind: "send", connId: "slow", frame: { type: "state" } } as never,
        { kind: "send", connId: "healthy", frame: { type: "state" } } as never,
      ],
      connections,
      options,
    );
    expect(counters.closedSlowConnections).toBe(1);
    expect(slow.closed).toEqual([{ code: 1013, reason: "slow consumer" }]);
    expect(healthy.sent.at(-1)).toBe(JSON.stringify({ type: "state" }));
  });

  test("a failed send for one connection does not stop the others", () => {
    const broken = new FakeSocket();
    broken.failSend = true;
    const healthy = new FakeSocket();
    const counters = { droppedChatFrames: 0, closedSlowConnections: 0 };
    applyEffects(
      [
        { kind: "send", connId: "broken", frame: { type: "chat", text: "x" } } as never,
        { kind: "send", connId: "healthy", frame: { type: "chat", text: "y" } } as never,
      ],
      asConnections({ broken, healthy }),
      { maxBufferedBytes: 100, counters },
    );
    expect(broken.terminated).toBe(true);
    expect(healthy.sent).toEqual([JSON.stringify({ type: "chat", text: "y" })]);
  });
});

interface Conn {
  ws: WebSocket;
  frames: Record<string, unknown>[];
  chatCount: number;
  next(predicate: (frame: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<Record<string, unknown>>;
  closed: Promise<{ code: number; reason: string }>;
  pause(): void;
  resume(): void;
}

function connect(url: string, token: string): Promise<Conn> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, [], { headers: { Authorization: `Bearer ${token}` } });
    const frames: Record<string, unknown>[] = [];
    const waiters: Array<() => void> = [];
    const conn: Conn = {
      ws,
      frames,
      chatCount: 0,
      closed: new Promise((done) => {
        ws.on("close", (code, reason) => {
          waiters.forEach((wake) => wake());
          done({ code, reason: reason.toString() });
        });
      }),
      pause() {
        (ws as unknown as { _socket: { pause(): void } })._socket.pause();
      },
      resume() {
        (ws as unknown as { _socket: { resume(): void } })._socket.resume();
      },
      async next(predicate, timeoutMs = 5000) {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          const found = frames.find(predicate);
          if (found !== undefined) return found;
          const left = deadline - Date.now();
          if (left <= 0) throw new Error("no matching frame in time");
          await new Promise<void>((wake) => {
            waiters.push(wake);
            setTimeout(wake, left);
          });
        }
      },
    };
    ws.on("message", (data) => {
      const frame = JSON.parse(data.toString()) as Record<string, unknown>;
      if (frame.type === "chat") conn.chatCount += 1;
      frames.push(frame);
      waiters.forEach((wake) => wake());
    });
    ws.on("error", reject);
    ws.on("open", () => resolve(conn));
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check: () => boolean, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("condition not met in time");
    await sleep(10);
  }
}

function lastSummary(lines: string[]): { line: string; dropped: number; closed: number } | null {
  const line = lines.filter((entry) => entry.startsWith("request summary:")).at(-1);
  if (line === undefined) return null;
  const dropped = Number(/dropped_chat_frames=(\d+)/.exec(line)?.[1]);
  const closed = Number(/closed_slow_connections=(\d+)/.exec(line)?.[1]);
  return { line, dropped, closed };
}

describe("node adapter slow reader over real sockets", () => {
  let server: RunningServer;
  let base: string;
  let wsBase: string;
  const logs: string[] = [];

  beforeAll(async () => {
    server = await startServer({
      env: { WS_MAX_BUFFERED_BYTES: "65536" },
      port: 0,
      host: "127.0.0.1",
      log: (line) => logs.push(line),
      summaryIntervalMs: 50,
      config: {
        create_rate_per_minute: 0,
        state_heartbeat_ms: 60000,
        disconnect_grace_ms: 60000,
        chat_rate_count: 100,
        chat_rate_window_ms: 1000,
        chat_max_length: 2000,
        frame_rate_per_second: 100000,
        control_rate_per_second: 100000,
        websocket_max_bytes: 131072,
      },
    });
    base = `http://127.0.0.1:${server.port}`;
    wsBase = `ws://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    await server.close();
  });

  test("stalled reader loses chat frames and is closed while others continue", async () => {
    const create = await fetch(`${base}/api/parties`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "u_host", deviceId: "d_host", displayName: "Host" }),
    });
    expect(create.status).toBe(201);
    const party = (await create.json()) as { code: string; token: string };

    const join = async (name: string) => {
      const res = await fetch(`${base}/api/parties/${party.code}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: `u_${name}`, deviceId: `d_${name}`, displayName: name }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { token: string };
    };
    const bob = await join("Bob");
    const carol = await join("Carol");

    const host = await connect(`${wsBase}/ws/parties/${party.code}`, party.token);
    const healthy = await connect(`${wsBase}/ws/parties/${party.code}`, bob.token);
    const stalled = await connect(`${wsBase}/ws/parties/${party.code}`, carol.token);
    await host.next((frame) => frame.type === "welcome");
    await healthy.next((frame) => frame.type === "welcome");
    await stalled.next((frame) => frame.type === "welcome");
    stalled.pause();

    const message = "😀".repeat(2000);
    let sent = 0;
    let summary = lastSummary(logs);
    for (let batch = 0; batch < 20 && !(summary !== null && summary.dropped > 0); batch += 1) {
      for (let i = 0; i < 100; i += 1) {
        host.ws.send(JSON.stringify({ type: "chat", text: message }));
        sent += 1;
      }
      await waitFor(() => healthy.chatCount >= sent, 8000);
      // Let the 1000 ms chat window clear before the next batch.
      await sleep(1100);
      summary = lastSummary(logs);
    }

    expect(summary).not.toBeNull();
    expect(summary!.dropped).toBeGreaterThan(0);
    expect(healthy.chatCount).toBe(sent);

    // State frames still reach healthy clients while the stalled one is paused.
    host.ws.send(JSON.stringify({ type: "control", action: "play" }));
    const state = await healthy.next(
      (frame) => frame.type === "state" && (frame.playback as { isPlaying?: boolean }).isPlaying === true,
      2000,
    );
    expect((state.playback as { isPlaying: boolean }).isPlaying).toBe(true);

    // Non-chat frames push the stalled socket over four times the cap.
    const tracks = Array.from({ length: 25 }, (_, index) => ({
      videoId: `v${index}`.padEnd(128, "x"),
      title: "t".repeat(300),
      artist: "a".repeat(300),
      thumbnailUrl: `https://${"u".repeat(990)}/${index}`,
    }));
    for (let batch = 0; batch < 20; batch += 1) {
      for (let i = 0; i < 5; i += 1) {
        host.ws.send(JSON.stringify({ type: "control", action: "setQueue", queue: tracks, queueIndex: 0 }));
      }
      await sleep(100);
      summary = lastSummary(logs);
      if (summary !== null && summary.closed > 0) break;
    }
    expect(summary!.closed).toBeGreaterThan(0);
    expect(summary!.line).toContain("request summary:");
    expect(summary!.line).not.toContain(party.code);
    expect(summary!.line).not.toContain("😀");

    // Healthy clients still get new chat after the slow one is closed.
    host.ws.send(JSON.stringify({ type: "chat", text: "still fine" }));
    await healthy.next((frame) => frame.type === "chat" && frame.text === "still fine", 2000);

    // The stalled client sees fewer chat frames than were sent, then close 1013.
    stalled.resume();
    const closed = await Promise.race([
      stalled.closed,
      sleep(10000).then(() => ({ code: 0, reason: "timeout" })),
    ]);
    expect(closed).toEqual({ code: 1013, reason: "slow consumer" });
    expect(stalled.chatCount).toBeLessThan(sent);

    host.ws.close();
    healthy.ws.close();
  }, 60000);
});
