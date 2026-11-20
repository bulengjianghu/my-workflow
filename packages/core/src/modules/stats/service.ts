import type { Queryable } from "../../db/pool.ts";
import { SLICE_NOTE, splitCost, taskSlices, taskWindow, type CostSplit, type Slices } from "../trail/slices.ts";
import type { PricingConfig } from "../trail/pricing.ts";

/**
 * 统计（G14 → K2 X15 / V4-SPEC Z12）：首轮过门率 · 有证据的合入比例 · 验证复用省下的花费 · 漏网缺陷 · 绕过次数 · 问人与打回，
 * 加每任务耗时 / 花费分布。依赖固定关口的指标（各关拦下率、否决率、平均等人）已删。
 * 只从 event / round / card / evidence / verdict / gate_decision / review_finding / exec_trail 算，不要人填字段（决策 W3-D9 口径）。
 * 窗口 [since, until)：轮次按领取时间、卡按拍板时间、门判按判定时间、证据按取到时间、事件按发生时间。
 */

export interface StatsWindow {
  projectId: string;
  since: string;
  until: string;
}

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : null);
const hours = (ms: number | null) => (ms === null ? null : Math.round((ms / 3600000) * 10) / 10);

/** ① 首轮过门率（K1）：窗口内第一次门判的任务里，第一次就通过的比例（不再按「实现轮」算） */
async function firstRound(q: Queryable, w: StatsWindow) {
  const r = await q.query<{ task: string; passed: boolean }>(
    `select distinct on (g.task_id) t.code as task, g.result = 'pass' as passed
       from gate_decision g join task t on t.id = g.task_id
      where g.project_id = $1 order by g.task_id, g.created_at, g.id`,
    [w.projectId],
  );
  const firsts = await q.query<{ task_id: string; at: string }>(
    `select task_id, min(created_at) as at from gate_decision where project_id = $1 and task_id is not null group by task_id having min(created_at) >= $2 and min(created_at) < $3`,
    [w.projectId, w.since, w.until],
  );
  const inWindow = new Set((await q.query<{ code: string }>("select code from task where id = any($1)", [firsts.rows.map((x) => x.task_id)])).rows.map((x) => x.code));
  const rows = r.rows.filter((x) => inWindow.has(x.task));
  const passed = rows.filter((x) => x.passed).length;
  return { rate: pct(passed, rows.length), passed, total: rows.length, failed_tasks: rows.filter((x) => !x.passed).map((x) => x.task), note: "首轮 = 任务第一次门判；分母 = 窗口内第一次门判的任务" };
}

/**
 * ② 问人与打回（K2，X15 / Z12，给 D4「要不要加强制确认」做依据）：
 * 分母 = 窗口内有门判的任务；方案期问过人 = 有 before_mr 的发问卡（迁移来的旧方案 / 验证卡也算）；
 * 合入时被要改 = 有人的审核意见（审阅页「要改」记成 by_kind = human 的审核意见）。另给 2×2 交叉。
 */
async function askVsRework(q: Queryable, w: StatsWindow) {
  const r = await q.query<{ code: string; asked: boolean; reworked: boolean }>(
    `select t.code,
            exists (select 1 from card c where c.task_id = t.id and c.type = 'ask' and (c.payload->>'before_mr' = 'true' or c.payload ? 'legacy_type')) as asked,
            exists (select 1 from review_finding f where f.task_id = t.id and f.by_kind = 'human') as reworked
       from task t where t.project_id = $1 and exists (select 1 from gate_decision g where g.task_id = t.id and g.created_at >= $2 and g.created_at < $3)
      order by t.code`,
    [w.projectId, w.since, w.until],
  );
  const rows = r.rows;
  const n = (f: (x: (typeof rows)[number]) => boolean) => rows.filter(f).length;
  const asked = n((x) => x.asked);
  const reworked = n((x) => x.reworked);
  const answers = await q.query<{ answered: number; wait_ms: number | null }>(
    `select count(*)::int as answered,
            avg((select (e.payload->>'wait_ms')::numeric from event e where e.action = 'card.decide' and e.subject_id = c.id::text order by e.id desc limit 1))::float8 as wait_ms
       from card c where c.project_id = $1 and c.type = 'ask' and c.status not in ('pending','void') and c.decided_at >= $2 and c.decided_at < $3`,
    [w.projectId, w.since, w.until],
  );
  const a = answers.rows[0]!;
  return {
    tasks: rows.length,
    asked_in_plan: { tasks: asked, rate: pct(asked, rows.length) },
    reworked_at_merge: { tasks: reworked, rate: pct(reworked, rows.length), items: rows.filter((x) => x.reworked).map((x) => x.code) },
    cross: {
      asked_reworked: n((x) => x.asked && x.reworked),
      asked_clean: n((x) => x.asked && !x.reworked),
      silent_reworked: n((x) => !x.asked && x.reworked),
      silent_clean: n((x) => !x.asked && !x.reworked),
    },
    asks: { answered: a.answered, avg_wait_hours: hours(a.wait_ms === null ? null : Number(a.wait_ms)) },
    note: "分母 = 窗口内有门判的任务；方案期 = 发问时还没登记合入请求；被要改 = 有人的审核意见",
  };
}

