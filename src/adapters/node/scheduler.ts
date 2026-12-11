// Drive the engine's heartbeat. One timer, always re-armed from
// nextDeadline(), and never longer than one second.

import type { Effect, Engine } from "../../engine/index.js";

/** Never wait longer than this, whatever nextDeadline() says. */
const MAX_DELAY_MS = 1000;

export interface Scheduler {
  /** Re-arm the timer after an engine call changed the next deadline. */
  kick(): void;
  /** Cancel the timer. The process may then exit. */
  stop(): void;
}

export function createScheduler(
  engine: Engine,
  run: (effects: Effect[]) => void,
  now: () => number,
): Scheduler {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  function kick(): void {
    if (stopped) return;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const deadline = engine.nextDeadline();
    if (deadline === null) return;
    const delay = Math.min(MAX_DELAY_MS, Math.max(0, deadline - now()));
    timer = setTimeout(fire, delay);
    // A pending tick must not keep a shutting-down process alive.
    timer.unref();
  }

  function fire(): void {
    timer = null;
    if (stopped) return;
    run(engine.tick());
    kick();
  }

  return {
    kick,
    stop(): void {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
