import type { Queryable } from "../../db/pool.ts";
import { DEFAULT_PRICING, priceOf, type PricingConfig, type TokenUse } from "./pricing.ts";

/**
 * 耗时按「谁在等」切片（精简改造 D2，gix#10004 小做）：只用已有记录，不要人填。
 *
 * 口径（同一时刻只归一类，按优先级取第一个命中的）：
 *   1. 等人   = 停着等的发问卡（mode=blocking）从发出到回答；门判通过后到合入（或到下一次门判）。
 *   2. 等外部 = GIX 的本机 runner / 交叉审核在跑（runner_run、review_run 的起止）。
 *   3. 智能体干活 = 有执行记录的会话起止之间（exec_trail.started_at → ended_at）。
 *      会话内部的空档（API 断连、模型在等）看不出来，算在这里——这一段只会偏多，不会偏少。
 *   4. 其余：有执行段开着（有人领着）且这个任务有执行记录 → 等外部 · 断连空档（会话之间的空白）；
 *      没人领着、或这个任务根本没有执行记录 → 未归类（不猜）。
 * 总时长 = 第一次领取 → 合入（没合入：合入请求还开着算到现在——门绿后收尾、等人合入的时间要看得见；否则算到最后一段结束 / 现在），
 * 与审阅页「过程」的耗时同一口径。
 * 执行段没有 ended_at（没 release 也没 round_report）时按 expires_at 截断：租约到期后没人领着，不算断连。
 * 作废的发问卡（被 replaces 换掉、runner 同意卡被常驻授权覆盖）已经让人等过：等人区间从发问算到作废（Codex r2 G7）。
 * 统计窗口（起点 / 终点）由 taskWindow 统一算，审阅页与统计页共用（Codex r2 G8）。
 */

export interface Span {
  from: number;
  to: number;
}

export interface SliceInput {
  human_ask: Span[];
  human_merge: Span[];
  runner: Span[];
  review: Span[];
  agent: Span[];
  rounds: Span[];
  has_trail: boolean;
}

export interface Slices {
  total_ms: number;
  agent_ms: number;
  human_ms: number;
  external_ms: number;
  unclassified_ms: number;
  human: { ask_ms: number; merge_wait_ms: number };
  external: { runner_ms: number; review_ms: number; gap_ms: number };
}

const inAny = (spans: Span[], a: number, b: number) => spans.some((s) => s.from <= a && s.to >= b);

/** 纯函数：在 [span.from, span.to] 里按优先级切片（单测直接测） */
export function sliceSpan(span: Span, s: SliceInput): Slices {
  const out: Slices = { total_ms: 0, agent_ms: 0, human_ms: 0, external_ms: 0, unclassified_ms: 0, human: { ask_ms: 0, merge_wait_ms: 0 }, external: { runner_ms: 0, review_ms: 0, gap_ms: 0 } };
  if (!(span.to > span.from)) return out;
  const clip = (xs: Span[]) => xs.map((x) => ({ from: Math.max(span.from, x.from), to: Math.min(span.to, x.to) })).filter((x) => x.to > x.from);
  const c = { human_ask: clip(s.human_ask), human_merge: clip(s.human_merge), runner: clip(s.runner), review: clip(s.review), agent: clip(s.agent), rounds: clip(s.rounds) };
  const cuts = new Set<number>([span.from, span.to]);
  for (const xs of Object.values(c)) for (const x of xs) cuts.add(x.from).add(x.to);
  const pts = [...cuts].sort((a, b) => a - b);
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!, b = pts[i + 1]!, d = b - a;
    if (inAny(c.human_ask, a, b)) out.human.ask_ms += d;
    else if (inAny(c.human_merge, a, b)) out.human.merge_wait_ms += d;
    else if (inAny(c.runner, a, b)) out.external.runner_ms += d;
    else if (inAny(c.review, a, b)) out.external.review_ms += d;
    else if (inAny(c.agent, a, b)) out.agent_ms += d;
    else if (s.has_trail && inAny(c.rounds, a, b)) out.external.gap_ms += d;
    else out.unclassified_ms += d;
  }
  out.human_ms = out.human.ask_ms + out.human.merge_wait_ms;
  out.external_ms = out.external.runner_ms + out.external.review_ms + out.external.gap_ms;
  out.total_ms = span.to - span.from;
  return out;
}

