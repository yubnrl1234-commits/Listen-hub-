import { describe, expect, test } from "vitest";

import {
  applyEffectsToSockets,
  safeClose,
  type EffectSocket,
} from "../src/adapters/cloudflare/effects.js";

class FakeSocket implements EffectSocket {
  sent: string[] = [];
  closes: Array<{ code: number | undefined; reason: string | undefined }> = [];
  failSend = false;
  failClose = false;

  send(data: string): void {
    if (this.failSend) throw new Error("send failed");
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    if (this.failClose) throw new Error("close failed");
    this.closes.push({ code, reason });
  }
}

describe("cloudflare adapter effects", () => {
  test("a failing socket never prevents effects for the others", () => {
    const broken = new FakeSocket();
    broken.failSend = true;
    broken.failClose = true;
    const healthy = new FakeSocket();
    const closed = new FakeSocket();
    const sockets = new Map<string, FakeSocket>([
      ["broken", broken],
      ["healthy", healthy],
      ["closed", closed],
    ]);

    expect(() =>
      applyEffectsToSockets(
        [
          { kind: "send", connId: "broken", frame: { type: "chat" } } as never,
          { kind: "send", connId: "healthy", frame: { type: "chat", text: "ok" } } as never,
          { kind: "close", connId: "broken", code: 1000, reason: "gone" } as never,
          { kind: "close", connId: "closed", code: 1000, reason: "party ended" } as never,
          { kind: "send", connId: "missing", frame: { type: "chat" } } as never,
        ],
        (connId) => sockets.get(connId) ?? null,
      ),
    ).not.toThrow();

    expect(broken.sent).toEqual([]);
    expect(broken.closes).toEqual([]);
    expect(healthy.sent).toEqual([JSON.stringify({ type: "chat", text: "ok" })]);
    expect(closed.closes).toEqual([{ code: 1000, reason: "party ended" }]);
  });

  test("a failing close is swallowed", () => {
    const broken = new FakeSocket();
    broken.failClose = true;
    expect(() => safeClose(broken, 1000, "stale")).not.toThrow();
    expect(broken.closes).toEqual([]);
  });
});
