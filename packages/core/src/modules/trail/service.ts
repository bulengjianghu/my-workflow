import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { costByModel, costOf, type TokenUse } from "./pricing.ts";

/**
 * 执行记录（K2，X6）：一会话一行（exec_trail.unique(session_id, executor)），hook 每次上报的是整段会话的累计值，覆盖旧值。
 * 会话 → 任务：task_claim 时登记的 trail_session；没登记过再看执行段的 session_id / actor。都找不到 = 和 GIX 任务无关的会话，不存。
 * 只存摘要 + 本机路径（拍板 2）；只展示、只统计，不参与判定。
 */

export interface TrailInput {
  session_id: string;
  task_id?: string | null;
  executor: string;
  model?: string | null;
  models?: Record<string, TokenUse> | null;
  started_at?: string | null;
  ended_at?: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_cny?: number | null;
  transcript_path?: string | null;
  summary?: string | null;
  source: "hook" | "manual";
  detail?: Record<string, unknown> | null;
}

/** task_claim 时登记：这个会话在做这个任务（同一会话再领别的任务就记新的一条，按登记时间取最新） */
export async function registerSession(w: WriteScope, sessionId: string, taskId: string, roundId: string | null, at: string) {
  await w.tx.query(
    `insert into trail_session(session_id, task_id, round_id, registered_at) values ($1,$2,$3,$4)
     on conflict (session_id, task_id) do update set round_id = excluded.round_id, registered_at = excluded.registered_at`,
    [sessionId, taskId, roundId, at],
  );
}

/** 会话 → 任务 / 执行段 */
export async function sessionTask(q: Queryable, sessionId: string): Promise<{ task_id: string; round_id: string | null } | null> {
  const m = await q.query<{ task_id: string; round_id: string | null }>(
    "select task_id, round_id from trail_session where session_id = $1 order by registered_at desc limit 1",
    [sessionId],
  );
  if (m.rows[0]) return m.rows[0];
  const r = await q.query<{ task_id: string; id: string }>(
    "select task_id, id from round where task_id is not null and (session_id = $1 or actor = $2) order by claimed_at desc limit 1",
    [sessionId, `agent:${sessionId}`],
  );
  return r.rows[0] ? { task_id: r.rows[0].task_id, round_id: r.rows[0].id } : null;
}

const sumModels = (models: Record<string, TokenUse>): TokenUse => {
  const t: TokenUse = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
  for (const u of Object.values(models)) {
    t.input_tokens += u.input_tokens;
    t.output_tokens += u.output_tokens;
    t.cache_read_tokens += u.cache_read_tokens;
    t.cache_write_tokens += u.cache_write_tokens;
  }
  return t;
};

/** 主模型：输出 token 最多的那个 */
const mainModel = (models: Record<string, TokenUse>): string | null =>
  Object.entries(models).sort((a, b) => b[1].output_tokens - a[1].output_tokens)[0]?.[0] ?? null;

export async function reportTrail(w: WriteScope, deps: ServiceDeps, i: TrailInput, taskId: string, roundId: string | null) {
  const t = (await w.tx.query<{ project_id: string; code: string }>("select project_id, code from task where id = $1", [taskId])).rows[0]!;
  const models = i.models && Object.keys(i.models).length ? i.models : null;
  const totals: TokenUse = models
    ? sumModels(models)
    : { input_tokens: i.input_tokens, output_tokens: i.output_tokens, cache_read_tokens: i.cache_read_tokens, cache_write_tokens: i.cache_write_tokens };
  const model = i.model ?? (models ? mainModel(models) : null);
  let cost = i.cost_cny ?? null;
  let unknown: string[] = [];
  if (cost === null) {
    if (models) ({ cny: cost, unknown } = costByModel(models, deps.config.pricing));
    else {
      cost = costOf(model, totals, deps.config.pricing);
      if (cost === null && model) unknown = [model];
    }
  }
  const detail = { ...(i.detail ?? {}), ...(models ? { models } : {}), ...(unknown.length ? { unpriced_models: unknown } : {}), cost_source: i.cost_cny != null ? "reported" : "estimated" };
  const now = deps.now().toISOString();
  const r = await w.tx.query(
    `insert into exec_trail(project_id, task_id, round_id, session_id, executor, model, started_at, ended_at,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_cny, transcript_path, summary, detail, source, reported_by, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$19)
     on conflict (session_id, executor) do update set
        project_id = excluded.project_id, task_id = excluded.task_id, round_id = coalesce(excluded.round_id, exec_trail.round_id),
        model = coalesce(excluded.model, exec_trail.model),
        started_at = coalesce(least(exec_trail.started_at, excluded.started_at), excluded.started_at, exec_trail.started_at),
        ended_at = coalesce(greatest(exec_trail.ended_at, excluded.ended_at), excluded.ended_at, exec_trail.ended_at),
        input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens,
        cache_read_tokens = excluded.cache_read_tokens, cache_write_tokens = excluded.cache_write_tokens,
        cost_cny = excluded.cost_cny, transcript_path = coalesce(excluded.transcript_path, exec_trail.transcript_path),
        summary = coalesce(excluded.summary, exec_trail.summary), detail = excluded.detail, source = excluded.source,
        reported_by = excluded.reported_by, reports = exec_trail.reports + 1, updated_at = excluded.updated_at
     returning *`,
    [t.project_id, taskId, roundId, i.session_id, i.executor, model, i.started_at ?? null, i.ended_at ?? null,
      totals.input_tokens, totals.output_tokens, totals.cache_read_tokens, totals.cache_write_tokens, cost,
      i.transcript_path ?? null, i.summary ?? null, JSON.stringify(detail), i.source, `${w.actor.kind}:${w.actor.id}`, now],
  );
  const row = r.rows[0] as TrailRow;
  w.emit({
    action: "trail.report",
    projectId: t.project_id,
    subjectType: "exec_trail",
    subjectId: row.id,
    payload: { task_id: taskId, task: t.code, session_id: i.session_id, executor: i.executor, model, source: i.source, cost_cny: cost, output_tokens: totals.output_tokens, reports: row.reports },
  });
  return row;
}

