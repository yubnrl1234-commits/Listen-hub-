import type { Effect, EngineConfig, MemberState, PartyState } from "./types.js";
import { asNumber, trackFromWire } from "./util.js";
import { activityDetail } from "./activity.js";
import {
  addUpcoming,
  clearUpcoming,
  moveUpcoming,
  removeUpcoming,
  setQueue,
} from "./queue.js";
import {
  pause,
  play,
  seek,
  setAutoplay,
  setTrack,
  step,
  touchQueue,
} from "./playback.js";

/** Actions that host-only mode restricts. Membership actions stay reachable. */
export const RESTRICTED_ACTIONS = new Set([
  "play",
  "pause",
  "seek",
  "setTrack",
  "setQueue",
  "queueAdd",
  "queueRemove",
  "queueClear",
  "queueMove",
  "next",
  "previous",
  "setAutoplay",
]);

export interface ControlContext {
  nowMs: number;
  config: EngineConfig;
  /** Sends `bye` and closes the sockets of a removed member. */
  kickMember(memberId: string): Effect[];
}

export type ControlResult =
  | { ok: true; detail: string; effects: Effect[] }
  | { ok: false; error: string; message: string };

function error(code: string, message: string): ControlResult {
  return { ok: false, error: code, message };
}

export function applyControl(
  party: PartyState,
  member: MemberState,
  action: string,
  frame: Record<string, unknown>,
  ctx: ControlContext,
): ControlResult {
  const { nowMs, config } = ctx;
  const playback = party.playback;

  if (RESTRICTED_ACTIONS.has(action) && party.hostOnlyControl && !member.isHost) {
    return error("host_only", "Only the host can control the music in this party.");
  }

  const rawPosition = asNumber(frame.positionMs);
  const position = rawPosition === null ? null : Math.trunc(rawPosition);

  switch (action) {
    case "play":
      play(playback, member.memberId, position, nowMs, config);
      return { ok: true, detail: activityDetail(action, frame), effects: [] };

    case "pause":
      pause(playback, member.memberId, position, nowMs);
      return { ok: true, detail: activityDetail(action, frame), effects: [] };

    case "seek":
      if (position === null) return error("missing_position", "seek requires positionMs");
      seek(playback, member.memberId, position, nowMs, config);
      return { ok: true, detail: activityDetail(action, frame), effects: [] };

    case "setTrack": {
      const track = trackFromWire(frame.track);
      if (track === null) return error("invalid_track", "Track must include videoId");
      const isPlaying = typeof frame.isPlaying === "boolean" ? frame.isPlaying : true;
      const queueIndex = asNumber(frame.queueIndex);
      setTrack(
        playback,
        member.memberId,
        member.displayName,
        track,
        position ?? 0,
        isPlaying,
        queueIndex === null ? null : Math.trunc(queueIndex),
        nowMs,
        config,
      );
      return { ok: true, detail: activityDetail(action, frame), effects: [] };
    }

    case "setQueue": {
      const items = Array.isArray(frame.queue) ? frame.queue : [];
      const tracks = items
        .map((item) => trackFromWire(item))
        .filter((track): track is NonNullable<typeof track> => track !== null);
      const queueIndex = asNumber(frame.queueIndex);
      setQueue(playback, tracks, queueIndex === null ? -1 : Math.trunc(queueIndex), config);
      touchQueue(playback, member.memberId, nowMs);
      return { ok: true, detail: activityDetail(action, frame), effects: [] };
    }

    case "queueAdd": {
      const tracks = [];
      const single = trackFromWire(frame.track);
      if (single !== null) {
        tracks.push(single);
      } else if (Array.isArray(frame.tracks)) {
        for (const item of frame.tracks) {
          const track = trackFromWire(item);
          if (track !== null) tracks.push(track);
        }
      }
      const playNext = frame.playNext === true;
      const result = addUpcoming(playback, tracks, playNext, config);
      if (!result.ok) {
        if (result.error === "queue_full") {
          return error(
            "queue_full",
            `Queue is full (maximum ${config.max_upcoming} upcoming songs).`,
          );
        }
        return error(result.error, "Could not add track to queue.");
      }
      // A batch that was entirely deduplicated leaves queueSeq untouched.
      if (result.changed) touchQueue(playback, member.memberId, nowMs);
      return { ok: true, detail: activityDetail(action, frame), effects: [] };
    }

    case "queueRemove": {
      let videoId = typeof frame.videoId === "string" ? frame.videoId : "";
      if (videoId === "") {
        const index = asNumber(frame.index);
        if (index !== null) {
          const i = Math.trunc(index);
          if (i >= 0 && i < playback.queue.length) videoId = playback.queue[i].videoId;
        }
      }
      if (videoId === "") {
        return error("missing_track", "queueRemove requires videoId or index");
      }
      if (!removeUpcoming(playback, videoId)) {
        return error("not_found", "Track is not in the upcoming queue");
      }
      touchQueue(playback, member.memberId, nowMs);
      return { ok: true, detail: activityDetail(action, frame), effects: [] };
    }

    case "queueClear":
      if (!clearUpcoming(playback)) {
        return error("no_upcoming", "No upcoming tracks to clear");
      }
      touchQueue(playback, member.memberId, nowMs);
      return { ok: true, detail: activityDetail(action, frame), effects: [] };

    case "queueMove": {
      const from = asNumber(frame.fromIndex);
      const to = asNumber(frame.toIndex);
      if (from === null || to === null) {
        return error("missing_indices", "queueMove requires fromIndex and toIndex");
      }
      const videoId = typeof frame.videoId === "string" ? frame.videoId : "";
      const moved = moveUpcoming(playback, Math.trunc(from), Math.trunc(to), videoId);
      if (moved === "invalid") {
        return error("invalid_move", "Invalid queue move indices");
      }
      if (moved === "moved") touchQueue(playback, member.memberId, nowMs);
      return { ok: true, detail: activityDetail(action, frame), effects: [] };
    }

    case "next":
      if (!step(playback, member.memberId, member.displayName, 1, nowMs, config)) {
        return error("end_of_queue", "Already at the end of the queue.");
      }
      return { ok: true, detail: activityDetail(action, frame), effects: [] };

    case "previous":
      if (!step(playback, member.memberId, member.displayName, -1, nowMs, config)) {
        return error("start_of_queue", "Already at the beginning of the queue.");
      }
      return { ok: true, detail: activityDetail(action, frame), effects: [] };

    case "setMaxMembers": {
      if (!member.isHost) {
        return error("host_only", "Only the host can change the party size.");
      }
      const value = asNumber(frame.maxMembers);
      if (value === null) {
        return error("invalid_capacity", "Choose a party size between 2 and 10.");
      }
      const maxMembers = Math.trunc(value);
      if (maxMembers < 2 || maxMembers > 10) {
        return error("invalid_capacity", "Party size must be between 2 and 10.");
      }
      if (maxMembers < party.members.length) {
        return error(
          "party_too_small",
          "Party size cannot be smaller than the current member count.",
        );
      }
      party.maxMembers = maxMembers;
      return { ok: true, detail: activityDetail(action, frame), effects: [] };
    }

    case "setAutoplay": {
      if (typeof frame.enabled !== "boolean") {
        return error("invalid_autoplay", "AutoPlay must be enabled or disabled.");
      }
      setAutoplay(playback, member.memberId, frame.enabled, nowMs);
      return { ok: true, detail: activityDetail(action, frame), effects: [] };
    }

    case "setHostOnlyControl": {
      if (!member.isHost) {
        return error("host_only", "Only the host can change who controls the music.");
      }
      if (typeof frame.enabled !== "boolean") {
        return error("invalid_control_policy", "Host-only control must be enabled or disabled.");
      }
      if (party.hostOnlyControl !== frame.enabled) {
        party.hostOnlyControl = frame.enabled;
      }
      return { ok: true, detail: activityDetail(action, frame), effects: [] };
    }

    case "kick": {
      if (!member.isHost) {
        return error("host_only", "Only the host can remove listeners.");
      }
      const targetId = typeof frame.memberId === "string" ? frame.memberId : "";
      if (targetId === "" || targetId === member.memberId) {
        return error("invalid_member", "Choose another listener to remove.");
      }
      if (party.members.every((m) => m.memberId !== targetId)) {
        return error("not_found", "That listener is no longer in this party.");
      }
      const effects = ctx.kickMember(targetId);
      return { ok: true, detail: activityDetail(action, frame), effects };
    }

    default:
      return error("unknown_action", `Unknown control action '${action}'`);
  }
}