export const SLICE_NOTE =
  "等人 = 停着等的发问未答 + 门绿等合入；等外部 = GIX runner / 交叉审核在跑 + 有人领着但没有会话在跑的空档（多为断连）；" +
  "智能体干活 = 会话起止之间（会话内的断连看不出，只会偏多）；没人领着或没有执行记录的时间归「未归类」";

/** 作废卡的作废时间（SQL 片段，card 别名 c）：card.void 事件时间 → decided_at → 替它的新卡发出时间；都没有为 null */
export const VOID_AT_SQL = `coalesce(
  (select min(e.at) from event e where e.subject_type = 'card' and e.subject_id = c.id::text and e.action = 'card.void'),
  c.decided_at,
  (select n.created_at from card n where n.project_id = c.project_id and n.code = c.payload->>'replaced_by'))`;

const ms = (v: string | Date | null | undefined) => (v ? Date.parse(String(v instanceof Date ? v.toISOString() : v)) : NaN);
const spans = (rows: Array<{ f: unknown; t: unknown }>, end: number): Span[] =>
  rows.map((r) => ({ from: ms(r.f as string), to: Number.isNaN(ms(r.t as string)) ? end : ms(r.t as string) })).filter((x) => !Number.isNaN(x.from) && x.to > x.from);

/**
 * 一个任务的耗时窗口（审阅页 process.summary 与 stats cost_distribution 共用，Codex r2 G8 / SL-R1-D4）：
 *   起点 = 第一次领取；
 *   终点 = 已合入 → 最早的合入时间；有开着的合入请求 → now（stats 传 min(窗口末, 现在)）；
 *          否则 → 各执行段 max(coalesce(ended_at, least(expires_at, now)))（没补 ended_at 的按租约到期截断）。
 * 还没领过 → { start: null, end: null }。
 */
export async function taskWindow(q: Queryable, taskId: string, now: string): Promise<{ start: string | null; end: string | null }> {
  const r = await q.query<{ start: string | Date | null; end_at: string | Date | null }>(
    `select (select min(claimed_at) from round r where r.task_id = $1) as start,
            coalesce((select min(merged_at) from task_mr m where m.task_id = $1 and m.merged_at is not null),
                     (select $2::timestamptz where exists (select 1 from task_mr m where m.task_id = $1 and m.state = 'opened')),
                     (select max(coalesce(ended_at, least(expires_at, $2::timestamptz))) from round r where r.task_id = $1)) as end_at`,
    [taskId, now],
  );
  const iso = (v: string | Date | null | undefined) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
  const start = iso(r.rows[0]?.start);
  return start ? { start, end: iso(r.rows[0]?.end_at) } : { start: null, end: null };
}

