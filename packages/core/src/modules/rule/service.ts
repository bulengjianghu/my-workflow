import { RegressionScenario, Rule, type MustHave } from "../../domain/entities.ts";
import type { Queryable } from "../../db/pool.ts";
import type { CheckCategory, RunWhen, Tier } from "../../domain/enums.ts";
import { actorText } from "../../domain/actor.ts";
import { GixError, notFound } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { createCard } from "../card/create.ts";
import { taskById, type CardRow } from "../task/repo.ts";
import { compareMustHave, hitRules, normScenario, ruleTierOf, type CheckLike, type MissingItem, type RuleHit } from "./match.ts";

/** 规则、回归场景的存取与守下限。 */

export async function activeRules(q: Queryable, projectId: string): Promise<Rule[]> {
  const r = await q.query("select * from rule where project_id = $1 and status = 'active' order by created_at", [projectId]);
  return r.rows.map((x) => Rule.parse(x));
}

export async function ruleHitsFor(q: Queryable, projectId: string, paths: readonly string[]): Promise<RuleHit[]> {
  return hitRules(await activeRules(q, projectId), paths);
}

/** 任务要对照的路径：任务影响范围 ∪ 最新未作废方案的影响范围 ∪ 调用方给的改动路径 */
export async function taskPaths(q: Queryable, taskId: string, changedPaths: readonly string[] = []): Promise<string[]> {
  const t = await taskById(q, taskId);
  const pv = await q.query<{ impact_paths: string[] }>(
    "select impact_paths from plan_version where task_id = $1 and status <> 'void' order by version desc limit 1",
    [taskId],
  );
  return [...new Set([...t.impact_paths, ...(pv.rows[0]?.impact_paths ?? []), ...changedPaths])];
}

/**
 * G3 守下限（给 W2 合入门调）：按命中规则对照本任务的有效检查项，返回缺的规则项。
 * changedPaths：合入请求实际改动的路径（与方案影响范围取并集）。
 */
export async function missingByRule(q: Queryable, taskId: string, opts: { changedPaths?: readonly string[] } = {}): Promise<MissingItem[]> {
  const t = await taskById(q, taskId);
  const hits = await ruleHitsFor(q, t.project_id, await taskPaths(q, taskId, opts.changedPaths));
  const r = await q.query<{ code: string; category: CheckCategory; scenario_ref: string | null }>(
    `select c.code, c.category, s.code as scenario_ref from "check" c left join regression_scenario s on s.id = c.scenario_id
     where c.task_id = $1 and c.status = 'active'`,
    [taskId],
  );
  return compareMustHave(hits, r.rows as CheckLike[]).missing;
}

/* ───────── 规则增改（人直接生效留历史；智能体出审批卡） ───────── */

export interface RuleChange {
  op: "create" | "update" | "retire";
  rule_id?: string;
  paths?: string[];
  must_have?: MustHave[];
  run_when?: RunWhen;
  tier?: Tier | null;
  reason: string;
}

const snapshot = (r: Rule) => ({ paths: r.paths, must_have: r.must_have, run_when: r.run_when, tier: r.tier, status: r.status });

async function checkScenarios(q: Queryable, projectId: string, must: MustHave[]): Promise<MustHave[]> {
  const out: MustHave[] = [];
  for (const m of must) {
    if (m.scenario) {
      const code = normScenario(m.scenario);
      const s = await q.query("select 1 from regression_scenario where project_id = $1 and code = $2", [projectId, code]);
      if (!s.rows[0]) throw new GixError("bad_input", `回归场景 ↺${code} 不存在`, "先用 scenario_upsert 建回归场景");
      out.push({ category: m.category, scenario: code });
    } else out.push({ category: m.category });
  }
  return out;
}

