// Build the engine config from environment variables. The parsing itself is
// shared with the Cloudflare adapter; this wrapper keeps the Node rule that a
// malformed value stops the process.

import { ConfigError, resolveConfig } from "../../engine/config.js";
import type { EngineConfig } from "../../engine/types.js";
import { parseEnvConfig } from "../shared/config.js";

export const DEFAULT_WS_MAX_BUFFERED_BYTES = 524288;
export const WS_MAX_BUFFERED_BYTES_MIN = 65536;
export const WS_MAX_BUFFERED_BYTES_MAX = 16777216;

export interface AdapterConfig {
  engine: EngineConfig;
  port: number;
  host: string;
  /** Per-connection send buffer cap, in bytes. */
  wsMaxBufferedBytes: number;
}

function readWsMaxBufferedBytes(env: NodeJS.ProcessEnv): number {
  const raw = env.WS_MAX_BUFFERED_BYTES?.trim();
  if (raw === undefined || raw === "") return DEFAULT_WS_MAX_BUFFERED_BYTES;
  if (!/^-?\d+$/.test(raw)) {
    throw new ConfigError(`WS_MAX_BUFFERED_BYTES must be an integer, got "${raw}"`);
  }
  const value = Number(raw);
  if (value < WS_MAX_BUFFERED_BYTES_MIN || value > WS_MAX_BUFFERED_BYTES_MAX) {
    throw new ConfigError(
      `WS_MAX_BUFFERED_BYTES must be between ${WS_MAX_BUFFERED_BYTES_MIN} and ${WS_MAX_BUFFERED_BYTES_MAX}`,
    );
  }
  return value;
}

/** Read the adapter config. A malformed value throws ConfigError. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): AdapterConfig {
  const parsed = parseEnvConfig(env);
  if (parsed.issues.length > 0) throw new ConfigError(parsed.issues[0].message);
  return {
    engine: resolveConfig(parsed.settings),
    port: parsed.port,
    host: parsed.host,
    wsMaxBufferedBytes: readWsMaxBufferedBytes(env),
  };
}
