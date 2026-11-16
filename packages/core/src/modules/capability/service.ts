import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { GixError } from "../../tools/result.ts";
import { runWrite, type WriteScope } from "../../write/run-write.ts";
import type { Actor } from "../../domain/actor.ts";

/**
 * 能力目录（K2，X10；拍板 6）：项目登记可用的验证能力（CI / Remote / 本机冒烟 / 人工），
 * 每条一份「怎么用」指南。指南正文由能力提供方维护（本机 md 路径或 URL），GIX 只登记、读取缓存（正文 + 哈希 + 取到时间）、按项目下发。
 * 不放编码规范、项目约定、团队经验（D7，留在工程的 CLAUDE.md 和 skill）。
 */

export const CAPABILITY_KINDS = ["ci", "remote", "local_smoke", "human"] as const;
export type CapabilityKind = (typeof CAPABILITY_KINDS)[number];
export const KIND_LABEL: Record<CapabilityKind, string> = { ci: "CI 自动测试", remote: "Remote 真机", local_smoke: "本机冒烟", human: "人工" };

/** URL 指南缓存多久再取（本机文件每次都读，便宜且能马上看到提供方的改动） */
export const URL_TTL_MS = 6 * 3600 * 1000;
const FETCH_TIMEOUT_MS = 8000;
const MAX_BODY = 200_000;

export interface CapabilityRow {
  id: string;
  project_id: string;
  kind: CapabilityKind;
  name: string;
  summary: string;
  guide_source: string;
  guide_body: string | null;
  guide_sha256: string | null;
  guide_fetched_at: string | null;
  guide_error: string | null;
  updated_at: string;
}

const isUrl = (s: string) => /^https?:\/\//i.test(s);
const expand = (p: string) => (p === "~" || p.startsWith("~/") ? path.join(homedir(), p.slice(1)) : p);

export function checkSource(src: string) {
  if (isUrl(src)) return;
  if (!path.isAbsolute(expand(src))) throw new GixError("bad_input", `指南来源要写本机绝对路径或 http(s) 链接：${src}`, "如 /Users/me/repo/capabilities/remote.md 或 https://…/remote.md");
}

