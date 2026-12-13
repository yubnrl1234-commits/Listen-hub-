import { describe, expect, test } from "vitest";

import { ConfigError, createEngine, resolveConfig } from "../src/engine/index.js";
import { decodeBase64Url } from "../src/engine/chat.js";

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

describe("capacity reserve", () => {
  function capacityEngine(config: Record<string, unknown>) {
    const clock = clockFrom();
    const engine = createEngine({
      config: { create_rate_per_minute: 0, state_heartbeat_ms: 60000, ...config } as never,
      now: clock.now,
      random: seeded(),
    });
    return { engine, clock };
  }

  function create(engine: ReturnType<typeof createEngine>, name: string) {
    return engine.httpRequest({
      method: "POST",
      path: "/api/parties",
      body: { userId: `u_${name}`, deviceId: `d_${name}`, displayName: name },
    });
  }

  function join(engine: ReturnType<typeof createEngine>, code: string, name: string, token?: string) {
    return engine.httpRequest({
      method: "POST",
      path: `/api/parties/${code}/join`,
      headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
      body: { userId: `u_${name}`, deviceId: `d_${name}`, displayName: name },
    });
  }

  test("new settings have defaults and bounds", () => {
    const config = resolveConfig({});
    expect(config.max_connections).toBe(0);
    expect(config.soft_ratio).toBe(0.75);
    expect(config.hard_ratio).toBe(0.9);
    expect(resolveConfig({ max_connections: 1_000_000 }).max_connections).toBe(1_000_000);
    expect(() => resolveConfig({ max_connections: 1_000_001 })).toThrow(ConfigError);
    expect(() => resolveConfig({ max_connections: -1 })).toThrow(ConfigError);
    expect(() => resolveConfig({ max_connections: 1.5 })).toThrow(ConfigError);
    expect(() => resolveConfig({ soft_ratio: 0.49 })).toThrow(ConfigError);
    expect(() => resolveConfig({ soft_ratio: 1.01 })).toThrow(ConfigError);
    expect(() => resolveConfig({ hard_ratio: 0.7 })).toThrow(ConfigError);
    expect(resolveConfig({ soft_ratio: 0.6, hard_ratio: 0.6 }).hard_ratio).toBe(0.6);
    expect(resolveConfig({ soft_ratio: 1, hard_ratio: 1 }).hard_ratio).toBe(1);
  });

  test("a create is refused at the soft party limit", () => {
    const { engine } = capacityEngine({ max_parties: 2, soft_ratio: 0.5 });
    expect(create(engine, "a").response.status).toBe(201);
    const refused = create(engine, "b").response;
    expect(refused.status).toBe(503);
    expect(refused.body).toEqual({
      error: "server_full",
      message: "The party server is busy. Please try again in a few minutes.",
    });
  });

  test("a create is refused at the soft connection limit", () => {
    const { engine } = capacityEngine({ max_parties: 0, max_connections: 4, soft_ratio: 0.5 });
    expect(create(engine, "a").response.status).toBe(201);
    expect(create(engine, "b").response.status).toBe(201);
    expect(create(engine, "c").response.status).toBe(503);
  });

  test("joins stay open between soft and hard, and stop at hard", () => {
    const { engine } = capacityEngine({
      max_parties: 0,
      max_connections: 4,
      soft_ratio: 0.5,
      hard_ratio: 1,
    });
    const created = create(engine, "a").response;
    expect(created.status).toBe(201);
    const code = (created.body as { code: string }).code;
    expect(join(engine, code, "b").response.status).toBe(200);
    expect(join(engine, code, "c").response.status).toBe(200);
    expect(join(engine, code, "d").response.status).toBe(200);
    const refused = join(engine, code, "e").response;
    expect(refused.status).toBe(503);
    expect((refused.body as { error: string }).error).toBe("server_full");
  });

  test("a rejoin by token is refused at the hard limit", () => {
    const { engine } = capacityEngine({
      max_parties: 0,
      max_connections: 2,
      soft_ratio: 0.5,
      hard_ratio: 1,
    });
    const code = (create(engine, "a").response.body as { code: string }).code;
    const bob = join(engine, code, "b").response;
    expect(bob.status).toBe(200);
    const token = (bob.body as { token: string }).token;
    const refused = join(engine, code, "b", token).response;
    expect(refused.status).toBe(503);
    expect((refused.body as { error: string }).error).toBe("server_full");
  });

  test("healthz reports the load only when a limit is set", () => {
    const limited = capacityEngine({ max_parties: 2, max_connections: 100, soft_ratio: 0.5 });
    create(limited.engine, "a");
    const body = limited.engine.httpRequest({ method: "GET", path: "/healthz" }).response.body;
    expect(body).toEqual({
      ok: true,
      serverMs: 0,
      load: { rooms: 1, connections: 1, maxRooms: 2, maxConnections: 100, ratio: 0.5 },
    });

    const plain = capacityEngine({ max_parties: 0, max_connections: 0 });
    expect(plain.engine.httpRequest({ method: "GET", path: "/healthz" }).response.body).toEqual({
      ok: true,
      serverMs: 0,
    });
  });

  test("the ratio is the larger of the room and connection shares", () => {
    const { engine } = capacityEngine({ max_parties: 10, max_connections: 4, soft_ratio: 0.5 });
    const created = create(engine, "a").response;
    const code = (created.body as { code: string }).code;
    join(engine, code, "b");
    const body = engine.httpRequest({ method: "GET", path: "/healthz" }).response.body as {
      load: { rooms: number; connections: number; ratio: number };
    };
    expect(body.load.rooms).toBe(1);
    expect(body.load.connections).toBe(2);
    expect(body.load.ratio).toBe(0.5);
  });

  test("unset limits keep the old create and join behavior", () => {
    const { engine } = capacityEngine({});
    expect(create(engine, "a").response.status).toBe(201);
    expect(create(engine, "b").response.status).toBe(201);
    const code = (create(engine, "c").response.body as { code: string }).code;
    expect(join(engine, code, "d").response.status).toBe(200);
  });
});

