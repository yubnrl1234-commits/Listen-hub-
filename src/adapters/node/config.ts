// Build the engine config from environment variables. The parsing itself is
// shared with the Cloudflare adapter; this wrapper keeps the Node rule that a
// malformed value stops the process.

import { ConfigError, resolveConfig } from "../../engine/config.js";
import type { EngineConfig } from "../../engine/types.js";
import { parseEnvConfig } from "../shared/config.js";

export interface AdapterConfig {
  engine: EngineConfig;
  port: number;
  host: string;
}

/** Read the adapter config. A malformed value throws ConfigError. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): AdapterConfig {
  const parsed = parseEnvConfig(env);
  if (parsed.issues.length > 0) throw new ConfigError(parsed.issues[0].message);
  return { engine: resolveConfig(parsed.settings), port: parsed.port, host: parsed.host };
}