/** 落实一条规则变更（人直接改，或审批卡确认后）；history 追加一条。 */
export async function applyRuleChange(w: WriteScope, projectId: string, ch: RuleChange, opts: { cardId?: string | null; sourceKind?: "human" | "attribution" } = {}): Promise<Rule> {
  const by = actorText(w.actor);
  const at = new Date().toISOString();
  if (ch.op === "create") {
    if (!ch.paths?.length) throw new GixError("bad_input", "新规则至少要一条路径", "paths 填 glob，如 src/fhls/**");
    const must = await checkScenarios(w.tx, projectId, ch.must_have ?? []);
    const hist = [{ at, by, op: "create", after: { paths: ch.paths, must_have: must, run_when: ch.run_when ?? "pre_merge", tier: ch.tier ?? null }, reason: ch.reason, card_id: opts.cardId ?? null }];
    const r = await w.tx.query(
      `insert into rule(project_id, paths, must_have, run_when, tier, reason, source_kind, source_card_id, history, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [projectId, ch.paths, JSON.stringify(must), ch.run_when ?? "pre_merge", ch.tier ?? null, ch.reason, opts.sourceKind ?? "human", opts.cardId ?? null, JSON.stringify(hist), by],
    );
    const rule = Rule.parse(r.rows[0]);
    w.emit({ action: "rule.create", projectId, subjectType: "rule", subjectId: rule.id, payload: { ...hist[0], card_id: opts.cardId ?? null } });
    return rule;
  }
  if (!ch.rule_id) throw new GixError("bad_input", "改规则要给 rule_id", "用 rule_list 查规则 id");
  const cur = await w.tx.query("select * from rule where id = $1 and project_id = $2 for update", [ch.rule_id, projectId]);
  if (!cur.rows[0]) throw notFound(`规则 ${ch.rule_id}`, "用 rule_list 查规则 id");
  const before = Rule.parse(cur.rows[0]);
  const after =
    ch.op === "retire"
      ? { ...snapshot(before), status: "retired" as const }
      : {
          paths: ch.paths ?? before.paths,
          must_have: ch.must_have ? await checkScenarios(w.tx, projectId, ch.must_have) : before.must_have,
          run_when: ch.run_when ?? before.run_when,
          tier: ch.tier === undefined ? before.tier : ch.tier,
          status: before.status,
        };
  const entry = { at, by, op: ch.op, before: snapshot(before), after, reason: ch.reason, card_id: opts.cardId ?? null };
  const r = await w.tx.query(
    `update rule set paths = $2, must_have = $3, run_when = $4, tier = $5, status = $6, history = history || $7::jsonb, updated_at = now()
     where id = $1 returning *`,
    [before.id, after.paths, JSON.stringify(after.must_have), after.run_when, after.tier, after.status, JSON.stringify([entry])],
  );
  w.emit({ action: `rule.${ch.op}`, projectId, subjectType: "rule", subjectId: before.id, payload: entry });
  return Rule.parse(r.rows[0]);
}

/** 智能体提出规则变更 → 审批卡（subject rule_change）；人确认后 card 模块调 applyRuleChange。 */
export async function proposeRuleChange(w: WriteScope, projectId: string, ch: RuleChange, opts: { taskId?: string | null } = {}): Promise<CardRow> {
  let before: unknown = null;
  if (ch.op !== "create") {
    if (!ch.rule_id) throw new GixError("bad_input", "改规则要给 rule_id", "用 rule_list 查规则 id");
    const cur = await w.tx.query("select * from rule where id = $1 and project_id = $2", [ch.rule_id, projectId]);
    if (!cur.rows[0]) throw notFound(`规则 ${ch.rule_id}`, "用 rule_list 查规则 id");
    before = snapshot(Rule.parse(cur.rows[0]));
  }
  if (ch.must_have) await checkScenarios(w.tx, projectId, ch.must_have);
  const opLabel = { create: "新建规则", update: "改规则", retire: "停用规则" }[ch.op];
  return createCard(w, {
    projectId,
    taskId: opts.taskId ?? null,
    type: "approval",
    subjectType: "rule_change",
    subjectId: ch.rule_id ?? null,
    reason: "other",
    reasonText: ch.reason,
    title: `审批 · ${opLabel}${ch.paths ? ` ${ch.paths.join(" ")}` : ""}`,
    payload: { change: ch, before, proposed_by: actorText(w.actor) },
  });
}

/* ───────── 回归场景 ───────── */

export interface ScenarioInput {
  code: string;
  name: string;
  source_task_id?: string | null;
  remote_scenario?: unknown;
  smoke_case?: unknown;
}

const scenarioSnap = (r: RegressionScenario) => ({ name: r.name, source_task_id: r.source_task_id, remote_scenario: r.remote_scenario, smoke_case: r.smoke_case, status: r.status });

/** 建 / 改回归场景（人直接改、审批卡确认后、归因自动补都经这里），history 追加一条（F1-10）。 */
export async function upsertScenario(w: WriteScope, projectId: string, s: ScenarioInput, opts: { reason?: string | null; cardId?: string | null } = {}): Promise<RegressionScenario> {
  const code = normScenario(s.code);
  const cur = await w.tx.query("select * from regression_scenario where project_id = $1 and code = $2 for update", [projectId, code]);
  const before = cur.rows[0] ? scenarioSnap(RegressionScenario.parse(cur.rows[0])) : null;
  const r = await w.tx.query(
    `insert into regression_scenario(project_id, code, name, source_task_id, remote_scenario, smoke_case)
     values ($1,$2,$3,$4,$5,$6)
     on conflict (project_id, code) do update set name = excluded.name,
       source_task_id = coalesce(excluded.source_task_id, regression_scenario.source_task_id),
       remote_scenario = coalesce(excluded.remote_scenario, regression_scenario.remote_scenario),
       smoke_case = coalesce(excluded.smoke_case, regression_scenario.smoke_case), status = 'active'
     returning *`,
    [projectId, code, s.name, s.source_task_id ?? null, s.remote_scenario === undefined ? null : JSON.stringify(s.remote_scenario), s.smoke_case === undefined ? null : JSON.stringify(s.smoke_case)],
  );
  const after = scenarioSnap(RegressionScenario.parse(r.rows[0]));
  const entry = { at: new Date().toISOString(), by: actorText(w.actor), op: before ? "update" : "create", before, after, reason: opts.reason ?? null, card_id: opts.cardId ?? null };
  const h = await w.tx.query("update regression_scenario set history = history || $2::jsonb where id = $1 returning *", [r.rows[0].id, JSON.stringify([entry])]);
  const sc = RegressionScenario.parse(h.rows[0]);
  w.emit({ action: "scenario.upsert", projectId, subjectType: "regression_scenario", subjectId: sc.id, payload: { code, name: s.name, op: entry.op, reason: entry.reason, card_id: entry.card_id } });
  return sc;
}

/** 停用回归场景（人直接、或审批卡确认后），history 追加一条 */
export async function retireScenario(w: WriteScope, projectId: string, code0: string, reason: string, opts: { cardId?: string | null } = {}): Promise<RegressionScenario> {
  const code = normScenario(code0);
  const cur = await w.tx.query("select * from regression_scenario where project_id = $1 and code = $2 for update", [projectId, code]);
  if (!cur.rows[0]) throw notFound(`回归场景 ${code0}`, "用 rule_list 看回归场景");
  const before = scenarioSnap(RegressionScenario.parse(cur.rows[0]));
  const entry = { at: new Date().toISOString(), by: actorText(w.actor), op: "retire", before, after: { ...before, status: "retired" }, reason, card_id: opts.cardId ?? null };
  const r = await w.tx.query("update regression_scenario set status = 'retired', history = history || $2::jsonb where id = $1 returning *", [cur.rows[0].id, JSON.stringify([entry])]);
  const sc = RegressionScenario.parse(r.rows[0]);
  w.emit({ action: "scenario.retire", projectId, subjectType: "regression_scenario", subjectId: sc.id, payload: { code, reason, card_id: entry.card_id } });
  return sc;
}

/** 回归场景改动（智能体提时出审批卡；卡的 payload.scenario_change） */
export type ScenarioChange = ({ op: "upsert" } & ScenarioInput) | { op: "retire"; code: string };

export async function applyScenarioChange(w: WriteScope, projectId: string, ch: ScenarioChange, reason: string | null, opts: { cardId?: string | null } = {}): Promise<RegressionScenario> {
  if (ch.op === "retire") return retireScenario(w, projectId, ch.code, reason ?? "审批卡确认", opts);
  const { op: _op, ...s } = ch;
  return upsertScenario(w, projectId, s, { reason, cardId: opts.cardId });
}

/** 智能体提回归场景改动 → 审批卡（subject rule_change，payload.scenario_change）；人确认后 card 模块调 applyScenarioChange（F1-10） */
export async function proposeScenarioChange(w: WriteScope, projectId: string, ch: ScenarioChange, reason: string | null, opts: { taskId?: string | null } = {}): Promise<CardRow> {
  const code = normScenario(ch.code);
  const cur = await w.tx.query("select * from regression_scenario where project_id = $1 and code = $2", [projectId, code]);
  const before = cur.rows[0] ? scenarioSnap(RegressionScenario.parse(cur.rows[0])) : null;
  if (ch.op === "retire" && !before) throw notFound(`回归场景 ${ch.code}`, "用 rule_list 看回归场景");
  const label = ch.op === "retire" ? "停用回归场景" : before ? "改回归场景" : "新建回归场景";
  return createCard(w, {
    projectId,
    taskId: opts.taskId ?? null,
    type: "approval",
    subjectType: "rule_change",
    subjectId: null,
    reason: "other",
    reasonText: reason,
    title: `审批 · ${label} ↺${code}${ch.op === "upsert" ? ` ${ch.name}` : ""}`,
    payload: { scenario_change: { ...ch, code }, before, reason, proposed_by: actorText(w.actor) },
  });
}

export async function scenarioByCode(q: Queryable, projectId: string, code: string): Promise<RegressionScenario | null> {
  const r = await q.query("select * from regression_scenario where project_id = $1 and code = $2", [projectId, normScenario(code)]);
  return r.rows[0] ? RegressionScenario.parse(r.rows[0]) : null;
}

export { ruleTierOf, hitRules, compareMustHave, type MissingItem, type RuleHit };
