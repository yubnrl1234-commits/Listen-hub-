// Turn environment variables into engine settings. Platform-neutral: the Node
// and the Cloudflare adapters both read their settings through this module.
// A malformed value is reported as an issue and left out, so the caller can
// choose between failing hard and falling back to the default.

import type { EngineConfig } from "../../engine/types.js";

export interface EnvIssue {
  /** The environment variable that caused the issue. */
  name: string;
  message: string;
}

export interface ParsedEnv {
  settings: Partial<EngineConfig>;
  port: number;
  host: string;
  issues: EnvIssue[];
}

/** The adapter default. The reference setting table says 8000. */
export const DEFAULT_ADAPTER_PORT = 8788;
export const DEFAULT_ADAPTER_HOST = "0.0.0.0";

/** Integer settings, mapped from their documented variable name. */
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
  JAM_MAX_CONNECTIONS: "max_connections",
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
  JAM_CHAT_E2EE_MAX_BYTES: "chat_e2ee_max_bytes",
  JAM_CHAT_MAX_LENGTH: "chat_max_length",
  JAM_CHAT_RATE_COUNT: "chat_rate_count",
  JAM_CHAT_RATE_WINDOW_MS: "chat_rate_window_ms",
};

/** Number settings of the capacity extension, with their inclusive bounds. */
const RATIO_ENV: Record<string, keyof EngineConfig> = {
  JAM_SOFT_RATIO: "soft_ratio",
  JAM_HARD_RATIO: "hard_ratio",
};

const MAX_CONNECTIONS_LIMIT = 1_000_000;

/** Boolean settings. The proxy flag has two names and is read below. */
const BOOL_ENV: Record<string, keyof EngineConfig> = {
  JAM_CHAT_ENABLED: "chat_enabled",
  JAM_CHAT_E2EE_ENABLED: "chat_e2ee_enabled",
  JAM_CHAT_PLAINTEXT_ALLOWED: "chat_plaintext_allowed",
};

/** Bounds of the chat extension settings, as in the engine config. */
const CHAT_RANGES: Record<string, [number, number]> = {
  chat_e2ee_max_bytes: [64, 16384],
  chat_max_length: [1, 2000],
  chat_rate_count: [1, 100],
  chat_rate_window_ms: [1000, 600000],
};

const TRUE_WORDS = new Set(["1", "true", "on", "yes"]);
const FALSE_WORDS = new Set(["0", "false", "off", "no"]);

function read(env: Record<string, unknown>, name: string): string | undefined {
  const raw = env[name];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function parseBoolean(name: string, raw: string, issues: EnvIssue[]): boolean | undefined {
  const word = raw.toLowerCase();
  if (TRUE_WORDS.has(word)) return true;
  if (FALSE_WORDS.has(word)) return false;
  issues.push({ name, message: `${name} must be true or false, got "${raw}"` });
  return undefined;
}

function parseInteger(name: string, raw: string, issues: EnvIssue[]): number | undefined {
  if (!/^-?\d+$/.test(raw)) {
    issues.push({ name, message: `${name} must be an integer, got "${raw}"` });
    return undefined;
  }
  return Number(raw);
}

/** Read every setting. Invalid values are reported, not applied. */
export function parseEnvConfig(env: Record<string, unknown> = {}): ParsedEnv {
  const issues: EnvIssue[] = [];
  const settings: Partial<EngineConfig> = {};

  for (const [name, key] of Object.entries(INT_ENV)) {
    const raw = read(env, name);
    if (raw === undefined) continue;
    const value = parseInteger(name, raw, issues);
    if (value !== undefined) (settings as Record<string, unknown>)[key] = value;
  }
  for (const [name, key] of Object.entries(RATIO_ENV)) {
    const raw = read(env, name);
    if (raw === undefined) continue;
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      issues.push({ name, message: `${name} must be a number, got "${raw}"` });
      continue;
    }
    (settings as Record<string, unknown>)[key] = value;
  }
  const maxConnections = (settings as Record<string, unknown>).max_connections;
  if (typeof maxConnections === "number" && (maxConnections < 0 || maxConnections > MAX_CONNECTIONS_LIMIT)) {
    issues.push({
      name: "JAM_MAX_CONNECTIONS",
      message: `JAM_MAX_CONNECTIONS must be between 0 and ${MAX_CONNECTIONS_LIMIT}`,
    });
    delete (settings as Record<string, unknown>).max_connections;
  }
  for (const [name, key] of Object.entries(BOOL_ENV)) {
    const raw = read(env, name);
    if (raw === undefined) continue;
    const value = parseBoolean(name, raw, issues);
    if (value !== undefined) (settings as Record<string, unknown>)[key] = value;
  }

  for (const [key, [min, max]] of Object.entries(CHAT_RANGES)) {
    const value = (settings as Record<string, unknown>)[key];
    if (typeof value !== "number") continue;
    if (value < min || value > max) {
      issues.push({ name: key, message: `${key} must be between ${min} and ${max}` });
      delete (settings as Record<string, unknown>)[key];
    }
  }
  const soft = (settings as Record<string, unknown>).soft_ratio;
  if (typeof soft === "number" && (soft < 0.5 || soft > 1)) {
    issues.push({ name: "JAM_SOFT_RATIO", message: "JAM_SOFT_RATIO must be between 0.5 and 1" });
    delete (settings as Record<string, unknown>).soft_ratio;
  }
  const hard = (settings as Record<string, unknown>).hard_ratio;
  const floor = typeof soft === "number" ? soft : 0.5;
  if (typeof hard === "number" && (hard < floor || hard > 1)) {
    issues.push({
      name: "JAM_HARD_RATIO",
      message: `JAM_HARD_RATIO must be between ${floor} and 1`,
    });
    delete (settings as Record<string, unknown>).hard_ratio;
  }

  const adapterTrust = read(env, "TRUST_PROXY");
  const referenceTrust = read(env, "JAM_TRUST_PROXY");
  if (adapterTrust !== undefined) {
    const value = parseBoolean("TRUST_PROXY", adapterTrust, issues);
    if (value !== undefined) settings.trust_proxy = value;
  } else if (referenceTrust !== undefined) {
    const value = parseBoolean("JAM_TRUST_PROXY", referenceTrust, issues);
    if (value !== undefined) settings.trust_proxy = value;
  }

  const origins = read(env, "JAM_ALLOWED_ORIGINS");
  if (origins !== undefined) {
    settings.allowed_origins = origins
      .split(",")
      .map((origin) => origin.trim())
      .filter((origin) => origin !== "");
  }
  const publicOrigin = read(env, "JAM_PUBLIC_ORIGIN");
  if (publicOrigin !== undefined) settings.public_origin = publicOrigin;

  const portRaw = read(env, "PORT");
  const port =
    portRaw === undefined
      ? DEFAULT_ADAPTER_PORT
      : (parseInteger("PORT", portRaw, issues) ?? DEFAULT_ADAPTER_PORT);

  return { settings, port, host: read(env, "HOST") ?? DEFAULT_ADAPTER_HOST, issues };
}