/** ③ 验证复用省下的花费：复用的判定数、其中省下的真机运行数、按配置的单次真机价估省下多少钱；附真机运行与重跑 */
async function verifyReuse(q: Queryable, w: StatsWindow, remoteRunCny: number | null) {
  const r = await q.query<{ runs: number; evidences: number; checks: number }>(
    `select coalesce(sum(case when jsonb_typeof(e.facts->'runs') = 'array' then jsonb_array_length(e.facts->'runs') else 1 end), 0)::int as runs,
            count(*)::int as evidences, count(distinct e.check_id)::int as checks
       from evidence e join "check" c on c.id = e.check_id left join task t on t.id = c.task_id left join release rl on rl.id = c.release_id
      where e.source = 'remote' and coalesce(t.project_id, rl.project_id) = $1 and e.fetched_at >= $2 and e.fetched_at < $3`,
    [w.projectId, w.since, w.until],
  );
  const reuse = await q.query<{ n: number; remote_runs: number }>(
    `select count(*)::int as n, coalesce(sum(x.remote_runs), 0)::int as remote_runs from (
       select distinct on (v.check_id, v.subject_ref) v.check_id,
              (select coalesce(sum(case when jsonb_typeof(e.facts->'runs') = 'array' then jsonb_array_length(e.facts->'runs') else 1 end), 0)
                 from evidence e where e.id = any(v.evidence_ids) and e.check_id <> v.check_id and e.source = 'remote') as remote_runs
         from verdict v join "check" c on c.id = v.check_id
         left join task t on t.id = c.task_id left join release rl on rl.id = c.release_id
        where coalesce(t.project_id, rl.project_id) = $1 and v.decided_at >= $2 and v.decided_at < $3 and v.state in ('pass','fail')
          and exists (select 1 from evidence e where e.id = any(v.evidence_ids) and e.check_id <> v.check_id)
        order by v.check_id, v.subject_ref, v.decided_at desc) x`,
    [w.projectId, w.since, w.until],
  );
  const x = r.rows[0]!;
  const saved = reuse.rows[0]!;
  return {
    reused: saved.n,
    saved_device_runs: saved.remote_runs,
    saved_cny: remoteRunCny === null ? null : Math.round(saved.remote_runs * remoteRunCny * 100) / 100,
    device_runs: x.runs,
    reruns: x.evidences - x.checks,
    note: "复用 = 判定依据来自别的检查项的证据；省下的真机运行 = 被复用证据里的 Remote 运行次数；省下的钱 = 次数 × config pricing.remoteRunCny（没配为 null）",
  };
}

export interface CostItem {
  task: string;
  duration_ms: number | null;
  cost_cny: number | null;
  partial: boolean;
  tokens: { input: number; output: number };
  sessions: number;
  slices: { agent_ms: number; human_ms: number; external_ms: number; unclassified_ms: number; human: Slices["human"]; external: Slices["external"] } | null;
  cost_split: CostSplit | null;
}

