import type { MemberState, PartyState, PlaybackState, Track } from "./types.js";
import { trackToWire } from "./util.js";

export function memberView(member: MemberState): Record<string, unknown> {
  return {
    memberId: member.memberId,
    userId: member.userId,
    displayName: member.displayName,
    avatarUrl: member.avatarUrl,
    isHost: member.isHost,
    connected: member.connected,
    joinedAtMs: member.joinedAtMs,
    lastSeenMs: member.lastSeenMs,
  };
}

/** Position while playing, capped at a known positive duration. */
export function positionAt(playback: PlaybackState, serverMs: number): number {
  if (!playback.isPlaying) return playback.positionMs;
  let elapsed = serverMs - playback.anchorMs;
  if (elapsed < 0) elapsed = 0;
  let position = playback.positionMs + elapsed;
  const duration = playback.track?.durationMs;
  if (duration !== undefined && duration > 0 && position > duration) {
    position = duration;
  }
  return position;
}

export function playbackView(
  playback: PlaybackState,
  serverMs: number,
): Record<string, unknown> {
  return {
    seq: playback.seq,
    track: playback.track ? trackToWire(playback.track) : null,
    queueSeq: playback.queueSeq,
    queueIndex: playback.queueIndex,
    queueLength: playback.queue.length,
    isPlaying: playback.isPlaying,
    positionMs: playback.positionMs,
    anchorMs: playback.anchorMs,
    effectivePositionMs: positionAt(playback, serverMs),
    updatedBy: playback.updatedBy,
    startedBy: playback.startedBy,
    startedByName: playback.startedByName,
    autoplayEnabled: playback.autoplayEnabled,
    updatedAtMs: playback.updatedAtMs,
  };
}

export function queueView(playback: PlaybackState): Record<string, unknown> {
  return {
    seq: playback.queueSeq,
    index: playback.queueIndex,
    items: playback.queue.map(trackToWire),
  };
}

/** Members in joined order. Ties keep insertion order (stable sort). */
export function joinedOrder(members: MemberState[]): MemberState[] {
  return [...members].sort((a, b) => a.joinedAtMs - b.joinedAtMs);
}

export function partySnapshot(
  party: PartyState,
  serverMs: number,
): Record<string, unknown> {
  return {
    code: party.code,
    createdAtMs: party.createdAtMs,
    maxMembers: party.maxMembers,
    hostOnlyControl: party.hostOnlyControl,
    members: joinedOrder(party.members).map(memberView),
    playback: playbackView(party.playback, serverMs),
    queue: queueView(party.playback),
    serverMs,
  };
}

export function welcomeFrame(
  member: MemberState,
  party: PartyState,
  serverMs: number,
  chatEnabled = false,
  e2eeEnabled = false,
): Record<string, unknown> {
  const frame: Record<string, unknown> = {
    type: "welcome",
    you: memberView(member),
    party: partySnapshot(party, serverMs),
    serverMs,
  };
  // Additive: the reference frame has no features key at all.
  if (chatEnabled) frame.features = e2eeEnabled ? ["chat", "chat-e2ee"] : ["chat"];
  return frame;
}

export function stateFrame(
  party: PartyState,
  serverMs: number,
  effectiveAtMs: number,
): Record<string, unknown> {
  return {
    type: "state",
    playback: playbackView(party.playback, effectiveAtMs),
    serverMs,
  };
}

export function queueFrame(
  party: PartyState,
  serverMs: number,
): Record<string, unknown> {
  return { type: "queue", queue: queueView(party.playback), serverMs };
}

export function membersFrame(
  party: PartyState,
  serverMs: number,
): Record<string, unknown> {
  return {
    type: "members",
    members: joinedOrder(party.members).map(memberView),
    maxMembers: party.maxMembers,
    hostOnlyControl: party.hostOnlyControl,
    serverMs,
  };
}

export function errorFrame(code: string, message: string): Record<string, unknown> {
  return { type: "error", error: code, message };
}

export function byeFrame(reason: string, message?: string): Record<string, unknown> {
  const frame: Record<string, unknown> = { type: "bye", reason };
  if (message !== undefined) frame.message = message;
  return frame;
}

export function activityFrame(
  member: MemberState,
  action: string,
  detail: string,
  atMs: number,
): Record<string, unknown> {
  return {
    type: "activity",
    action,
    by: member.displayName,
    detail,
    atMs,
  };
}

export function totalConnected(party: PartyState): number {
  return party.members.filter((member) => member.connected).length;
}

export function trackLabel(track: Track | null | undefined): string {
  return track ? track.title : "";
}
