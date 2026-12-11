// Route parsing shared by the adapters. The engine routes a request itself;
// an adapter needs this only to decide where a request must go.

const WS_PARTY_PATH = /^\/ws\/parties\/([^/]+)$/;
const PARTY_ACTION = /^\/api\/parties\/([^/]+)\/(join|preview|leave)$/;
const PARTY_PATH = /^\/api\/parties\/([^/]+)$/;

/** Decode a path segment, or return it unchanged when it is malformed. */
function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The party code of a WebSocket upgrade path, or null. */
export function parseWebSocketPath(pathname: string): string | null {
  const match = WS_PARTY_PATH.exec(pathname);
  return match === null ? null : decode(match[1]);
}

export type RestRoute =
  | { kind: "create" }
  | { kind: "join"; code: string }
  | { kind: "preview"; code: string }
  | { kind: "leave"; code: string }
  | { kind: "party"; code: string }
  | { kind: "other" };

/** Match one REST request. `other` covers every path no adapter serves. */
export function parseRestRoute(method: string, pathname: string): RestRoute {
  const verb = method.toUpperCase();
  if (verb === "POST" && pathname === "/api/parties") return { kind: "create" };
  const action = PARTY_ACTION.exec(pathname);
  if (action !== null) {
    const code = decode(action[1]);
    if (action[2] === "join" && verb === "POST") return { kind: "join", code };
    if (action[2] === "preview" && verb === "GET") return { kind: "preview", code };
    if (action[2] === "leave" && verb === "POST") return { kind: "leave", code };
    return { kind: "other" };
  }
  const party = PARTY_PATH.exec(pathname);
  if (party !== null && verb === "GET") return { kind: "party", code: decode(party[1]) };
  return { kind: "other" };
}
