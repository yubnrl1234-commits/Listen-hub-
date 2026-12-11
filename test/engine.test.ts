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

  test("chat settings have defaults, types and bounds", () => {
    const config = resolveConfig({});
    expect(config.chat_enabled).toBe(true);
    expect(config.chat_max_length).toBe(300);
    expect(config.chat_rate_count).toBe(5);
    expect(config.chat_rate_window_ms).toBe(10000);
    expect(() => resolveConfig({ chat_enabled: "yes" as never })).toThrow(ConfigError);
    expect(() => resolveConfig({ chat_max_length: 1.5 })).toThrow(ConfigError);
    expect(() => resolveConfig({ chat_max_length: 0 })).toThrow(ConfigError);
    expect(() => resolveConfig({ chat_max_length: 2001 })).toThrow(ConfigError);
    expect(() => resolveConfig({ chat_rate_count: 0 })).toThrow(ConfigError);
    expect(() => resolveConfig({ chat_rate_count: 101 })).toThrow(ConfigError);
    expect(() => resolveConfig({ chat_rate_window_ms: 999 })).toThrow(ConfigError);
    expect(() => resolveConfig({ chat_rate_window_ms: 600001 })).toThrow(ConfigError);
    const low = resolveConfig({ chat_max_length: 1, chat_rate_count: 1 });
    expect(low.chat_max_length).toBe(1);
    expect(low.chat_rate_count).toBe(1);
    expect(resolveConfig({ chat_rate_window_ms: 600000 }).chat_rate_window_ms).toBe(600000);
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

  test("snapshot and restore keep chat send times, never the text", () => {
    const clock = clockFrom(1000);
    const config = {
      create_rate_per_minute: 0,
      chat_rate_count: 2,
      chat_rate_window_ms: 60000,
    };
    const engine = createEngine({ config, now: clock.now, random: seeded() });
    const create = engine.httpRequest({ method: "POST", path: "/api/parties", body: createBody });
    const body = create.response.body as { code: string; token: string };
    engine.wsConnect("c1", body.code, { token: body.token });
    engine.wsMessage("c1", { type: "chat", text: "hello" });
    engine.wsMessage("c1", { type: "chat", text: "again" });

    const snapshot = engine.snapshot();
    expect(JSON.stringify(snapshot)).not.toContain("hello");
    expect(JSON.stringify(snapshot)).not.toContain("again");

    const restored = createEngine({ config, now: clock.now, random: seeded() });
    restored.restore(snapshot);
    const effects = restored.wsMessage("c1", { type: "chat", text: "later" });
    const sent = effects.filter((effect) => effect.kind === "send");
    expect(sent.length).toBe(1);
    const frame = sent[0].kind === "send" ? sent[0].frame : {};
    expect(frame).toEqual({
      type: "error",
      error: "chat_rate_limited",
      message: "Too many chat messages at once.",
    });
  });

  test("generateCode supplies party codes and still retries a collision", () => {
    const clock = clockFrom();
    const codes = ["AAAAAA", "AAAAAA", "BBBBBB"];
    let index = 0;
    const engine = createEngine({
      config: { create_rate_per_minute: 0 },
      now: clock.now,
      generateCode: () => codes[index++] ?? "ZZZZZZ",
    });
    const first = engine.httpRequest({ method: "POST", path: "/api/parties", body: createBody });
    expect((first.response.body as { code: string }).code).toBe("AAAAAA");
    const second = engine.httpRequest({ method: "POST", path: "/api/parties", body: createBody });
    expect((second.response.body as { code: string }).code).toBe("BBBBBB");
    expect(index).toBe(3);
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