/** ⑦ 每任务耗时 / 花费分布（K2，X15）：窗口内有执行记录的任务；耗时窗口与审阅页共用 taskWindow（第一次领取 → 合入 / 开着的合入请求算到现在 / 最后一段结束） */
async function costDistribution(q: Queryable, w: StatsWindow, pricing?: PricingConfig, now?: string) {
  const r = await q.query<{ id: string; code: string; cny: number | null; output: number; input: number; sessions: number; partial: boolean }>(
    `select t.id, t.code, sum(x.cost_cny)::float8 as cny, sum(x.output_tokens)::float8 as output,
            sum(x.input_tokens + x.cache_read_tokens + x.cache_write_tokens)::float8 as input, count(*)::int as sessions,
            bool_or(x.cost_cny is null) as partial
       from exec_trail x join task t on t.id = x.task_id
      where x.project_id = $1 and coalesce(x.started_at, x.created_at) >= $2 and coalesce(x.started_at, x.created_at) < $3
      group by t.id, t.code order by t.code`,
    [w.projectId, w.since, w.until],
  );
  // Codex r2 G8：「现在」取 min(窗口末, 当前时刻)——合入请求开着 / 租约还在期内的任务算到这里，与审阅页同一计算（taskWindow）
  const cut = new Date(Math.min(Date.parse(w.until), now ? Date.parse(now) : Infinity)).toISOString();
  const items: CostItem[] = [];
  for (const x of r.rows) {
    // D2：每任务耗时按「谁在等」切片、花费按读 / 写 / 缓存拆（口径同审阅页 process.summary）
    const win = await taskWindow(q, x.id, cut);
    const sl = await taskSlices(q, x.id, win.start, win.end);
    // Codex r1 F13：拆分与总额同一批会话（本项目、窗口内），不然跨窗口的任务每个窗口都重复计入历史拆分
    const trails = await q.query(
      `select model, detail, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens from exec_trail
        where task_id = $1 and project_id = $2 and coalesce(started_at, created_at) >= $3 and coalesce(started_at, created_at) < $4`,
      [x.id, w.projectId, w.since, w.until],
    );
    items.push({
      task: x.code,
      duration_ms: win.start && win.end ? Date.parse(win.end) - Date.parse(win.start) : null,
      cost_cny: x.cny === null ? null : Math.round(x.cny * 100) / 100,
      partial: x.partial,
      tokens: { input: x.input, output: x.output },
      sessions: x.sessions,
      slices: sl ? { agent_ms: sl.agent_ms, human_ms: sl.human_ms, external_ms: sl.external_ms, unclassified_ms: sl.unclassified_ms, human: sl.human, external: sl.external } : null,
      cost_split: splitCost(trails.rows, pricing),
    });
  }
  const sumOf = (f: (x: (typeof items)[number]) => number | null | undefined) => items.reduce((a, x) => a + (f(x) ?? 0), 0);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const slicesTotal = items.some((x) => x.slices)
    ? { agent_ms: sumOf((x) => x.slices?.agent_ms), human_ms: sumOf((x) => x.slices?.human_ms), external_ms: sumOf((x) => x.slices?.external_ms), unclassified_ms: sumOf((x) => x.slices?.unclassified_ms) }
    : null;
  const costSplitTotal = items.some((x) => x.cost_split)
    ? { read: r2(sumOf((x) => x.cost_split?.read)), write: r2(sumOf((x) => x.cost_split?.write)), cache_read: r2(sumOf((x) => x.cost_split?.cache_read)), cache_write: r2(sumOf((x) => x.cost_split?.cache_write)), partial: items.some((x) => x.cost_split?.partial) }
    : null;
  const dist = (vals: number[]) => {
    if (!vals.length) return null;
    const v = [...vals].sort((a, b) => a - b);
    const at = (p: number) => v[Math.min(v.length - 1, Math.ceil(p * v.length) - 1)]!;
    return { p50: at(0.5), p90: at(0.9), max: v[v.length - 1]!, sum: Math.round(v.reduce((a, b) => a + b, 0) * 100) / 100 };
  };
  const byModel = await q.query<{ model: string | null; cny: number | null; output: number; sessions: number }>(
    `select model, sum(cost_cny)::float8 as cny, sum(output_tokens)::float8 as output, count(*)::int as sessions from exec_trail
      where project_id = $1 and coalesce(started_at, created_at) >= $2 and coalesce(started_at, created_at) < $3 group by model order by 2 desc nulls last`,
    [w.projectId, w.since, w.until],
  );
  return {
    tasks: items.length,
    duration_ms: dist(items.map((x) => x.duration_ms).filter((x): x is number => x !== null)),
    cost_cny: dist(items.map((x) => x.cost_cny).filter((x): x is number => x !== null)),
    by_model: byModel.rows.map((m) => ({ model: m.model, cost_cny: m.cny === null ? null : Math.round(m.cny * 100) / 100, output_tokens: m.output, sessions: m.sessions })),
    slices: slicesTotal,
    cost_split: costSplitTotal,
    items,
    note: "只算有执行记录（hook / trail_report）的任务；费用为按价目表的估算；花费拆分：读 = 输入、写 = 输出、缓存读 / 缓存写分列",
    slices_note: SLICE_NOTE,
  };
}

