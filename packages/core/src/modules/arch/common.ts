import type { CoreConfig } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import type { Actor } from "../../domain/actor.ts";
import { GixError } from "../../tools/result.ts";

/**
 * 架构台 ↔ GIX 传输层的共用约定（55 号 §0）：请求与回执都带 schemaVersion（只认 1，别的 400 并写明支持哪些）；
 * 带 request_id 的请求同一键只建一次，再来返回原回执并标 duplicate。
 */

export const ARCH_SCHEMA_VERSIONS = [1] as const;

/** 不支持的版本：错误码 unsupported_version（HTTP 400），消息里写明支持哪些版本 */
export function checkSchemaVersion(v: unknown): void {
  if (typeof v !== "number" || !(ARCH_SCHEMA_VERSIONS as readonly number[]).includes(v))
    throw new GixError(
      "unsupported_version",
      `不支持的 schemaVersion：${v === undefined ? "（没给）" : JSON.stringify(v)}；GIX 支持 ${ARCH_SCHEMA_VERSIONS.join("、")}`,
      `请求带 schemaVersion: ${ARCH_SCHEMA_VERSIONS[ARCH_SCHEMA_VERSIONS.length - 1]}`,
      { supported: [...ARCH_SCHEMA_VERSIONS] },
    );
}

/** 架构台经 HTTP 调用、没带 x-gix3-actor 时记作的身份（智能体身份：线索记录人、卡的发起方） */
export const ARCH_DESK_ACTOR: Actor = { kind: "agent", id: "arch-desk" };

export const uiBase = (cfg: Pick<CoreConfig, "publicUrl">) => `${cfg.publicUrl.replace(/\/$/, "")}/ui/#`;
/** 说明书卡在「等你」里的地址（界面条目 id = ar-<卡号>） */
export const archCardUrl = (cfg: Pick<CoreConfig, "publicUrl">, code: string) => `${uiBase(cfg)}/waiting/ar-${code}`;

/** 架构台项目 ID → GIX 项目 key（archDesk.projects 反查）；没配时同名 */
export function gixKeyOfArchProject(cfg: Pick<CoreConfig, "archDesk">, archProject: string): string[] {
  const m = cfg.archDesk?.projects ?? {};
  const keys = Object.entries(m).filter(([, v]) => v === archProject).map(([k]) => k);
  return keys.length ? keys : [archProject];
}

export interface ArchRequestRow {
  id: string;
  project_id: string;
  kind: "decision" | "lead";
  request_id: string;
  arch_project: string | null;
  body: Record<string, unknown>;
  card_id: string | null;
  lead_id: string | null;
  exec_status: "none" | "queued" | "running" | "done" | "failed";
  exec: Record<string, unknown> | null;
  created_by: string;
  created_at: string | Date;
  updated_at: string | Date;
}

export async function archRequestOf(q: Queryable, kind: "decision" | "lead", requestId: string): Promise<ArchRequestRow | null> {
  const r = await q.query<ArchRequestRow>("select * from arch_request where kind = $1 and request_id = $2", [kind, requestId]);
  return r.rows[0] ?? null;
}

/** pg 唯一约束冲突（同一 request_id 并发进来）：调用方重读一次按 duplicate 返回 */
export const isUniqueViolation = (e: unknown) => (e as { code?: unknown })?.code === "23505";

export const iso = (x: unknown) => (x instanceof Date ? x.toISOString() : x == null ? null : new Date(String(x)).toISOString());