export interface TrailRow {
  id: string;
  task_id: string;
  round_id: string | null;
  session_id: string;
  executor: string;
  model: string | null;
  started_at: string | null;
  ended_at: string | null;
  input_tokens: string | number;
  output_tokens: string | number;
  cache_read_tokens: string | number;
  cache_write_tokens: string | number;
  cost_cny: string | number | null;
  transcript_path: string | null;
  summary: string | null;
  detail: Record<string, unknown>;
  source: string;
  reports: number;
  updated_at: string;
}

const num = (v: string | number | null) => (v === null ? null : Number(v));

export const trailView = (r: TrailRow) => ({
  session_id: r.session_id,
  executor: r.executor,
  model: r.model,
  started_at: r.started_at,
  ended_at: r.ended_at,
  duration_ms: r.started_at && r.ended_at ? Date.parse(r.ended_at) - Date.parse(r.started_at) : null,
  tokens: { input: num(r.input_tokens)!, output: num(r.output_tokens)!, cache_read: num(r.cache_read_tokens)!, cache_write: num(r.cache_write_tokens)! },
  cost_cny: num(r.cost_cny),
  transcript_path: r.transcript_path,
  summary: r.summary,
  source: r.source,
  reports: r.reports,
  updated_at: r.updated_at,
});

export async function trailsOf(q: Queryable, taskId: string) {
  const r = await q.query("select * from exec_trail where task_id = $1 order by coalesce(started_at, created_at), id", [taskId]);
  return (r.rows as TrailRow[]).map(trailView);
}

/** 审阅页 process.summary.cost：全部会话的花费与 token 合计（没有执行记录 = null） */
export async function trailCost(q: Queryable, taskId: string) {
  const trails = await trailsOf(q, taskId);
  if (!trails.length) return null;
  const priced = trails.filter((t) => t.cost_cny !== null);
  const sum = (k: keyof (typeof trails)[number]["tokens"]) => trails.reduce((a, t) => a + t.tokens[k], 0);
  return {
    cny: priced.length ? Math.round(priced.reduce((a, t) => a + t.cost_cny!, 0) * 100) / 100 : null,
    /** 有会话没法估价（模型不在价目表）时为 true，界面在「约 ¥」后标「不全」 */
    partial: priced.length < trails.length,
    tokens: { input: sum("input"), output: sum("output"), cache_read: sum("cache_read"), cache_write: sum("cache_write") },
    sessions: trails.length,
    models: [...new Set(trails.map((t) => t.model).filter((m): m is string => !!m))],
    session_ms: trails.reduce((a, t) => a + (t.duration_ms ?? 0), 0),
  };
}

/** 「1 小时 40 分」 */
export function durationText(ms: number | null): string | null {
  if (ms === null || ms < 0) return null;
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} 分`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

/** 过程标题摘要（V4-SPEC Z3）：「1 小时 40 分 · 约 ¥18 · 问过你 1 次 · 审核 2 轮」；缺的项写「—」 */
export function processHeadline(o: { duration_ms: number | null; cny: number | null; asks: number; review_rounds: number }): string {
  const d = durationText(o.duration_ms) ?? "—";
  const c = o.cny === null ? "约 ¥—" : `约 ¥${o.cny >= 10 ? Math.round(o.cny) : Math.round(o.cny * 10) / 10}`;
  return `${d} · ${c} · 问过你 ${o.asks} 次 · 审核 ${o.review_rounds} 轮`;
}
