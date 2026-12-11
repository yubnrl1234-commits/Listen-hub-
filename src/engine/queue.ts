import type { EngineConfig, PlaybackState, Track } from "./types.js";

/**
 * Copy the reference queue rules. History is kept, so one track can appear
 * twice; every search here acts on the first copy by videoId.
 */

function nearestIndexOf(queue: Track[], videoId: string, around: number): number {
  if (around + 1 >= 0 && around + 1 < queue.length && queue[around + 1].videoId === videoId) {
    return around + 1;
  }
  if (around - 1 >= 0 && around - 1 < queue.length && queue[around - 1].videoId === videoId) {
    return around - 1;
  }
  let best = -1;
  let bestDistance = 0;
  for (let i = 0; i < queue.length; i += 1) {
    if (queue[i].videoId !== videoId) continue;
    let distance = i - around;
    if (distance < 0) distance = -distance * 2 + 1;
    if (best === -1 || distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  }
  return best;
}

export { nearestIndexOf };

export function setQueue(
  playback: PlaybackState,
  queue: Track[],
  sentIndex: number,
  config: EngineConfig,
): void {
  let index = sentIndex;
  if (playback.track !== null) {
    const named =
      index >= 0 && index < queue.length && queue[index].videoId === playback.track.videoId;
    if (!named) index = nearestIndexOf(queue, playback.track.videoId, index);
  }

  if (index >= 0 && index < queue.length) {
    const endUpcoming = Math.min(index + 1 + config.max_upcoming, queue.length);
    playback.queue = [...queue.slice(0, index + 1), ...queue.slice(index + 1, endUpcoming)];
    playback.queueIndex = index;
  } else {
    const maxLen = Math.min(config.max_queue_length, queue.length);
    playback.queue = queue.slice(0, Math.max(0, maxLen));
    playback.queueIndex = index >= 0 && index < playback.queue.length ? index : -1;
  }
}

function withoutQueuedAutoplay(
  queue: Track[],
  queueIndex: number,
  tracks: Track[],
): Track[] {
  const waiting = new Set<string>();
  for (let i = queueIndex + 1; i < queue.length; i += 1) {
    if (i >= 0) waiting.add(queue[i].videoId);
  }
  const out: Track[] = [];
  for (const track of tracks) {
    if (track.fromAutoplay) {
      if (waiting.has(track.videoId)) continue;
      waiting.add(track.videoId);
    }
    out.push(track);
  }
  return out;
}

export type AddResult =
  | { ok: true; changed: boolean }
  | { ok: false; error: "queue_full" | "no_tracks" };

export function addUpcoming(
  playback: PlaybackState,
  tracks: Track[],
  playNext: boolean,
  config: EngineConfig,
): AddResult {
  const currentUpcoming =
    playback.queueIndex >= 0
      ? Math.max(0, playback.queue.length - 1 - playback.queueIndex)
      : playback.queue.length;

  const slotsLeft = config.max_upcoming - currentUpcoming;
  if (slotsLeft <= 0) return { ok: false, error: "queue_full" };

  let toAdd = withoutQueuedAutoplay(playback.queue, playback.queueIndex, tracks);
  if (toAdd.length === 0 && tracks.length > 0) return { ok: true, changed: false };
  if (toAdd.length > slotsLeft) toAdd = toAdd.slice(0, Math.max(0, slotsLeft));
  if (toAdd.length === 0) return { ok: false, error: "no_tracks" };

  if (playNext && playback.queueIndex >= 0 && playback.queueIndex < playback.queue.length) {
    const insertAt = playback.queueIndex + 1;
    playback.queue = [
      ...playback.queue.slice(0, insertAt),
      ...toAdd,
      ...playback.queue.slice(insertAt),
    ];
  } else {
    playback.queue = [...playback.queue, ...toAdd];
  }
  return { ok: true, changed: true };
}

export function removeUpcoming(playback: PlaybackState, videoId: string): boolean {
  let match = -1;
  for (let i = 0; i < playback.queue.length; i += 1) {
    if (playback.queue[i].videoId === videoId) {
      match = i;
      break;
    }
  }
  if (match === -1 || match === playback.queueIndex) return false;
  playback.queue = playback.queue.filter((_, i) => i !== match);
  if (playback.queueIndex > match) playback.queueIndex -= 1;
  return true;
}

export function clearUpcoming(playback: PlaybackState): boolean {
  if (playback.queueIndex >= 0) {
    if (playback.queue.length <= playback.queueIndex + 1) return false;
    playback.queue = playback.queue.slice(0, playback.queueIndex + 1);
  } else {
    if (playback.queue.length === 0) return false;
    playback.queue = [];
  }
  return true;
}

export type MoveResult = "invalid" | "same" | "moved";

export function moveUpcoming(
  playback: PlaybackState,
  fromIndex: number,
  toIndex: number,
  videoId: string,
): MoveResult {
  let from = fromIndex;
  if (videoId !== "") {
    const match = playback.queue.findIndex((item) => item.videoId === videoId);
    if (match === -1) return "invalid";
    from = match;
  }
  if (from < 0 || from >= playback.queue.length) return "invalid";
  if (toIndex < 0 || toIndex >= playback.queue.length) return "invalid";
  if (from <= playback.queueIndex || toIndex <= playback.queueIndex) return "invalid";
  if (from === toIndex) return "same";

  const item = playback.queue[from];
  const rest = playback.queue.filter((_, i) => i !== from);
  playback.queue = [...rest.slice(0, toIndex), item, ...rest.slice(toIndex)];
  return "moved";
}
