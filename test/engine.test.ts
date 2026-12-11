import { describe, expect, test } from "vitest";

import { ConfigError, createEngine, resolveConfig } from "../src/engine/index.js";

const createBody = {
  userId: "u_a",
  deviceId: "d_a",
  displayName: "Alice",
};

function clockFrom(start = 0) {
  let value = start;
  return { now: () => value, set: (next: number) => (value = next) };
}

describe("config", () => {
  test("rejects a non-integer setting", () => {
    expect(() => resolveConfig({ play_lead_ms: 1.5 })).toThrow(ConfigError);
    expect(() => resolveConfig({ max_upcoming: "2" as never })).toThrow(ConfigError);
  });

  test("raises a short heartbeat to 1000 ms", () => {
    expect(resolveConfig({ state_heartbeat_ms: 10 }).state_heartbeat_ms).toBe(1000);
  });

  test("max_queue_length follows max_upcoming by default", () => {
    expect(resolveConfig({ max_upcoming: 4 }).max_queue_length).toBe(5);
    expect(resolveConfig({ max_upcoming: 4, max_queue_length: 40 }).max_queue_length).toBe(40);
  });

  test("createEngine needs a clock", () => {
    expect(() => createEngine({} as never)).toThrow();
  });
});

describe("engine lifecycle", () => {
  test("max_parties 0 means unlimited", () => {
    const clock = clockFrom();
    const engine = createEngine({ config: { max_parties: 0, create_rate_per_minute: 0 }, now: clock.now });
    for (let i = 0; i < 3; i += 1) {
      const result = engine.httpRequest({ method: "POST", path: "/api/parties", body: createBody });
      expect(result.response.status).toBe(201);
    }
  });

  test("snapshot and restore keep parties and sockets", () => {
    const clock = clockFrom(500);
    const engine = createEngine({ config: { create_rate_per_minute: 0 }, now: clock.now, random: seeded() });
    const create = engine.httpRequest({ method: "POST", path: "/api/parties", body: createBody });
    const body = create.response.body as { code: string; token: string };
    const accepted = engine.wsConnect("c1", body.code, { token: body.token });
    expect(accepted.ok).toBe(true);

    const snapshot = engine.snapshot();
    const restored = createEngine({ config: { create_rate_per_minute: 0 }, now: clock.now, random: seeded() });
    restored.restore(snapshot);

    const got = restored.httpRequest({
      method: "GET",
      path: `/api/parties/${body.code}`,
      headers: { Authorization: `Bearer ${body.token}` },
    });
    expect(got.response.status).toBe(200);
    expect((got.response.body as { code: string }).code).toBe(body.code);

    const frames = restored.wsMessage("c1", { type: "ping", clientMs: 7 });
    const pong = frames.find((effect) => effect.kind === "send");
    expect(pong && pong.kind === "send" ? pong.frame.type : null).toBe("pong");
  });

  test("nextDeadline follows the party heartbeat phase", () => {
    const clock = clockFrom(1000);
    const engine = createEngine({
      config: { state_heartbeat_ms: 2000, create_rate_per_minute: 0 },
      now: clock.now,
    });
    expect(engine.nextDeadline()).toBeNull();
    engine.httpRequest({ method: "POST", path: "/api/parties", body: createBody });
    expect(engine.nextDeadline()).toBe(3000);
    clock.set(3000);
    engine.tick();
    expect(engine.nextDeadline()).toBe(5000);
  });
});

function seeded(): () => number {
  let state = 42;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
