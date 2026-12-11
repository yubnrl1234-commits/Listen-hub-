import type { EngineConfig, PlaybackState, Track } from "./types.js";
import { nearestIndexOf } from "./queue.js";
import { positionAt } from "./views.js";

/** Playback mutations, copied from the reference state machine. */

export function touch(playback: PlaybackState, memberId: string, nowMs: number): void {
  playback.seq += 1;
  playback.updatedBy = memberId;
  playback.updatedAtMs = nowMs;
}

export function touchQueue(playback: PlaybackState, memberId: string, nowMs: number): void {
  playback.queueSeq += 1;
  playback.updatedBy = memberId;
  playback.updatedAtMs = nowMs;
}

export function play(
  playback: PlaybackState,
  memberId: string,
  positionMs: number | null,
  nowMs: number,
  config: EngineConfig,
): void {
  let startAt = positionMs !== null ? positionMs : positionAt(playback, nowMs);
  if (startAt < 0) startAt = 0;
  playback.positionMs = startAt;
  playback.isPlaying = true;
  playback.anchorMs = nowMs + config.play_lead_ms;
  touch(playback, memberId, nowMs);
}

export function pause(
  playback: PlaybackState,
  memberId: string,
  positionMs: number | null,
  nowMs: number,
): void {
  let pauseAt = positionMs !== null ? positionMs : positionAt(playback, nowMs);
  if (pauseAt < 0) pauseAt = 0;
  playback.positionMs = pauseAt;
  playback.isPlaying = false;
  playback.anchorMs = nowMs;
  touch(playback, memberId, nowMs);
}

export function seek(
  playback: PlaybackState,
  memberId: string,
  positionMs: number,
  nowMs: number,
  config: EngineConfig,
): void {
  let position = positionMs;
  if (position < 0) position = 0;
  playback.positionMs = position;
  const lead = playback.isPlaying ? config.play_lead_ms : 0;
  playback.anchorMs = nowMs + lead;
  touch(playback, memberId, nowMs);
}

export function setTrack(
  playback: PlaybackState,
  memberId: string,
  memberName: string,
  track: Track | null,
  positionMs: number,
  isPlaying: boolean,
  queueIndex: number | null,
  nowMs: number,
  config: EngineConfig,
): void {
  playback.track = track;
  let position = positionMs;
  if (position < 0) position = 0;
  playback.positionMs = position;
  playback.isPlaying = isPlaying && track !== null;
  const lead = playback.isPlaying ? config.play_lead_ms : 0;
  playback.anchorMs = nowMs + lead;

  if (
    queueIndex !== null &&
    queueIndex >= 0 &&
    queueIndex < playback.queue.length &&
    track !== null &&
    playback.queue[queueIndex].videoId === track.videoId
  ) {
    playback.queueIndex = queueIndex;
  } else if (track !== null) {
    playback.queueIndex = nearestIndexOf(playback.queue, track.videoId, playback.queueIndex);
  } else if (queueIndex !== null) {
    playback.queueIndex = queueIndex;
  }

  playback.startedBy = memberId;
  playback.startedByName = memberName;
  touch(playback, memberId, nowMs);
}

export function step(
  playback: PlaybackState,
  memberId: string,
  memberName: string,
  delta: number,
  nowMs: number,
  config: EngineConfig,
): boolean {
  const target = playback.queueIndex + delta;
  if (target < 0 || target >= playback.queue.length) return false;
  setTrack(playback, memberId, memberName, playback.queue[target], 0, true, target, nowMs, config);
  return true;
}

export function setAutoplay(
  playback: PlaybackState,
  memberId: string,
  enabled: boolean,
  nowMs: number,
): void {
  if (playback.autoplayEnabled === enabled) return;
  playback.autoplayEnabled = enabled;
  playback.updatedBy = memberId;
  playback.updatedAtMs = nowMs;
}
