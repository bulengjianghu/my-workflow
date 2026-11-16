import picomatch from "picomatch";
import type { Queryable } from "../../db/pool.ts";
import type { MissingRuleItem } from "../evidence/hooks.ts";

/**
 * 规则缺项的最小实现（W1 的 rule 模块提供正式的 missingByRule(taskId)，主会话合并后经 setW2Hooks 换掉）。
 * 命中 = 任务影响范围（task.impact_paths ∪ 锁定方案的 impact_paths）与规则 paths 匹配；只看合入前规则；
 * 缺项 = 规则 must_have 的类别（+ 回归场景）在本任务有效检查项里没有。
 */
export async function defaultMissingByRule(q: Queryable, taskId: string): Promise<MissingRuleItem[]> {
  const t = await q.query(
    `select t.project_id, t.impact_paths, coalesce((select impact_paths from plan_version where task_id = t.id and status = 'locked' limit 1), '{}') as plan_paths
       from task t where t.id = $1`,
    [taskId],
  );
  if (!t.rows[0]) return [];
  const impact: string[] = [...new Set([...(t.rows[0].impact_paths ?? []), ...(t.rows[0].plan_paths ?? [])])];
  if (impact.length === 0) return [];
  const probes = impact.flatMap((p) => {
    const base = p.replace(/\/?\*\*.*$/, "").replace(/\*.*$/, "");
    return [p, base, `${base}/x.ts`].filter(Boolean);
  });
  const rules = await q.query(`select id, paths, must_have, reason from rule where project_id = $1 and status = 'active' and run_when = 'pre_merge'`, [t.rows[0].project_id]);
  const checks = await q.query(
    `select c.category, rs.code as scenario from "check" c left join regression_scenario rs on rs.id = c.scenario_id where c.task_id = $1 and c.status = 'active'`,
    [taskId],
  );
  const out: MissingRuleItem[] = [];
  for (const r of rules.rows) {
    const hit = (r.paths as string[]).some((g) => {
      const m = picomatch(g, { dot: true });
      return probes.some((p) => m(p));
    });
    if (!hit) continue;
    for (const mh of (r.must_have ?? []) as Array<{ category: string; scenario?: string }>) {
      const ok = checks.rows.some((c) => c.category === mh.category && (!mh.scenario || c.scenario === mh.scenario.replace(/^↺/, "")));
      if (!ok && !out.some((o) => o.category === mh.category && (o.scenario ?? null) === (mh.scenario ?? null)))
        out.push({ category: mh.category, scenario: mh.scenario ?? null, rule_id: r.id, reason: r.reason });
    }
  }
  return out;
}
