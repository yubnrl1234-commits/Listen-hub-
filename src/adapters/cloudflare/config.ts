// Worker settings. Unlike the Node adapter, an invalid value logs a warning
// and the setting keeps its default, so a bad variable cannot break a deploy.

import { resolveConfig } from "../../engine/config.js";
import type { EngineConfig } from "../../engine/types.js";
import { parseEnvConfig } from "../shared/config.js";

/** Read the engine config from the Worker environment (wrangler [vars]). */
export function workerConfig(env: Record<string, unknown> = {}): EngineConfig {
  const parsed = parseEnvConfig(env);
  for (const issue of parsed.issues) {
    console.warn(`listen-hub: ${issue.message}; using the default`);
  }
  return resolveConfig(parsed.settings);
}
