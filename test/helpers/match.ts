export interface AliasInfo {
  token?: string;
  memberId?: string;
}

export interface MatchContext {
  code?: string;
  aliases: Record<string, AliasInfo>;
}

const TOKEN = /^[0-9a-f]{48}$/;
const MEMBER_ID = /^[0-9a-f]{16}$/;
const CODE = /^[0-9A-Z]{6}$/;

/** Resolve a marker in a request field. Unknown markers are left alone. */
export function resolveValue(value: unknown, ctx: MatchContext): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveValue(item, ctx));
  if (value === null || typeof value !== "object") {
    if (typeof value !== "string") return value;
    let out = value;
    if (ctx.code !== undefined) out = out.replaceAll("<code>", ctx.code);
    out = out.replace(/<token:([A-Za-z0-9_]+)>/g, (whole, name: string) => {
      const known = ctx.aliases[name]?.token;
      return known !== undefined ? known : whole;
    });
    out = out.replace(/<member-id:([A-Za-z0-9_]+)>/g, (whole, name: string) => {
      const known = ctx.aliases[name]?.memberId;
      return known !== undefined ? known : whole;
    });
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = resolveValue(item, ctx);
  }
  return out;
}

/**
 * Subset match: objects may omit keys, arrays must be equal in full and in
 * order, and the wildcard markers from the vectors README are honoured.
 */
export function matches(actual: unknown, expected: unknown, ctx: MatchContext): boolean {
  if (typeof expected === "string") {
    switch (expected) {
      case "<any>":
        return true;
      case "<string>":
        return typeof actual === "string";
      case "<int>":
        return typeof actual === "number" && Number.isInteger(actual);
      case "<token>":
        return typeof actual === "string" && TOKEN.test(actual);
      case "<member-id>":
        return typeof actual === "string" && MEMBER_ID.test(actual);
      case "<code>":
        return typeof actual === "string" && CODE.test(actual) && (ctx.code === undefined || actual === ctx.code);
      default:
        break;
    }
    const token = /^<token:([A-Za-z0-9_]+)>$/.exec(expected);
    if (token !== null) {
      const known = ctx.aliases[token[1]]?.token;
      return known !== undefined && actual === known;
    }
    const member = /^<member-id:([A-Za-z0-9_]+)>$/.exec(expected);
    if (member !== null) {
      const known = ctx.aliases[member[1]]?.memberId;
      return known !== undefined && actual === known;
    }
    return actual === expected;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((item, i) => matches(actual[i], item, ctx));
  }
  if (expected !== null && typeof expected === "object") {
    if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return false;
    const record = actual as Record<string, unknown>;
    return Object.entries(expected as Record<string, unknown>).every(([key, item]) => {
      // "<absent>" asserts that the key is not present at all.
      if (item === "<absent>") return !(key in record);
      if (!(key in record)) return false;
      return matches(record[key], item, ctx);
    });
  }
  return actual === expected;
}

export function describeMismatch(actual: unknown, expected: unknown): string {
  return `expected ${JSON.stringify(expected)}\n     got ${JSON.stringify(actual)}`;
}