/** 一个任务的切片；start / end 为 null（还没领过）时返回 null */
export async function taskSlices(q: Queryable, taskId: string, start: string | null, end: string | null): Promise<(Slices & { note: string; has_trail: boolean }) | null> {
  if (!start || !end) return null;
  const e = ms(end);
  // Codex r2 G7：作废的卡也让人等过——等人区间截到作废时间（card.void 事件；没有事件退 decided_at、替它的新卡发出时间；都没有不计）
  const asks = await q.query(
    `select c.created_at as f,
            case when c.status = 'void' then coalesce(${VOID_AT_SQL}, c.created_at) else c.decided_at end as t
       from card c where c.task_id = $1 and c.type = 'ask' and coalesce(c.payload->>'mode', 'blocking') = 'blocking'`,
    [taskId],
  );
  const gates = (await q.query<{ result: string; at: string }>("select result, created_at as at from gate_decision where task_id = $1 order by created_at, id", [taskId])).rows;
  const merged = (await q.query<{ at: string | null }>("select min(merged_at) as at from task_mr where task_id = $1 and merged_at is not null", [taskId])).rows[0]?.at ?? null;
  const mergeWait: Array<{ f: unknown; t: unknown }> = [];
  gates.forEach((g, i) => {
    if (g.result !== "pass") return;
    const next = gates[i + 1]?.at ?? merged ?? null;
    mergeWait.push({ f: g.at, t: next });
  });
  const runner = await q.query(
    `select coalesce(started_at, created_at) as f, coalesce(finished_at, case when status = 'running' then null else coalesce(started_at, created_at) end) as t
       from runner_run where task_id = $1 and status in ('running', 'done', 'aborted')`,
    [taskId],
  );
  const review = await q.query(
    `select created_at as f, coalesce(finished_at, case when status = 'running' then null else created_at end) as t from review_run where task_id = $1`,
    [taskId],
  );
  const trails = await q.query(`select started_at as f, ended_at as t from exec_trail where task_id = $1 and started_at is not null and ended_at is not null`, [taskId]);
  const hasTrail = Number((await q.query<{ n: number }>("select count(*)::int as n from exec_trail where task_id = $1", [taskId])).rows[0]?.n ?? 0) > 0;
  // 没补写 ended_at 的执行段按租约到期截断（还在租期内的 expires_at 在 end 之后，会被裁到 end）
  const rounds = await q.query("select claimed_at as f, coalesce(ended_at, expires_at) as t from round where task_id = $1", [taskId]);
  const r = sliceSpan(
    { from: ms(start), to: e },
    { human_ask: spans(asks.rows, e), human_merge: spans(mergeWait, e), runner: spans(runner.rows, e), review: spans(review.rows, e), agent: spans(trails.rows, e), rounds: spans(rounds.rows, e), has_trail: hasTrail },
  );
  return { ...r, has_trail: hasTrail, note: SLICE_NOTE };
}

/** 花费按读 / 写 / 缓存拆（元）：读 = 输入，写 = 输出，缓存 = 缓存读 + 缓存写；按会话里各模型的用量 × 价目表。认不出的模型不计、标 partial */
export interface CostSplit {
  read: number;
  write: number;
  cache_read: number;
  cache_write: number;
  partial: boolean;
}

export function splitCost(rows: Array<{ model: string | null; detail: Record<string, unknown> | null; input_tokens: unknown; output_tokens: unknown; cache_read_tokens: unknown; cache_write_tokens: unknown }>, pricing: PricingConfig = DEFAULT_PRICING): CostSplit | null {
  if (!rows.length) return null;
  const out = { read: 0, write: 0, cache_read: 0, cache_write: 0, partial: false };
  for (const r of rows) {
    const models = (r.detail?.models as Record<string, TokenUse> | undefined) ?? (r.model ? { [r.model]: { input_tokens: Number(r.input_tokens), output_tokens: Number(r.output_tokens), cache_read_tokens: Number(r.cache_read_tokens), cache_write_tokens: Number(r.cache_write_tokens) } } : null);
    if (!models) {
      out.partial = true;
      continue;
    }
    for (const [m, u] of Object.entries(models)) {
      const p = priceOf(m, pricing);
      if (!p) {
        out.partial = true;
        continue;
      }
      out.read += ((u.input_tokens ?? 0) * p.input) / 1e6;
      out.write += ((u.output_tokens ?? 0) * p.output) / 1e6;
      out.cache_read += ((u.cache_read_tokens ?? 0) * p.cacheRead) / 1e6;
      out.cache_write += ((u.cache_write_tokens ?? 0) * p.cacheWrite) / 1e6;
    }
  }
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return { read: r2(out.read), write: r2(out.write), cache_read: r2(out.cache_read), cache_write: r2(out.cache_write), partial: out.partial };
}

export async function taskCostSplit(q: Queryable, taskId: string, pricing?: PricingConfig) {
  const r = await q.query("select model, detail, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens from exec_trail where task_id = $1", [taskId]);
  return splitCost(r.rows, pricing);
}
