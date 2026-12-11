// One object per client IP, holding a fixed one-minute window. The Worker asks
// it before it reads a create body; the room's engine limiter always allows,
// because a Durable Object call cannot run inside the engine's sync limiter.

import { workerConfig } from "./config.js";
import { jsonResponse, plainResponse } from "./http.js";

const WINDOW_MS = 60000;

interface WindowState {
  startMs: number;
  count: number;
}

export class IpLimiter {
  private readonly state: DurableObjectState;
  private readonly limit: number;
  private startMs = 0;
  private count = 0;

  constructor(state: DurableObjectState, env: Record<string, unknown>) {
    this.state = state;
    this.limit = workerConfig(env).create_rate_per_minute;
    void state.blockConcurrencyWhile(async () => {
      const stored = await state.storage.get<WindowState>("window");
      if (stored) {
        this.startMs = stored.startMs;
        this.count = stored.count;
      }
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/allow") return plainResponse(404, "404 page not found");

    if (this.limit <= 0) return jsonResponse(200, { allowed: true, limit: this.limit });

    const now = Date.now();
    if (this.startMs === 0 || now - this.startMs >= WINDOW_MS) {
      this.startMs = now;
      this.count = 0;
    }
    if (this.count >= this.limit) {
      return jsonResponse(200, { allowed: false, limit: this.limit });
    }
    this.count += 1;
    await this.state.storage.put("window", { startMs: this.startMs, count: this.count });
    return jsonResponse(200, { allowed: true, limit: this.limit });
  }
}