/** 窗口内的合入：GIX 看到的合入（mr.merged）∪ 绕过核对看到的合入（gate.bypass），按 MR 去重 */
async function mergedMrs(q: Queryable, w: StatsWindow) {
  const r = await q.query<{ mr_iid: number; sha: string }>(
    `select distinct on (mr_iid) mr_iid, sha from (
       select (payload->>'mr_iid')::int as mr_iid, payload->>'head_sha' as sha, id from event where project_id = $1 and action = 'mr.merged' and at >= $2 and at < $3
       union all
       select (payload->>'mr_iid')::int, payload->>'sha', id from event where project_id = $1 and action = 'gate.bypass' and at >= $2 and at < $3) x
      order by mr_iid, id desc`,
    [w.projectId, w.since, w.until],
  );
  return r.rows;
}

/** ④ 合入带最终版本证据：合入时的头提交有合入门通过记录 */
async function mergedWithEvidence(q: Queryable, w: StatsWindow, merged: Array<{ mr_iid: number; sha: string }>) {
  let ok = 0;
  const without: number[] = [];
  for (const m of merged) {
    const g = await q.query("select 1 from gate_decision where project_id = $1 and mr_iid = $2 and head_sha = $3 and result = 'pass' limit 1", [w.projectId, m.mr_iid, m.sha]);
    if (g.rows.length) ok++;
    else without.push(m.mr_iid);
  }
  return { rate: pct(ok, merged.length), with_evidence: ok, merged: merged.length, without, note: "证据绑定最终提交：合入时的头提交 = 合入门通过的头提交" };
}

/** ⑤ 漏网：溯源到之前任务的缺陷数与归因四类占比（待确认 = 归因卡还没确认） */
async function escapes(q: Queryable, w: StatsWindow) {
  const r = await q.query<{ trace: string; task: string; origin: string | null; category: string | null; proposed: boolean }>(
    `select tr.subject_id as trace, tr.payload->>'task' as task, tr.payload->>'origin_task' as origin,
            (select a.payload->>'category' from event a where a.action = 'trace.attribute' and a.subject_id = tr.subject_id order by a.id desc limit 1) as category,
            exists (select 1 from event p where p.action = 'trace.propose' and p.subject_id = tr.subject_id) as proposed
       from event tr where tr.project_id = $1 and tr.action = 'trace.record' and tr.at >= $2 and tr.at < $3 order by tr.id`,
    [w.projectId, w.since, w.until],
  );
  // 一个缺陷取最后一次溯源
  const byTask = new Map<string, (typeof r.rows)[number]>();
  for (const x of r.rows) byTask.set(x.task, x);
  const rows = [...byTask.values()];
  const by: Record<string, number> = { missed_with_check: 0, missing_check: 0, preexisting: 0, external: 0, pending: 0, unattributed: 0 };
  for (const x of rows) by[x.category ?? (x.proposed ? "pending" : "unattributed")]! += 1;
  return {
    total: rows.length,
    by_category: by,
    share: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, pct(v, rows.length)])),
    items: rows.map((x) => ({ task: x.task, origin_task: x.origin, category: x.category ?? (x.proposed ? "pending" : null) })),
  };
}

/** ⑥ 绕过次数 */
async function bypass(q: Queryable, w: StatsWindow, mergedCount: number) {
  const r = await q.query<{ mr_iid: number }>(
    "select distinct (payload->>'mr_iid')::int as mr_iid from event where project_id = $1 and action = 'gate.bypass' and at >= $2 and at < $3 order by 1",
    [w.projectId, w.since, w.until],
  );
  return { count: r.rows.length, merged: mergedCount, rate: pct(r.rows.length, mergedCount), mrs: r.rows.map((x) => x.mr_iid) };
}

/** 「要图」按钮记下的追问 / 退回理由都以它开头（gix#10014；界面 12-start-gate.js SG_XW 同一个字） */
export const WANT_IMAGE_MARK = "【要图】";

type GateCount = { tasks: number; questions: number; rejects: number; want_image: number };
/**
 * ⑦ 有图 / 没图（gix#10014，L-42 方向 6；按 D4「看数据再加约束」）：窗口内交过开始档案或方案档案的任务，按这道门上有没有图分两组，
 * 各数追问、打回、要图次数。开始门：有图 = 开始档案或立项卡带了任务图解；追问 = 锚在任务模型上的追问；打回 = 开始门卡 / 立项卡「退回重写」。
 * 放行门：有图 = 方案档案带了图解；追问 = 其余追问；打回 = 整单 / 这一处打回。要图 = 以「【要图】」开头的追问或退回理由。不记人在页面上停留多久。
 */
