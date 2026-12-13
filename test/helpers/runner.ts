import { expect } from "vitest";

import { createEngine, type Engine } from "../../src/engine/index.js";
import { FakeClock } from "./clock.js";
import { describeMismatch, matches, resolveValue, type AliasInfo, type MatchContext } from "./match.js";
import { seedFor, seededRandom } from "./random.js";

export interface ScenarioStep {
  do: "http" | "ws_connect" | "ws_send" | "ws_close" | "advance" | "expect_frames" | "expect_no_frames";
  as?: string;
  to?: string;
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
  party?: string;
  token?: string;
  protocols?: string[];
  frame?: Record<string, unknown>;
  ms?: number;
  frames?: unknown[];
  expect?: { status?: number; body?: unknown; subprotocol?: string | null };
}

export interface Scenario {
  name: string;
  description?: string;
  config?: Record<string, unknown>;
  clock?: string;
  steps: ScenarioStep[];
}

export interface StepOverride {
  frames?: unknown[];
  skip?: string;
}

export type Overrides = Record<string, Record<string, StepOverride>>;

export interface RunReport {
  overridden: string[];
}

interface RunState {
  engine: Engine;
  clock: FakeClock;
  ctx: MatchContext;
  frames: Record<string, unknown[]>;
  conns: Record<string, string>;
  currentAlias: string | null;
  counter: number;
}

function applyEffects(state: RunState, effects: Array<{ kind: string; connId: string; frame?: unknown }>): void {
  for (const effect of effects) {
    if (effect.kind === "send" && effect.frame !== undefined) {
      const list = state.frames[effect.connId] ?? [];
      list.push(effect.frame);
      state.frames[effect.connId] = list;
    }
  }
}

function alias(state: RunState, name: string): AliasInfo {
  state.ctx.aliases[name] = state.ctx.aliases[name] ?? {};
  return state.ctx.aliases[name];
}

function connFor(state: RunState, name: string): string {
  const connId = state.conns[name];
  if (connId === undefined) throw new Error(`alias ${name} has no open socket`);
  return connId;
}

function recordResponse(state: RunState, name: string, body: unknown): void {
  if (body === null || typeof body !== "object") return;
  const record = body as Record<string, unknown>;
  if (typeof record.code === "string" && state.ctx.code === undefined) {
    state.ctx.code = record.code;
  }
  const info = alias(state, name);
  if (typeof record.token === "string") info.token = record.token;
  const you = record.you;
  if (you !== null && typeof you === "object") {
    const memberId = (you as Record<string, unknown>).memberId;
    if (typeof memberId === "string") info.memberId = memberId;
  }
}

