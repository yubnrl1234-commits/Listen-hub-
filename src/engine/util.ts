import type { Track } from "./types.js";

export const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LENGTH = 6;

export type RandomFn = () => number;

function randomInt(random: RandomFn, max: number): number {
  return Math.floor(random() * max);
}

function randomHex(random: RandomFn, bytes: number): string {
  let out = "";
  for (let i = 0; i < bytes; i += 1) {
    out += randomInt(random, 256).toString(16).padStart(2, "0");
  }
  return out;
}

export function newCode(random: RandomFn = Math.random): string {
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[randomInt(random, CODE_ALPHABET.length)];
  }
  return out;
}

export function newToken(random: RandomFn = Math.random): string {
  return randomHex(random, 24);
}

export function newMemberId(random: RandomFn = Math.random): string {
  return randomHex(random, 8);
}

/** Trim, upper-case, drop non-alphanumerics and map the confused letters. */
export function normaliseCode(code: string): string {
  let out = "";
  for (const ch of code.trim().toUpperCase()) {
    if (!/[A-Z0-9]/.test(ch)) continue;
    if (ch === "I" || ch === "L") out += "1";
    else if (ch === "O") out += "0";
    else out += ch;
  }
  return out;
}

function truncate(value: string, limit: number): string {
  return value.length > limit ? value.slice(0, limit) : value;
}

/** Parse a wire track. A track without a non-empty videoId is dropped. */
export function trackFromWire(raw: unknown): Track | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawVideoId = obj.videoId;
  if (typeof rawVideoId !== "string" || rawVideoId === "") return null;
  const track: Track = {
    videoId: truncate(rawVideoId, 128),
    title: typeof obj.title === "string" ? truncate(obj.title, 300) : "",
    artist: typeof obj.artist === "string" ? truncate(obj.artist, 300) : "",
    fromAutoplay: typeof obj.fromAutoplay === "boolean" ? obj.fromAutoplay : false,
  };
  if (typeof obj.thumbnailUrl === "string" && obj.thumbnailUrl !== "") {
    track.thumbnailUrl = truncate(obj.thumbnailUrl, 1000);
  }
  if (typeof obj.durationMs === "number" && obj.durationMs > 0) {
    track.durationMs = Math.trunc(obj.durationMs);
  }
  return track;
}

export function trackToWire(track: Track): Record<string, unknown> {
  const out: Record<string, unknown> = {
    videoId: track.videoId,
    title: track.title,
    artist: track.artist,
    fromAutoplay: track.fromAutoplay,
  };
  if (track.thumbnailUrl !== undefined) out.thumbnailUrl = track.thumbnailUrl;
  if (track.durationMs !== undefined) out.durationMs = track.durationMs;
  return out;
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
