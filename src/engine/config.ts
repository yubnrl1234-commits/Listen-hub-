import type { EngineConfig } from "./types.js";

export const DEFAULT_CONFIG: EngineConfig = {
  max_devices: 5,
  state_heartbeat_ms: 5000,
  play_lead_ms: 350,
  disconnect_grace_ms: 45000,
  empty_party_ttl_ms: 120000,
  party_max_age_ms: 43200000,
  control_rate_per_second: 25,
  frame_rate_per_second: 30,
  max_upcoming: 25,
  max_queue_length: 26,
  max_parties: 50,
  max_connections: 0,
  soft_ratio: 0.75,
  hard_ratio: 0.9,
  create_rate_per_minute: 2,
  rate_limit_max_entries: 10000,
  request_max_bytes: 16384,
  websocket_max_bytes: 16384,
  connection_idle_ms: 900000,
  allowed_origins: [],
  trust_proxy: false,
  public_origin: "",
  port: 8000,
  presence_interval_sec: 300,
  presence_grace_sec: 90,
  presence_max_entries: 200000,
  presence_pings_per_minute: 20,
  presence_rate_limit_max_ips: 100000,
  chat_enabled: true,
  chat_e2ee_enabled: true,
  chat_plaintext_allowed: true,
  chat_e2ee_max_bytes: 1280,
  chat_max_length: 300,
  chat_rate_count: 5,
  chat_rate_window_ms: 10000,
};

const INT_KEYS = [
  "max_devices",
  "state_heartbeat_ms",
  "play_lead_ms",
  "disconnect_grace_ms",
  "empty_party_ttl_ms",
  "party_max_age_ms",
  "control_rate_per_second",
  "frame_rate_per_second",
  "max_upcoming",
  "max_parties",
  "max_connections",
  "create_rate_per_minute",
  "rate_limit_max_entries",
  "request_max_bytes",
  "websocket_max_bytes",
  "connection_idle_ms",
  "port",
  "presence_interval_sec",
  "presence_grace_sec",
  "presence_max_entries",
  "presence_pings_per_minute",
  "presence_rate_limit_max_ips",
  "chat_e2ee_max_bytes",
  "chat_max_length",
  "chat_rate_count",
  "chat_rate_window_ms",
] as const;

/** Inclusive bounds of the capacity extension settings. */
const MAX_CONNECTIONS_LIMIT = 1_000_000;

/** Inclusive bounds of the chat extension settings. */
const CHAT_RANGES: Record<string, [number, number]> = {
  chat_e2ee_max_bytes: [64, 16384],
  chat_max_length: [1, 2000],
  chat_rate_count: [1, 100],
  chat_rate_window_ms: [1000, 600000],
};

export class ConfigError extends Error {}

/**
 * Merge caller settings over the reference defaults. A value that is not an
 * integer is rejected, because a silent fallback hides a typo. `max_queue_length`
 * defaults to one more than `max_upcoming`, as in the reference.
 */
export function resolveConfig(input: Partial<EngineConfig> = {}): EngineConfig {
  const config: EngineConfig = { ...DEFAULT_CONFIG };
  for (const key of INT_KEYS) {
    const raw = input[key];
    if (raw === undefined) continue;
    if (typeof raw !== "number" || !Number.isInteger(raw)) {
      throw new ConfigError(`${key} must be an integer`);
    }
    config[key] = raw;
  }
  if (input.max_connections !== undefined) {
    if (
      typeof input.max_connections !== "number" ||
      !Number.isInteger(input.max_connections) ||
      input.max_connections < 0 ||
      input.max_connections > MAX_CONNECTIONS_LIMIT
    ) {
      throw new ConfigError(`max_connections must be an integer between 0 and ${MAX_CONNECTIONS_LIMIT}`);
    }
    config.max_connections = input.max_connections;
  }
  if (input.soft_ratio !== undefined) {
    if (typeof input.soft_ratio !== "number" || !Number.isFinite(input.soft_ratio)) {
      throw new ConfigError("soft_ratio must be a number");
    }
    if (input.soft_ratio < 0.5 || input.soft_ratio > 1) {
      throw new ConfigError("soft_ratio must be between 0.5 and 1");
    }
    config.soft_ratio = input.soft_ratio;
  }
  if (input.hard_ratio !== undefined) {
    if (typeof input.hard_ratio !== "number" || !Number.isFinite(input.hard_ratio)) {
      throw new ConfigError("hard_ratio must be a number");
    }
    if (input.hard_ratio < config.soft_ratio || input.hard_ratio > 1) {
      throw new ConfigError("hard_ratio must be between soft_ratio and 1");
    }
    config.hard_ratio = input.hard_ratio;
  }
  if (input.max_queue_length !== undefined) {
    if (
      typeof input.max_queue_length !== "number" ||
      !Number.isInteger(input.max_queue_length)
    ) {
      throw new ConfigError("max_queue_length must be an integer");
    }
    config.max_queue_length = input.max_queue_length;
  } else {
    config.max_queue_length = 1 + config.max_upcoming;
  }
  for (const [key, [min, max]] of Object.entries(CHAT_RANGES)) {
    const value = config[key as keyof EngineConfig];
    if (typeof value === "number" && (value < min || value > max)) {
      throw new ConfigError(`${key} must be between ${min} and ${max}`);
    }
  }
  if (input.chat_enabled !== undefined) {
    if (typeof input.chat_enabled !== "boolean") {
      throw new ConfigError("chat_enabled must be a boolean");
    }
    config.chat_enabled = input.chat_enabled;
  }
  if (input.chat_e2ee_enabled !== undefined) {
    if (typeof input.chat_e2ee_enabled !== "boolean") {
      throw new ConfigError("chat_e2ee_enabled must be a boolean");
    }
    config.chat_e2ee_enabled = input.chat_e2ee_enabled;
  }
  if (input.chat_plaintext_allowed !== undefined) {
    if (typeof input.chat_plaintext_allowed !== "boolean") {
      throw new ConfigError("chat_plaintext_allowed must be a boolean");
    }
    config.chat_plaintext_allowed = input.chat_plaintext_allowed;
  }
  if (input.allowed_origins !== undefined) {
    if (
      !Array.isArray(input.allowed_origins) ||
      input.allowed_origins.some((origin) => typeof origin !== "string")
    ) {
      throw new ConfigError("allowed_origins must be a string array");
    }
    config.allowed_origins = [...input.allowed_origins];
  }
  if (input.trust_proxy !== undefined) {
    if (typeof input.trust_proxy !== "boolean") {
      throw new ConfigError("trust_proxy must be a boolean");
    }
    config.trust_proxy = input.trust_proxy;
  }
  if (input.public_origin !== undefined) {
    if (typeof input.public_origin !== "string") {
      throw new ConfigError("public_origin must be a string");
    }
    config.public_origin = input.public_origin.replace(/\/+$/, "");
  }
  if (config.state_heartbeat_ms < 1000) {
    config.state_heartbeat_ms = 1000;
  }
  return config;
}

/** The devices-per-party default for a create that names none. */
export function defaultMaxMembers(config: EngineConfig): number {
  if (config.max_devices < 2 || config.max_devices > 10) return 5;
  return config.max_devices;
}