export function runScenario(file: string, scenario: Scenario, overrides: Overrides): RunReport {
  const clock = new FakeClock();
  // Chat and encrypted chat are off by default so older scenarios keep the
  // reference welcome frame; a scenario that sets them overrides this.
  const engine = createEngine({
    config: { chat_enabled: false, chat_e2ee_enabled: false, ...(scenario.config ?? {}) } as never,
    now: clock.now,
    random: seededRandom(seedFor(file)),
  });
  const state: RunState = {
    engine,
    clock,
    ctx: { aliases: {} },
    frames: {},
    conns: {},
    currentAlias: null,
    counter: 0,
  };
  const overridden: string[] = [];

  scenario.steps.forEach((step, index) => {
    const override = overrides[file]?.[String(index)];
    if (override?.skip !== undefined) {
      overridden.push(`${file}#${index}: ${override.skip}`);
      return;
    }
    try {
      runStep(state, scenario, step, override);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${file} step ${index} (${step.do}): ${message}`);
    }
  });
  return { overridden };
}

function runStep(
  state: RunState,
  scenario: Scenario,
  step: ScenarioStep,
  override: StepOverride | undefined,
): void {
  const { engine, ctx } = state;
  switch (step.do) {
    case "http": {
      const body = step.rawBody !== undefined ? undefined : resolveValue(step.body, ctx);
      const headers = (resolveValue(step.headers ?? {}, ctx) ?? {}) as Record<string, string>;
      const result = engine.httpRequest({
        method: step.method ?? "GET",
        path: String(resolveValue(step.path ?? "/", ctx)),
        headers,
        body,
        rawBody:
          step.rawBody !== undefined ? String(resolveValue(step.rawBody, ctx)) : undefined,
        remoteAddress: "10.0.0.1",
      });
      applyEffects(state, result.effects);
      const aliasName = step.as ?? "A";
      recordResponse(state, aliasName, result.response.body);
      const wantStatus = step.expect?.status;
      if (wantStatus !== undefined) {
        expect(result.response.status, `${step.method} ${step.path} status`).toBe(wantStatus);
      }
      if (step.expect?.body !== undefined) {
        expect(
          matches(result.response.body, step.expect.body, ctx),
          describeMismatch(result.response.body, step.expect.body),
        ).toBe(true);
      }
      return;
    }

    case "ws_connect": {
      const aliasName = step.as ?? "A";
      const info = alias(state, aliasName);
      const token =
        step.token !== undefined
          ? String(resolveValue(step.token, ctx))
          : (info.token ?? "");
      const protocols =
        step.protocols !== undefined
          ? (resolveValue(step.protocols, ctx) as string[])
          : undefined;
      const connId = `conn-${state.counter++}`;
      const result = engine.wsConnect(connId, String(resolveValue(step.party ?? "", ctx)), {
        token,
        protocols,
      });
      applyEffects(state, result.effects);
      const wantStatus = step.expect?.status ?? 101;
      expect(result.ok ? 101 : result.status, `ws_connect status for ${aliasName}`).toBe(wantStatus);
      if (result.ok) {
        state.conns[aliasName] = connId;
        state.currentAlias = aliasName;
        if (step.expect?.subprotocol !== undefined) {
          expect(result.subprotocol, `ws_connect subprotocol for ${aliasName}`).toBe(
            step.expect.subprotocol,
          );
        }
      }
      return;
    }

    case "ws_send": {
      const connId = connFor(state, step.as ?? state.currentAlias ?? "A");
      const frame = resolveValue(step.frame ?? {}, ctx) as Record<string, unknown>;
      applyEffects(state, engine.wsMessage(connId, frame));
      return;
    }

    case "ws_close": {
      const connId = connFor(state, step.as ?? "A");
      applyEffects(state, engine.wsClose(connId));
      return;
    }

    case "advance": {
      state.clock.advance(step.ms ?? 0);
      let guard = 0;
      for (;;) {
        const next = engine.nextDeadline();
        if (next === null || next > state.clock.value) break;
        applyEffects(state, engine.tick());
        guard += 1;
        if (guard > 1000) throw new Error("tick did not reach the next deadline");
      }
      return;
    }

    case "expect_frames": {
      const aliasName = step.to ?? "A";
      const connId = connFor(state, aliasName);
      const actual = state.frames[connId] ?? [];
      const expected = override?.frames ?? step.frames ?? [];
      state.frames[connId] = [];
      if (actual.length !== expected.length) {
        throw new Error(
          `alias ${aliasName} frame count\n${describeMismatch(actual, expected)}`,
        );
      }
      expected.forEach((frame, i) => {
        if (!matches(actual[i], frame, ctx)) {
          throw new Error(`alias ${aliasName} frame ${i}\n${describeMismatch(actual[i], frame)}`);
        }
      });
      return;
    }

    case "expect_no_frames": {
      const aliasName = step.to ?? "A";
      const connId = connFor(state, aliasName);
      const actual = state.frames[connId] ?? [];
      state.frames[connId] = [];
      if (actual.length !== 0) {
        throw new Error(`alias ${aliasName} got unexpected frames\n${JSON.stringify(actual)}`);
      }
      return;
    }

    default:
      throw new Error(`unknown step ${String((step as { do: unknown }).do)}`);
  }
  void scenario;
}
