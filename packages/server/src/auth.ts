import { timingSafeEqual } from "node:crypto";
import { parseActor, type Actor } from "@gix3/core";

export const ACTOR_HEADER = "x-gix3-actor";
/** MCP 请求没带 actor 头时记作的身份（见决策 W0-D5） */
export const MCP_FALLBACK_ACTOR: Actor = { kind: "agent", id: "anonymous" };

export function bearer(h: string | string[] | undefined): string | null {
  const v = Array.isArray(h) ? h[0] : h;
  const m = v ? /^Bearer\s+(.+)$/i.exec(v.trim()) : null;
  return m ? m[1]!.trim() : null;
}

export function tokenOk(expected: string, got: string | null): boolean {
  if (!got || !expected) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function actorFromHeaders(h: Record<string, string | string[] | undefined>): Actor | null {
  const v = h[ACTOR_HEADER];
  return parseActor(Array.isArray(v) ? v[0] : v);
}
