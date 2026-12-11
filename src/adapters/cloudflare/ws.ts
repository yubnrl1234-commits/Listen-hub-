// Handshake helpers. The token arrives either in the Authorization header or
// in the token-carrier subprotocol; the server never echoes the token.

const TOKEN_PREFIX = "bitchord.token.";

export function offeredProtocols(headers: Headers): string[] {
  return (headers.get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value !== "");
}

export function tokenOf(headers: Headers, protocols: string[]): string {
  const auth = headers.get("authorization") ?? "";
  const space = auth.indexOf(" ");
  if (space !== -1 && auth.slice(0, space).toLowerCase() === "bearer") {
    const token = auth.slice(space + 1).trim();
    if (token !== "") return token;
  }
  for (const protocol of protocols) {
    if (protocol.startsWith(TOKEN_PREFIX)) return protocol.slice(TOKEN_PREFIX.length);
  }
  return "";
}
