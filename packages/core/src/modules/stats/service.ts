import type { Queryable } from "../../db/pool.ts";

/**
 * 统计（G14；K1 去掉按阶段 / 关口算的口径，X15 其余改动在 K2）。只从 event / round / card / evidence / verdict / gate_decision 算，不要人填字段（决策 W3-D9 口径）。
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

/** ② 问人与合入门（K1）：发问（等人多久）、立项卡、合入前门判；固定关口（方案 / 验证卡）已删 */
async function gates(q: Queryable, w: StatsWindow) {
  const cardGate = async (types: string[]) => {
    const r = await q.query<{ decided: number; vetoed: number; caught: number; wait_ms: number | null }>(
      `select count(*)::int as decided,
              count(*) filter (where status in ('revise','rejected'))::int as vetoed,
              count(*) filter (where status = 'revise')::int as caught,
              avg((select (e.payload->>'wait_ms')::numeric from event e where e.action = 'card.decide' and e.subject_id = c.id::text order by e.id desc limit 1))::float8 as wait_ms
         from card c where c.project_id = $1 and c.type = any($2) and c.status not in ('pending','void') and c.decided_at >= $3 and c.decided_at < $4`,
      [w.projectId, types, w.since, w.until],
    );
    const x = r.rows[0]!;
    return { decided: x.decided, vetoed: x.vetoed, veto_rate: pct(x.vetoed, x.decided), caught_real: x.caught, avg_wait_hours: hours(x.wait_ms === null ? null : Number(x.wait_ms)) };
  };
  const g = await q.query<{ total: number; failed: number; caught: number }>(
    `select count(*)::int as total, count(*) filter (where result = 'fail')::int as failed,
            count(*) filter (where result = 'fail' and exists (select 1 from jsonb_array_elements(missing) m where m->>'state' in ('fail','conflict') or m->>'kind' = 'review_finding'))::int as caught
       from gate_decision where project_id = $1 and created_at >= $2 and created_at < $3`,
    [w.projectId, w.since, w.until],
  );
  const pm = g.rows[0]!;
  const intake = await cardGate(["intake"]);
  const asks = await cardGate(["ask"]);
  const plan = await q.query<{ tasks: number; asked: number }>(
    `select count(distinct t.id)::int as tasks,
            count(distinct t.id) filter (where exists (select 1 from card c where c.task_id = t.id and c.type = 'ask' and (c.payload->>'before_mr' = 'true' or c.payload ? 'legacy_type')))::int as asked
       from task t where t.project_id = $1 and exists (select 1 from gate_decision g where g.task_id = t.id and g.created_at >= $2 and g.created_at < $3)`,
    [w.projectId, w.since, w.until],
  );
  const preMerge = { decided: pm.total, vetoed: pm.failed, veto_rate: pct(pm.failed, pm.total), caught_real: pm.caught, avg_wait_hours: null, note: "不等人（GIX 判）" };
  return {
    caught_real: intake.caught_real + preMerge.caught_real,
    vetoed: intake.vetoed + preMerge.vetoed,
    intake,
    asks: { answered: asks.decided, avg_wait_hours: asks.avg_wait_hours },
    asked_in_plan: { tasks: plan.rows[0]!.tasks, asked: plan.rows[0]!.asked, rate: pct(plan.rows[0]!.asked, plan.rows[0]!.tasks), note: "方案期（还没登记合入请求时）问过人的任务占比；分母 = 窗口内有门判的任务" },
    pre_merge: preMerge,
    note: "立项卡：否决 = 要改 + 不做；合入前：否决 = 不通过，拦下真问题 = 缺项里有未通过 / 冲突 / 未结论审核意见",
  };
}

/** ③ 验证花费与复用省下：真机运行次数、涉及任务、重跑、复用省下、汇报里记的花费 */
async function verifyCost(q: Queryable, w: StatsWindow) {
  const r = await q.query<{ runs: number; evidences: number; checks: number; tasks: number }>(
    `select coalesce(sum(case when jsonb_typeof(e.facts->'runs') = 'array' then jsonb_array_length(e.facts->'runs') else 1 end), 0)::int as runs,
            count(*)::int as evidences, count(distinct e.check_id)::int as checks, count(distinct coalesce(c.task_id, c.release_id))::int as tasks
       from evidence e join "check" c on c.id = e.check_id left join task t on t.id = c.task_id left join release rl on rl.id = c.release_id
      where e.source = 'remote' and coalesce(t.project_id, rl.project_id) = $1 and e.fetched_at >= $2 and e.fetched_at < $3`,
    [w.projectId, w.since, w.until],
  );
  const reuse = await q.query<{ n: number }>(
    `select count(distinct (v.check_id, v.subject_ref))::int as n from verdict v join "check" c on c.id = v.check_id
       left join task t on t.id = c.task_id left join release rl on rl.id = c.release_id
      where coalesce(t.project_id, rl.project_id) = $1 and v.decided_at >= $2 and v.decided_at < $3 and v.state in ('pass','fail')
        and exists (select 1 from evidence e where e.id = any(v.evidence_ids) and e.check_id <> v.check_id)`,
    [w.projectId, w.since, w.until],
  );
  const cost = await q.query<{ cny: number | null }>(
    `select sum((r.report->'cost'->>'cny')::numeric)::float8 as cny from round r left join task t on t.id = r.task_id left join release rl on rl.id = r.release_id
      where coalesce(t.project_id, rl.project_id) = $1 and r.claimed_at >= $2 and r.claimed_at < $3 and (r.report->'cost'->>'cny') ~ '^[0-9]+(\\.[0-9]+)?$'`,
    [w.projectId, w.since, w.until],
  );
  const x = r.rows[0]!;
  return { device_runs: x.runs, tasks: x.tasks, reruns: x.evidences - x.checks, reuse_saved: reuse.rows[0]!.n, cost_cny: cost.rows[0]!.cny, note: "真机 = Remote 证据里的运行次数；重跑 = 同一检查项第 2 次起的取证；复用省下 = 判定依据来自别的检查项的证据" };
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

export async function computeStats(q: Queryable, w: StatsWindow) {
  const merged = await mergedMrs(q, w);
  return {
    window: { since: w.since, until: w.until },
    first_round_pass: await firstRound(q, w),
    gates: await gates(q, w),
    verify_cost: await verifyCost(q, w),
    merged_with_final_evidence: await mergedWithEvidence(q, w, merged),
    escapes: await escapes(q, w),
    bypass: await bypass(q, w, merged.length),
  };
}
