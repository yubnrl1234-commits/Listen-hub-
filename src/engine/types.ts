// Shared types for the room engine. Everything here is plain JSON data so a
// snapshot can be persisted and restored without a serializer.

export type Frame = Record<string, unknown>;

export type Effect =
  | { kind: "send"; connId: string; frame: Frame }
  | { kind: "close"; connId: string; code: number; reason: string };

export interface HttpRequest {
  method: string;
  path: string;
  headers?: Record<string, string>;
  /** A parsed request body. Ignored when rawBody is set. */
  body?: unknown;
  /** A raw body string, used for malformed and doubled JSON. */
  rawBody?: string;
  /** The client address, used by the per-IP creation limit. */
  remoteAddress?: string;
}

export interface HttpResponse {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
  text?: string;
}

export interface HttpResult {
  response: HttpResponse;
  effects: Effect[];
}

export interface SocketAuth {
  token?: string;
  protocols?: string[];
  origin?: string;
}

export type SocketResult =
  | { ok: true; subprotocol: string | null; effects: Effect[] }
  | { ok: false; status: number; text: string; subprotocol: null; effects: Effect[] };

export interface Track {
  videoId: string;
  title: string;
  artist: string;
  thumbnailUrl?: string;
  durationMs?: number;
  fromAutoplay: boolean;
}

export interface PlaybackState {
  seq: number;
  track: Track | null;
  queueSeq: number;
  queueIndex: number;
  isPlaying: boolean;
  positionMs: number;
  anchorMs: number;
  updatedBy: string | null;
  updatedAtMs: number;
  startedBy: string | null;
  startedByName: string | null;
  autoplayEnabled: boolean;
  queue: Track[];
}

export interface MemberState {
  memberId: string;
  userId: string;
  deviceId: string;
  displayName: string;
  avatarUrl: string | null;
  token: string;
  isHost: boolean;
  connected: boolean;
  joinedAtMs: number;
  lastSeenMs: number;
  controlBudget: number;
  controlBudgetAtMs: number;
  frameBudget: number;
  frameBudgetAtMs: number;
  /** Server times of recent chat messages, newest last. Never message text. */
  chatSends: number[];
}

export interface PartyState {
  code: string;
  createdAtMs: number;
  maxMembers: number;
  hostOnlyControl: boolean;
  members: MemberState[];
  playback: PlaybackState;
  emptySinceMs: number | null;
  /** Server time of the next heartbeat pass for this party. */
  nextBeatMs: number;
}

export interface ConnectionState {
  partyCode: string;
  memberId: string;
}

export interface LimiterEntry {
  startMs: number;
  count: number;
}

export interface EngineState {
  parties: Record<string, PartyState>;
  conns: Record<string, ConnectionState>;
  limiter: {
    windows: Record<string, LimiterEntry>;
    sweptMs: number;
  };
}

export interface EngineConfig {
  max_devices: number;
  state_heartbeat_ms: number;
  play_lead_ms: number;
  disconnect_grace_ms: number;
  empty_party_ttl_ms: number;
  party_max_age_ms: number;
  control_rate_per_second: number;
  frame_rate_per_second: number;
  max_upcoming: number;
  max_queue_length: number;
  max_parties: number;
  /** Extension: service-wide connection cap; 0 means unlimited. */
  max_connections: number;
  /** Extension: fraction of a limit at which a create is refused. */
  soft_ratio: number;
  /** Extension: fraction of max_connections at which a join is refused. */
  hard_ratio: number;
  create_rate_per_minute: number;
  rate_limit_max_entries: number;
  request_max_bytes: number;
  websocket_max_bytes: number;
  connection_idle_ms: number;
  allowed_origins: string[];
  trust_proxy: boolean;
  public_origin: string;
  port: number;
  presence_interval_sec: number;
  presence_grace_sec: number;
  presence_max_entries: number;
  presence_pings_per_minute: number;
  presence_rate_limit_max_ips: number;
  /** Extension settings: room chat, absent from the reference server. */
  chat_enabled: boolean;
  /** Extension: relay end-to-end encrypted chat frames. */
  chat_e2ee_enabled: boolean;
  /** Extension: allow the plaintext chat frame. */
  chat_plaintext_allowed: boolean;
  /** Extension: largest accepted decoded ciphertext, in bytes. */
  chat_e2ee_max_bytes: number;
  chat_max_length: number;
  chat_rate_count: number;
  chat_rate_window_ms: number;
}

/** The per-IP creation limit. Swap in a durable implementation if needed. */
export interface IpLimiter {
  allow(key: string, nowMs: number): boolean;
}

export interface EngineOptions {
  config?: Partial<EngineConfig>;
  now: () => number;
  /** Uniform in [0, 1). Used for party codes, tokens and member ids. */
  random?: () => number;
  ipLimiter?: IpLimiter;
  /** Supplies a party code instead of the random draw when set. */
  generateCode?: () => string;
}
