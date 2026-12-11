// Build the engine config from environment variables. Every name comes from
// the settings table in docs/PROTOCOL.md; the chat settings follow the same
// JAM_ prefix style. Nothing here is room logic.

import { ConfigError, resolveConfig } from "../../engine/config.js";
import type { EngineConfig } from "../../engine/types.js";

/** Listen address. The reference default is 8000; this adapter uses 8788. */
export interface AdapterConfig {
  engine: EngineConfig;
  port: number;
  host: string;
}

/** Integer settings, mapped from their documented environment variable. */
const INT_ENV: Record<string, keyof EngineConfig> = {
  JAM_MAX_MEMBERS: "max_devices",
  JAM_STATE_HEARTBEAT_MS: "state_heartbeat_ms",
  JAM_PLAY_LEAD_MS: "play_lead_ms",
  JAM_DISCONNECT_GRACE_MS: "disconnect_grace_ms",
  JAM_EMPTY_PARTY_TTL_MS: "empty_party_ttl_ms",
  JAM_PARTY_MAX_AGE_MS: "party_max_age_ms",
  JAM_CONTROL_RATE_PER_SECOND: "control_rate_per_second",
  JAM_FRAME_RATE_PER_SECOND: "frame_rate_per_second",
  JAM_MAX_UPCOMING_QUEUE: "max_upcoming",
  JAM_MAX_QUEUE_LENGTH: "max_queue_length",
  JAM_MAX_PARTIES: "max_parties",
  JAM_CREATE_RATE_PER_MINUTE: "create_rate_per_minute",
  JAM_RATE_LIMIT_MAX_ENTRIES: "rate_limit_max_entries",
  JAM_REQUEST_MAX_BYTES: "request_max_bytes",
  JAM_WEBSOCKET_MAX_BYTES: "websocket_max_bytes",
  JAM_CONNECTION_IDLE_MS: "connection_idle_ms",
  JAM_PRESENCE_INTERVAL_SEC: "presence_interval_sec",
  JAM_PRESENCE_GRACE_SEC: "presence_grace_sec",
  JAM_PRESENCE_MAX_ENTRIES: "presence_max_entries",
  JAM_PRESENCE_PINGS_PER_MINUTE: "presence_pings_per_minute",
  JAM_PRESENCE_RATE_LIMIT_MAX_IPS: "presence_rate_limit_max_ips",
  JAM_CHAT_MAX_LENGTH: "chat_max_length",
  JAM_CHAT_RATE_COUNT: "chat_rate_count",
  JAM_CHAT_RATE_WINDOW_MS: "chat_rate_window_ms",
};

/** Boolean settings. TRUST_PROXY wins over the reference JAM_TRUST_PROXY. */
const BOOL_ENV: Record<string, keyof EngineConfig> = {
  JAM_CHAT_ENABLED: "chat_enabled",
};

const TRUE_WORDS = new Set(["1", "true", "on", "yes"]);
const FALSE_WORDS = new Set(["0", "false", "off", "no"]);

function read(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const raw = env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function parseInteger(name: string, raw: string): number {
  if (!/^-?\d+$/.test(raw)) {
    throw new ConfigError(`${name} must be an integer, got "${raw}"`);
  }
  return Number(raw);
}

function parseBoolean(name: string, raw: string): boolean {
  const word = raw.toLowerCase();
  if (TRUE_WORDS.has(word)) return true;
  if (FALSE_WORDS.has(word)) return false;
  throw new ConfigError(`${name} must be true or false, got "${raw}"`);
}

/** Read the adapter config. A malformed value throws ConfigError. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): AdapterConfig {
  const engine: Partial<EngineConfig> = {};
  for (const [name, key] of Object.entries(INT_ENV)) {
    const raw = read(env, name);
    if (raw !== undefined) (engine as Record<string, unknown>)[key] = parseInteger(name, raw);
  }
  for (const [name, key] of Object.entries(BOOL_ENV)) {
    const raw = read(env, name);
    if (raw !== undefined) (engine as Record<string, unknown>)[key] = parseBoolean(name, raw);
  }
  const adapterTrust = read(env, "TRUST_PROXY");
  const referenceTrust = read(env, "JAM_TRUST_PROXY");
  if (adapterTrust !== undefined) engine.trust_proxy = parseBoolean("TRUST_PROXY", adapterTrust);
  else if (referenceTrust !== undefined) {
    engine.trust_proxy = parseBoolean("JAM_TRUST_PROXY", referenceTrust);
  }
  const origins = read(env, "JAM_ALLOWED_ORIGINS");
  if (origins !== undefined) {
    engine.allowed_origins = origins
      .split(",")
      .map((origin) => origin.trim())
      .filter((origin) => origin !== "");
  }
  const publicOrigin = read(env, "JAM_PUBLIC_ORIGIN");
  if (publicOrigin !== undefined) engine.public_origin = publicOrigin;

  const portRaw = read(env, "PORT") ?? "8788";
  const port = parseInteger("PORT", portRaw);
  const host = read(env, "HOST") ?? "0.0.0.0";

  return { engine: resolveConfig(engine), port, host };
}