describe("encrypted chat", () => {
  const NONCE = "AAECAwQFBgcICQoL";
  const CT =
    "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-Pw";

  function welcomeFeatures(frame: Record<string, unknown> | undefined): unknown {
    return frame?.features;
  }

  function startWith(config: Record<string, unknown>) {
    const clock = clockFrom(1000);
    const engine = createEngine({
      config: { create_rate_per_minute: 0, state_heartbeat_ms: 60000, ...config } as never,
      now: clock.now,
      random: seeded(),
    });
    const created = engine.httpRequest({ method: "POST", path: "/api/parties", body: createBody });
    const body = created.response.body as { code: string; token: string };
    const accepted = engine.wsConnect("c1", body.code, { token: body.token });
    const welcome = accepted.effects
      .filter((effect) => effect.kind === "send")
      .map((effect) => (effect.kind === "send" ? effect.frame : {}))
      .find((frame) => frame.type === "welcome");
    return { engine, clock, code: body.code, welcome };
  }

  test("settings have defaults, types and bounds", () => {
    const config = resolveConfig({});
    expect(config.chat_e2ee_enabled).toBe(true);
    expect(config.chat_plaintext_allowed).toBe(true);
    expect(config.chat_e2ee_max_bytes).toBe(1280);
    expect(() => resolveConfig({ chat_e2ee_enabled: "yes" as never })).toThrow(ConfigError);
    expect(() => resolveConfig({ chat_plaintext_allowed: 1 as never })).toThrow(ConfigError);
    expect(() => resolveConfig({ chat_e2ee_max_bytes: 1.5 })).toThrow(ConfigError);
    expect(() => resolveConfig({ chat_e2ee_max_bytes: 63 })).toThrow(ConfigError);
    expect(() => resolveConfig({ chat_e2ee_max_bytes: 16385 })).toThrow(ConfigError);
    expect(resolveConfig({ chat_e2ee_max_bytes: 64 }).chat_e2ee_max_bytes).toBe(64);
    expect(resolveConfig({ chat_e2ee_max_bytes: 16384 }).chat_e2ee_max_bytes).toBe(16384);
  });

  test("the welcome frame lists chat, then chat-e2ee", () => {
    expect(welcomeFeatures(startWith({}).welcome)).toEqual(["chat", "chat-e2ee"]);
    expect(welcomeFeatures(startWith({ chat_e2ee_enabled: false }).welcome)).toEqual(["chat"]);
  });

  test("strict base64url decoding", () => {
    expect(decodeBase64Url(NONCE)?.length).toBe(12);
    expect(decodeBase64Url("AA==")).toBeNull();
    expect(decodeBase64Url("A")).toBeNull();
    expect(decodeBase64Url("AB")).toBeNull();
    expect(decodeBase64Url("a+b/")).toBeNull();
  });

  test("relays the ciphertext to both members and stores none of it", () => {
    const { engine, clock, code, welcome } = startWith({ chat_rate_count: 100 });
    const joined = engine.httpRequest({
      method: "POST",
      path: `/api/parties/${code}/join`,
      body: { userId: "u_b", deviceId: "d_b", displayName: "Bob" },
    });
    const guest = joined.response.body as { token: string };
    engine.wsConnect("c2", code, { token: guest.token });

    const sender = (welcome?.you as { memberId: string }).memberId;
    const effects = engine.wsMessage("c1", { type: "chat", enc: 1, nonce: NONCE, ct: CT });
    const sends = effects.filter((effect) => effect.kind === "send");
    expect(sends.map((effect) => effect.connId)).toEqual(["c1", "c2"]);
    for (const effect of sends) {
      const frame = effect.kind === "send" ? effect.frame : {};
      expect(frame).toEqual({
        type: "chat",
        memberId: sender,
        displayName: "Alice",
        enc: 1,
        nonce: NONCE,
        ct: CT,
        atMs: 1000,
      });
      expect("text" in frame).toBe(false);
    }

    const snapshot = engine.snapshot();
    expect(JSON.stringify(snapshot)).not.toContain(CT);
    expect(JSON.stringify(snapshot)).not.toContain(NONCE);
    const restored = createEngine({
      config: {
        create_rate_per_minute: 0,
        state_heartbeat_ms: 60000,
        chat_rate_count: 100,
      },
      now: clock.now,
      random: seeded(),
    });
    restored.restore(snapshot);
    expect(restored.wsMessage("c1", { type: "ping" }).length).toBe(1);
  });

  test("an encrypted frame is ignored when the extension is off", () => {
    const { engine } = startWith({ chat_e2ee_enabled: false });
    expect(engine.wsMessage("c1", { type: "chat", enc: 1, nonce: NONCE, ct: CT })).toEqual([]);
  });

  test("plaintext is refused when it is not allowed", () => {
    const { engine } = startWith({ chat_plaintext_allowed: false });
    expect(engine.wsMessage("c1", { type: "chat", text: "hello" })).toEqual([
      {
        kind: "send",
        connId: "c1",
        frame: {
          type: "error",
          error: "chat_plaintext_refused",
          message: "This party only accepts encrypted messages.",
        },
      },
    ]);
  });
});

function seeded(): () => number {
  let state = 42;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
