const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** Server-stamped sender ids and nonces are combined into one message id. */
export function messageId(senderMemberId: string, nonce: string): string {
  if (senderMemberId.length === 0) throw new Error("sender member id must not be empty");
  if (!BASE64URL.test(nonce)) throw new Error("nonce must be unpadded base64url");
  return `${senderMemberId}.${nonce}`;
}

/**
 * Split a message id into its sender and nonce parts. The last dot is the
 * separator because base64url never contains a dot. Returns null when the id
 * has no dot or either part is empty or invalid.
 */
export function parseMessageId(id: string): { senderMemberId: string; nonce: string } | null {
  if (typeof id !== "string") return null;
  const dot = id.lastIndexOf(".");
  if (dot <= 0 || dot === id.length - 1) return null;
  const senderMemberId = id.slice(0, dot);
  const nonce = id.slice(dot + 1);
  if (!BASE64URL.test(nonce)) return null;
  return { senderMemberId, nonce };
}

export function isValidMessageId(id: string): boolean {
  return parseMessageId(id) !== null;
}
