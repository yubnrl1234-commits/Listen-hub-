import type { EngineConfig, MemberState, PartyState } from "./types.js";
import { newMemberId, newToken } from "./util.js";
import type { RandomFn } from "./util.js";

export function newParty(
  code: string,
  maxMembers: number,
  nowMs: number,
  heartbeatMs: number,
): PartyState {
  return {
    code,
    createdAtMs: nowMs,
    maxMembers,
    hostOnlyControl: false,
    members: [],
    playback: {
      seq: 0,
      track: null,
      queueSeq: 0,
      queueIndex: -1,
      isPlaying: false,
      positionMs: 0,
      anchorMs: nowMs,
      updatedBy: null,
      updatedAtMs: nowMs,
      startedBy: null,
      startedByName: null,
      autoplayEnabled: false,
      queue: [],
    },
    emptySinceMs: nowMs,
    nextBeatMs: nowMs + heartbeatMs,
  };
}

export function findMember(party: PartyState, memberId: string): MemberState | undefined {
  return party.members.find((member) => member.memberId === memberId);
}

export interface Identity {
  userId: string;
  deviceId: string;
  displayName: string;
  avatarUrl: string | null;
}

export type JoinResult =
  | { ok: true; member: MemberState }
  | { ok: false; status: number; error: string; message: string };

export function joinParty(
  party: PartyState,
  identity: Identity,
  rejoinToken: string,
  nowMs: number,
  random: RandomFn,
  config: EngineConfig,
): JoinResult {
  const existing = party.members.find((member) => member.deviceId === identity.deviceId);
  if (existing) {
    if (existing.token !== rejoinToken) {
      return {
        ok: false,
        status: 401,
        error: "rejoin_denied",
        message:
          "This device is already in that party. Rejoin from the app it was joined from.",
      };
    }
    existing.displayName = identity.displayName;
    existing.avatarUrl = identity.avatarUrl;
    existing.userId = identity.userId;
    existing.lastSeenMs = nowMs;
    return { ok: true, member: existing };
  }

  if (party.members.length >= party.maxMembers) {
    return {
      ok: false,
      status: 409,
      error: "party_full",
      message: `This party is full (${party.maxMembers} devices).`,
    };
  }

  const member: MemberState = {
    memberId: newMemberId(random),
    userId: identity.userId,
    deviceId: identity.deviceId,
    displayName: identity.displayName,
    avatarUrl: identity.avatarUrl,
    token: newToken(random),
    isHost: party.members.length === 0,
    connected: false,
    joinedAtMs: nowMs,
    lastSeenMs: nowMs,
    controlBudget: config.control_rate_per_second,
    controlBudgetAtMs: nowMs,
    frameBudget: config.frame_rate_per_second,
    frameBudgetAtMs: nowMs,
    chatSends: [],
  };
  party.members.push(member);
  refreshEmptiness(party, nowMs);
  return { ok: true, member };
}

/**
 * Promote the member present the longest: earliest joinedAtMs, ties broken by
 * member id. A deliberate divergence from the reference's hash-map order.
 */
export function promoteHost(party: PartyState): MemberState | null {
  let best: MemberState | null = null;
  for (const member of party.members) {
    if (member.isHost) continue;
    if (
      best === null ||
      member.joinedAtMs < best.joinedAtMs ||
      (member.joinedAtMs === best.joinedAtMs && member.memberId < best.memberId)
    ) {
      best = member;
    }
  }
  if (best !== null) best.isHost = true;
  return best;
}

export function removeMember(
  party: PartyState,
  memberId: string,
  nowMs: number,
): MemberState | null {
  const index = party.members.findIndex((member) => member.memberId === memberId);
  if (index === -1) return null;
  const [removed] = party.members.splice(index, 1);
  if (removed.isHost) promoteHost(party);
  refreshEmptiness(party, nowMs);
  return removed;
}

export function markConnected(
  party: PartyState,
  member: MemberState,
  connected: boolean,
  nowMs: number,
): void {
  member.connected = connected;
  member.lastSeenMs = nowMs;
  refreshEmptiness(party, nowMs);
}

export function refreshEmptiness(party: PartyState, nowMs: number): void {
  const anyConnected = party.members.some((member) => member.connected);
  if (anyConnected) {
    party.emptySinceMs = null;
  } else if (party.emptySinceMs === null) {
    party.emptySinceMs = nowMs;
  }
}

function refill(
  budget: number,
  atMs: number,
  nowMs: number,
  ratePerSecond: number,
): number {
  let elapsedS = (nowMs - atMs) / 1000;
  if (elapsedS < 0) elapsedS = 0;
  let next = budget + elapsedS * ratePerSecond;
  if (next > ratePerSecond) next = ratePerSecond;
  return next;
}

export function spendFrameBudget(
  member: MemberState,
  nowMs: number,
  config: EngineConfig,
): boolean {
  const rate = config.frame_rate_per_second;
  member.frameBudget = refill(member.frameBudget, member.frameBudgetAtMs, nowMs, rate);
  member.frameBudgetAtMs = nowMs;
  if (member.frameBudget < 1) return false;
  member.frameBudget -= 1;
  return true;
}

export function spendControlBudget(
  member: MemberState,
  nowMs: number,
  config: EngineConfig,
): boolean {
  const rate = config.control_rate_per_second;
  member.controlBudget = refill(
    member.controlBudget,
    member.controlBudgetAtMs,
    nowMs,
    rate,
  );
  member.controlBudgetAtMs = nowMs;
  if (member.controlBudget < 1) return false;
  member.controlBudget -= 1;
  return true;
}

export function expiredMembers(party: PartyState, nowMs: number, config: EngineConfig): MemberState[] {
  return party.members.filter(
    (member) => !member.connected && nowMs - member.lastSeenMs > config.disconnect_grace_ms,
  );
}

export function isExpired(party: PartyState, nowMs: number, config: EngineConfig): boolean {
  if (nowMs - party.createdAtMs > config.party_max_age_ms) return true;
  if (party.emptySinceMs !== null && nowMs - party.emptySinceMs > config.empty_party_ttl_ms) {
    return true;
  }
  return false;
}
