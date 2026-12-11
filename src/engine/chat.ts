import type { MemberState, PartyState } from "./types.js";
import type { Runtime } from "./runtime.js";
import { errorFrame } from "./views.js";

const CONTROL_CHARS = /[\u0000-\u0009\u000B-\u001F\u007F]/g;

/** Trim, then drop control characters except newline. */
export function cleanChatText(text: string): string {
  return text.replace(/^\s+|\s+$/g, "").replace(CONTROL_CHARS, "");
}

function codePoints(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function reject(rt: Runtime, connId: string, error: string, message: string): void {
  rt.send(connId, errorFrame(error, message));
}

/**
 * Handle one chat frame for a connected member. Nothing is stored: the cleaned
 * text goes to the party once and only the send times stay on the member.
 */
export function handleChat(
  rt: Runtime,
  party: PartyState,
  member: MemberState,
  connId: string,
  frame: Record<string, unknown>,
): void {
  const now = rt.now();
  const text = typeof frame.text === "string" ? frame.text : "";
  const cleaned = cleanChatText(text);
  if (cleaned === "") {
    reject(rt, connId, "chat_empty", "Message is empty.");
    return;
  }
  if (codePoints(cleaned) > rt.config.chat_max_length) {
    reject(rt, connId, "chat_too_long", "Message is too long.");
    return;
  }
  if (!Array.isArray(member.chatSends)) member.chatSends = [];
  const windowMs = rt.config.chat_rate_window_ms;
  member.chatSends = member.chatSends.filter((sentMs) => now - sentMs < windowMs);
  if (member.chatSends.length >= rt.config.chat_rate_count) {
    reject(rt, connId, "chat_rate_limited", "Too many chat messages at once.");
    return;
  }
  member.chatSends.push(now);
  rt.broadcast(party, {
    type: "chat",
    memberId: member.memberId,
    displayName: member.displayName,
    text: cleaned,
    atMs: now,
  });
}