async function explainSplit(q: Queryable, w: StatsWindow) {
  const r = await q.query<{ start_img: boolean; plan_img: boolean; q_start: number; q_rel: number; w_start_q: number; w_rel: number; rv_start: number; w_start_rv: number; rj_rel: number }>(
    `select
       (exists (select 1 from plan_doc d where d.task_id = t.id and d.phase = 'start' and d.explain_path is not null and d.created_at < $3)
         or exists (select 1 from card c where c.task_id = t.id and c.type = 'intake' and c.explain_url is not null and c.created_at < $3)) as start_img,
       exists (select 1 from plan_doc d where d.task_id = t.id and d.phase = 'plan' and d.explain_path is not null and d.created_at < $3) as plan_img,
       (select count(*)::int from feedback_question f where f.task_id = t.id and f.created_at >= $2 and f.created_at < $3 and f.anchor->>'kind' = 'intent') as q_start,
       (select count(*)::int from feedback_question f where f.task_id = t.id and f.created_at >= $2 and f.created_at < $3 and coalesce(f.anchor->>'kind', '') <> 'intent') as q_rel,
       (select count(*)::int from feedback_question f where f.task_id = t.id and f.created_at >= $2 and f.created_at < $3 and f.anchor->>'kind' = 'intent' and f.text like $4 || '%') as w_start_q,
       (select count(*)::int from feedback_question f where f.task_id = t.id and f.created_at >= $2 and f.created_at < $3 and coalesce(f.anchor->>'kind', '') <> 'intent' and f.text like $4 || '%') as w_rel,
       (select count(*)::int from event e join card c on c.project_id = e.project_id and c.code = e.payload->>'card'
         where e.project_id = t.project_id and e.action = 'card.decide' and e.payload->>'decision' = 'revise' and c.type in ('start', 'intake') and c.task_id = t.id and e.at >= $2 and e.at < $3) as rv_start,
       (select count(*)::int from event e join card c on c.project_id = e.project_id and c.code = e.payload->>'card'
         where e.project_id = t.project_id and e.action = 'card.decide' and e.payload->>'decision' = 'revise' and c.type in ('start', 'intake') and c.task_id = t.id and e.at >= $2 and e.at < $3
           and coalesce(e.payload->>'decide_reason', '') like $4 || '%') as w_start_rv,
       (select count(*)::int from feedback_reject j where j.task_id = t.id and j.created_at >= $2 and j.created_at < $3) as rj_rel
     from task t
    where t.project_id = $1 and exists (select 1 from plan_doc d where d.task_id = t.id and d.created_at >= $2 and d.created_at < $3)`,
    [w.projectId, w.since, w.until, WANT_IMAGE_MARK],
  );
  const zero = (): GateCount => ({ tasks: 0, questions: 0, rejects: 0, want_image: 0 });
  const out = { start_gate: { with_image: zero(), without_image: zero() }, release_gate: { with_image: zero(), without_image: zero() } };
  for (const x of r.rows) {
    const s = x.start_img ? out.start_gate.with_image : out.start_gate.without_image;
    s.tasks++; s.questions += x.q_start; s.rejects += x.rv_start; s.want_image += x.w_start_q + x.w_start_rv;
    const p = x.plan_img ? out.release_gate.with_image : out.release_gate.without_image;
    p.tasks++; p.questions += x.q_rel; p.rejects += x.rj_rel; p.want_image += x.w_rel;
  }
  return {
    ...out,
    note: "分母 = 窗口内交过开始档案或方案档案的任务；开始门按开始档案 / 立项卡有没有任务图解分组，放行门按方案档案有没有图解分组（有没有图按窗口结束前交的算，之后补图不改写这个窗口）；要图 = 以「【要图】」开头的追问或退回理由；不记人在页面上停留多久",
  };
}

export async function computeStats(q: Queryable, w: StatsWindow, o: { remoteRunCny?: number | null; pricing?: PricingConfig; now?: string } = {}) {
  const merged = await mergedMrs(q, w);
  return {
    window: { since: w.since, until: w.until },
    first_round_pass: await firstRound(q, w),
    merged_with_final_evidence: await mergedWithEvidence(q, w, merged),
    verify_reuse: await verifyReuse(q, w, o.remoteRunCny ?? null),
    escapes: await escapes(q, w),
    bypass: await bypass(q, w, merged.length),
    ask_vs_rework: await askVsRework(q, w),
    cost_distribution: await costDistribution(q, w, o.pricing, o.now),
    explain_split: await explainSplit(q, w),
  };
}