/** 读指南正文：本机文件 / URL（带超时）。失败抛普通 Error，由调用方记进 guide_error */
export async function fetchGuide(src: string): Promise<string> {
  let body: string;
  if (isUrl(src)) {
    const res = await fetch(src, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: "text/markdown, text/plain, */*" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.text();
  } else body = await readFile(expand(src), "utf8");
  if (body.length > MAX_BODY) body = `${body.slice(0, MAX_BODY)}\n\n（GIX：正文超过 ${MAX_BODY} 字，后面截掉了；全文看来源）`;
  return body;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** 取一次指南并写回缓存；取不到保留旧正文、只记错误 */
async function refreshRow(w: WriteScope, deps: ServiceDeps, row: CapabilityRow): Promise<CapabilityRow> {
  const now = deps.now().toISOString();
  let r;
  try {
    const body = await fetchGuide(row.guide_source);
    const h = sha(body);
    r = await w.tx.query(
      "update capability set guide_body = $2, guide_sha256 = $3, guide_fetched_at = $4, guide_error = null, updated_at = $4 where id = $1 returning *",
      [row.id, body, h, now],
    );
    if (h !== row.guide_sha256)
      w.emit({ action: "capability.guide", projectId: row.project_id, subjectType: "capability", subjectId: row.id, payload: { name: row.name, sha256: h, previous: row.guide_sha256 } });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    r = await w.tx.query("update capability set guide_error = $2, updated_at = $3 where id = $1 returning *", [row.id, msg.slice(0, 500), now]);
    w.emit({ action: "capability.guide_failed", projectId: row.project_id, subjectType: "capability", subjectId: row.id, payload: { name: row.name, error: msg.slice(0, 200) } });
  }
  return r.rows[0] as CapabilityRow;
}

export async function upsertCapability(
  w: WriteScope,
  deps: ServiceDeps,
  projectId: string,
  i: { kind: CapabilityKind; name: string; summary: string; guide_source: string },
): Promise<{ row: CapabilityRow; created: boolean }> {
  checkSource(i.guide_source);
  const cur = (await w.tx.query("select * from capability where project_id = $1 and name = $2", [projectId, i.name])).rows[0] as CapabilityRow | undefined;
  const now = deps.now().toISOString();
  const r = await w.tx.query(
    `insert into capability(project_id, kind, name, summary, guide_source, created_by, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$7)
     on conflict (project_id, name) do update set kind = excluded.kind, summary = excluded.summary, guide_source = excluded.guide_source, updated_at = excluded.updated_at
     returning *`,
    [projectId, i.kind, i.name, i.summary, i.guide_source, `${w.actor.kind}:${w.actor.id}`, now],
  );
  w.emit({ action: "capability.upsert", projectId, subjectType: "capability", subjectId: r.rows[0].id, payload: { kind: i.kind, name: i.name, guide_source: i.guide_source, created: !cur } });
  const row = await refreshRow(w, deps, r.rows[0] as CapabilityRow);
  return { row, created: !cur };
}

export async function removeCapability(w: WriteScope, projectId: string, name: string) {
  const r = await w.tx.query("delete from capability where project_id = $1 and name = $2 returning id", [projectId, name]);
  if (!r.rows[0]) throw new GixError("not_found", `没有能力 ${name}`, "gix3 capability list <项目> 看已登记的");
  w.emit({ action: "capability.remove", projectId, subjectType: "capability", subjectId: r.rows[0].id, payload: { name } });
}

export async function listRows(q: Queryable, projectId: string, f: { kind?: string; name?: string } = {}): Promise<CapabilityRow[]> {
  const r = await q.query(
    "select * from capability where project_id = $1 and ($2::text is null or kind = $2) and ($3::text is null or name = $3) order by array_position(array['ci','remote','local_smoke','human'], kind), name",
    [projectId, f.kind ?? null, f.name ?? null],
  );
  return r.rows as CapabilityRow[];
}

const due = (row: CapabilityRow, now: Date, force: boolean) =>
  force || !row.guide_fetched_at || !isUrl(row.guide_source) || now.getTime() - Date.parse(row.guide_fetched_at) >= URL_TTL_MS;

/** 刷新缓存：本机文件每次读；URL 过 6 小时再取（force 一律重取）。正文没变不写库 */
export async function refreshRows(deps: ServiceDeps, actor: Actor, rows: CapabilityRow[], force = false): Promise<CapabilityRow[]> {
  const out: CapabilityRow[] = [];
  for (const row of rows) {
    if (!due(row, deps.now(), force)) {
      out.push(row);
      continue;
    }
    // 本机文件且正文没变：不写库
    if (!force && !isUrl(row.guide_source) && row.guide_sha256) {
      try {
        const body = await fetchGuide(row.guide_source);
        if (sha(body) === row.guide_sha256 && !row.guide_error) {
          out.push(row);
          continue;
        }
      } catch {
        /* 交给 refreshRow 记错误 */
      }
    }
    out.push(await runWrite(deps.db, actor, { action: "capability.refresh", projectId: row.project_id }, (w) => refreshRow(w, deps, row)));
  }
  return out;
}

export const howToGet = (projectKey: string, name: string) => `capabilities({ project: "${projectKey}", name: "${name}" }) 取全文`;

export const capabilityView = (projectKey: string, r: CapabilityRow, withBody: boolean) => ({
  kind: r.kind,
  kind_label: KIND_LABEL[r.kind],
  name: r.name,
  summary: r.summary,
  guide: {
    source: r.guide_source,
    sha256: r.guide_sha256,
    fetched_at: r.guide_fetched_at,
    error: r.guide_error,
    /** 最近一次取失败、给的是旧缓存 */
    stale: !!r.guide_error && !!r.guide_body,
    ...(withBody ? { body: r.guide_body } : { how: howToGet(projectKey, r.name) }),
  },
});

/** 任务包里的能力摘要（只用缓存，不现取）：名称 + 一句话 + 怎么取全文 */
export async function capabilitySummaries(q: Queryable, projectId: string, projectKey: string) {
  return (await listRows(q, projectId)).map((r) => ({ kind: r.kind, kind_label: KIND_LABEL[r.kind], name: r.name, summary: r.summary, how: howToGet(projectKey, r.name) }));
}
