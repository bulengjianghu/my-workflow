import { z } from "zod";
import type { ServiceDeps } from "../../context.ts";
import { allocNo } from "../../db/numbering.ts";
import { actorText } from "../../domain/actor.ts";
import { CardQuestion, Criteria, PlanVersion, VerifyDesign } from "../../domain/entities.ts";
import { CheckCategory, RequiredLevel, RunWhen, type Stage } from "../../domain/enums.ts";
import type { Queryable } from "../../db/pool.ts";
import { setStage } from "../../repo/task.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { createCard, voidPendingCards } from "../card/create.ts";
import { compareMustHave, fromRuleOf, normScenario, ruleTierOf, type MissingItem } from "../rule/match.ts";
import { ruleHitsFor, taskPaths } from "../rule/service.ts";
import { lockTask, projectById, TIER_LABEL, TIER_RANK, TaskRow, type CardRow } from "../task/repo.ts";
import { explainUrl, saveExplain } from "./explain.ts";

/** 方案 / 验证设计：提交新版本、按档位出卡（G1）、锁定与检查项落库（G2）、守下限（G3）。 */

export const Question = CardQuestion.omit({ preselected: true });

export const CheckInput = z.object({
  code: z.string().regex(/^C\d+$/).optional().describe("沿用上一版的检查项编号（C1..）；新检查项不填，GIX 分配"),
  name: z.string().min(1),
  category: CheckCategory.describe("六类：unit 单测 / local_smoke 本机冒烟 / iphone / android / manual 人工看 / regression 回归场景"),
  scenario_ref: z.string().optional().describe("回归场景编号（如 B-07）；category=regression 时必填"),
  when: RunWhen.default("pre_merge"),
  required_level: RequiredLevel.optional().describe("要求的证据级别：independent 独立 / sealed 工具封存（自述永不够）。不填按类别：真机 / 本机冒烟 / 回归场景 = sealed，单测 / 人工看 = independent"),
  criteria: Criteria.describe("判据：text 文字 + expect 机器可读期望（如 Remote expect）+ tests 单测名"),
  needs_red_first: z.boolean().default(false).describe("是否要求改前红"),
  test_draft: z.string().optional().describe("测试草稿 10–20 行（准备 / 操作 / 判断条件）；人工看可不填"),
});
export type CheckInput = z.infer<typeof CheckInput>;
export type CheckSnapshot = CheckInput & { code: string; required_level: "independent" | "sealed"; from_rule_id: string | null };
/** 不填 required_level 时按类别默认：工具出的证据（真机 / 本机冒烟 / 回归场景）要工具封存 */
const SEALED_BY_DEFAULT = new Set(["iphone", "android", "local_smoke", "regression"]);

const LOCKED_STAGES: Stage[] = ["verify_design", "implement", "review_verify"];
const STAGE_ORDER: Stage[] = ["lead", "intake", "plan", "verify_design", "implement", "review_verify", "merge", "accept", "done"];
const after = (a: Stage, b: Stage) => STAGE_ORDER.indexOf(a) > STAGE_ORDER.indexOf(b);

async function latest<T>(q: Queryable, table: "plan_version" | "verify_design", taskId: string, parse: (x: unknown) => T, status?: string): Promise<T | null> {
  const r = await q.query(
    `select * from ${table} where task_id = $1 and ${status ? "status = $2" : "status <> 'void'"} order by version desc limit 1`,
    status ? [taskId, status] : [taskId],
  );
  return r.rows[0] ? parse(r.rows[0]) : null;
}
const PV = PlanVersion.extend({ questions: z.array(Question) });
const VD = VerifyDesign.extend({ questions: z.array(Question) });
export type PV = z.infer<typeof PV>;
export type VD = z.infer<typeof VD>;
export const latestPlan = (q: Queryable, taskId: string, status?: string) => latest(q, "plan_version", taskId, (x) => PV.parse(x), status);
export const latestVerify = (q: Queryable, taskId: string, status?: string) => latest(q, "verify_design", taskId, (x) => VD.parse(x), status);

function assertWritable(task: TaskRow, what: string) {
  if (task.stage === "intake") throw new GixError("awaiting_intake", `${task.code} 还没立项`, "先等立项卡确认");
  if (!["plan", ...LOCKED_STAGES].includes(task.stage)) throw new GixError("bad_stage", `${task.code} 在「${task.stage}」，不能再提交${what}`, "合入后改动走新任务");
  if (task.sub_status === "observing") throw new GixError("observing", `${task.code} 观测中，还没复现`, "先 defect_update 记复现结果再写方案");
}

/** 只升不降：影响范围命中更高档规则时自动上调并记理由 */
async function raiseTier(w: WriteScope, task: TaskRow, paths: string[]): Promise<TaskRow> {
  const hits = await ruleHitsFor(w.tx, task.project_id, paths);
  if (!hits.length) return task;
  const rt = ruleTierOf(hits);
  if (TIER_RANK[rt.tier] <= TIER_RANK[task.tier]) return task;
  const reason = `方案影响范围命中更高档规则：${rt.reason}（${TIER_LABEL[task.tier]} → ${TIER_LABEL[rt.tier]}）`;
  const r = await w.tx.query("update task set tier = $2, tier_source = 'raised', tier_reason = $3, updated_at = now() where id = $1 returning *", [task.id, rt.tier, reason]);
  w.emit({ action: "task.tier", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, from: task.tier, to: rt.tier, reason } });
  return TaskRow.parse(r.rows[0]);
}

/**
 * 改动卡的「回哪一格」：同类最近一张没作废的卡还没了结（待确认 / 要改）时取它记的（F1-D14；F2-D2：「要改」后任务停在方案格，
 * 再交新版本仍要回改动前那一格），直到改动卡被确认或驳回；否则取当前阶段。
 */
async function returnStageOf(q: Queryable, task: TaskRow, types: string[]): Promise<Stage> {
  const r = await q.query<{ ret: Stage | null; status: string }>(
    "select payload->>'return_stage' as ret, status from card where task_id = $1 and status <> 'void' and type = any($2) order by no desc limit 1",
    [task.id, types],
  );
  const c = r.rows[0];
  return c && ["pending", "revise"].includes(c.status) && c.ret ? c.ret : task.stage;
}

/** 开工之后（实现 / 审核与验证）：小 / 极小档改方案不再自动锁定（F1-5） */
const STARTED: Stage[] = ["implement", "review_verify"];

const mergeQuestions = (a: z.infer<typeof Question>[], b: z.infer<typeof Question>[]) => {
  const ids = new Set(a.map((q) => q.id));
  return [...a, ...b.map((q) => (ids.has(q.id) ? { ...q, id: `v_${q.id}` } : q))];
};

/** 中档：方案与验证都有（至少一个待确认）时出「方案与验证卡」，顶掉旧的同类待确认卡 */
async function tryPlanVerifyCard(w: WriteScope, deps: ServiceDeps, task: TaskRow): Promise<CardRow | null> {
  const pv = await latestPlan(w.tx, task.id);
  const vd = await latestVerify(w.tx, task.id);
  if (!pv || !vd || (pv.status === "locked" && vd.status === "locked")) return null;
  if (pv.status === "draft" || vd.status === "draft") return null;
  const ret = await returnStageOf(w.tx, task, ["plan_verify"]);
  await voidPendingCards(w, task, ["plan_verify"], "新版本顶掉");
  const planChanged = pv.status === "pending" && !!(await latestPlan(w.tx, task.id, "locked"));
  const verifyChanged = vd.status === "pending" && !!(await latestVerify(w.tx, task.id, "locked"));
  return createCard(w, {
    projectId: task.project_id,
    taskId: task.id,
    type: "plan_verify",
    subjectType: "plan_and_verify",
    subjectId: `${pv.id}+${vd.id}`,
    reason: planChanged ? "plan_changed" : verifyChanged ? "other" : "first",
    reasonText: planChanged ? "方案有改动" : verifyChanged ? "验证设计有改动" : null,
    title: `${task.code} ${task.title} · 方案 v${pv.version} · 验证设计 v${vd.version}`,
    explainUrl: pv.explain_path ? explainUrl(deps.config, task.code, "plan", pv.version) : null,
    questions: mergeQuestions(pv.status === "pending" ? pv.questions : [], vd.status === "pending" ? vd.questions : []),
    missingByRule: vd.missing_by_rule,
    payload: {
      plan_version_id: pv.id, plan_version: pv.version, verify_design_id: vd.id, verify_version: vd.version,
      plan_explain_url: pv.explain_path ? explainUrl(deps.config, task.code, "plan", pv.version) : null,
      verify_explain_url: vd.explain_path ? explainUrl(deps.config, task.code, "verify", vd.version) : null,
      checks: vd.checks, return_stage: ret,
    },
  });
}

export interface PlanSubmitInput {
  body: string;
  impact_paths: string[];
  explain_html?: string;
  /** 图解 HTML 的 sha256（F3-D2：记进提交事件） */
  explain_sha256?: string;
  questions?: z.infer<typeof Question>[];
}

export async function submitPlan(w: WriteScope, deps: ServiceDeps, taskId: string, i: PlanSubmitInput) {
  let task = await lockTask(w.tx, taskId);
  assertWritable(task, "方案");
  if (task.kind === "defect") {
    const rc = await w.tx.query("select 1 from defect_step where task_id = $1 and step = 'root_cause' limit 1", [task.id]);
    if (!rc.rows[0]) throw new GixError("need_root_cause", `${task.code} 是缺陷，还没记根因`, "先 defect_update 记复现（判据 + 结果 + 场景）和根因，再写方案");
  }
  const project = await projectById(w.tx, task.project_id);
  const n = ((await w.tx.query<{ v: number }>("select coalesce(max(version), 0)::int as v from plan_version where task_id = $1", [task.id])).rows[0]!.v) + 1;
  const planRet = await returnStageOf(w.tx, task, ["plan"]);
  await w.tx.query("update plan_version set status = 'void' where task_id = $1 and status in ('draft', 'pending')", [task.id]);
  await voidPendingCards(w, task, ["plan"], `方案 v${n} 顶掉`);
  const explainPath = i.explain_html ? await saveExplain(deps.config, project.key, task.code, "plan", n, i.explain_html) : null;
  const r = await w.tx.query(
    "insert into plan_version(task_id, version, body, explain_path, impact_paths, status, questions, created_by) values ($1,$2,$3,$4,$5,'pending',$6,$7) returning *",
    [task.id, n, i.body, explainPath, i.impact_paths, JSON.stringify(i.questions ?? []), actorText(w.actor)],
  );
  let pv = PV.parse(r.rows[0]);
  w.emit({ action: "plan.submit", projectId: task.project_id, subjectType: "plan_version", subjectId: pv.id, payload: { task_id: task.id, task: task.code, version: n, impact_paths: i.impact_paths, questions: (i.questions ?? []).length, explain_sha256: i.explain_sha256 ?? null } });
  task = await raiseTier(w, task, [...task.impact_paths, ...i.impact_paths]);
  const lockedBefore = await latestPlan(w.tx, task.id, "locked");
  const changed = !!lockedBefore;
  let card: CardRow | null = null;
  const smallAfterStart = (task.tier === "small" || task.tier === "tiny") && changed && STARTED.includes(planRet);
  if (task.tier === "large" || smallAfterStart) {
    card = await createCard(w, {
      projectId: task.project_id,
      taskId: task.id,
      type: "plan",
      subjectType: "plan_version",
      subjectId: pv.id,
      reason: changed ? "plan_changed" : "first",
      reasonText: changed ? `方案有改动（已锁 v${lockedBefore!.version} → v${n}）` : null,
      title: `${task.code} ${task.title} · 方案 v${n}`,
      explainUrl: explainPath ? explainUrl(deps.config, task.code, "plan", n) : null,
      questions: i.questions ?? [],
      payload: { plan_version_id: pv.id, plan_version: n, impact_paths: i.impact_paths, locked_impact_paths: lockedBefore?.impact_paths ?? null, return_stage: planRet },
    });
  } else if (task.tier === "medium") {
    card = await tryPlanVerifyCard(w, deps, task);
  } else {
    pv = await lockPlan(w, task, pv.id, "system:auto-tier");
  }
  if (changed && card && after(task.stage, "plan")) await setStage(w, task, "plan", `方案有改动（${card.code}）`);
  return { task, plan: pv, card };
}

export interface VerifySubmitInput {
  checks: CheckInput[];
  explain_html?: string;
  explain_sha256?: string;
  questions?: z.infer<typeof Question>[];
}

/** F2-4：任务已登记合入请求时取它的实际改动（取不到当空，合入门照样按改动判档位） */
async function mrChangedPaths(w: WriteScope, deps: ServiceDeps, task: TaskRow): Promise<string[]> {
  const m = await w.tx.query<{ mr_iid: number }>("select mr_iid from task_mr where task_id = $1 order by updated_at desc limit 1", [task.id]);
  if (!m.rows[0]) return [];
  const project = await projectById(w.tx, task.project_id);
  try {
    return (await deps.ports.gitlab.getMrChanges(project.gitlab_path, m.rows[0].mr_iid)) ?? [];
  } catch {
    return [];
  }
}

export async function submitVerify(w: WriteScope, deps: ServiceDeps, taskId: string, i: VerifySubmitInput) {
  let task = await lockTask(w.tx, taskId);
  assertWritable(task, "验证设计");
  if (task.tier === "large" && !(await latestPlan(w.tx, task.id, "locked")))
    throw new GixError("plan_not_locked", `${task.code} 是大档，方案还没确认`, "大档先确认方案卡，再提交验证设计");
  if (task.tier === "medium" && !(await latestPlan(w.tx, task.id))) throw new GixError("plan_missing", `${task.code} 还没提交方案`, "中档先 plan_submit，再 verify_submit");
  const project = await projectById(w.tx, task.project_id);
  // 检查项编号：沿用的必须出现过；新的分配
  const known = new Set(
    (await w.tx.query<{ code: string }>(
      `select code from "check" where task_id = $1 union select c->>'code' from verify_design v, jsonb_array_elements(v.checks) c where v.task_id = $1`,
      [task.id],
    )).rows.map((x) => x.code),
  );
  const seen = new Set<string>();
  const hits = await ruleHitsFor(w.tx, task.project_id, await taskPaths(w.tx, task.id));
  const snaps: CheckSnapshot[] = [];
  for (const c of i.checks) {
    if (c.category === "regression" && !c.scenario_ref) throw new GixError("bad_input", `检查项「${c.name}」是回归场景，没给 scenario_ref`, "填回归场景编号，如 B-07");
    if (c.scenario_ref) {
      const s = await w.tx.query("select 1 from regression_scenario where project_id = $1 and code = $2 and status = 'active'", [task.project_id, normScenario(c.scenario_ref)]);
      if (!s.rows[0]) throw new GixError("bad_input", `回归场景 ↺${normScenario(c.scenario_ref)} 不存在`, "先 scenario_upsert 建回归场景，或改 scenario_ref");
    }
    if (c.code && !known.has(c.code)) throw new GixError("bad_input", `检查项编号 ${c.code} 以前没出现过`, "新检查项不要填 code，GIX 会分配");
    const code = c.code ?? (await allocNo(w.tx, task.project_id, "C", task.id)).code;
    if (seen.has(code)) throw new GixError("bad_input", `检查项编号 ${code} 重复`, "每个检查项一个编号");
    seen.add(code);
    const required_level = c.required_level ?? (SEALED_BY_DEFAULT.has(c.category) ? "sealed" : "independent");
    const snap = { ...c, code, required_level, scenario_ref: c.scenario_ref ? normScenario(c.scenario_ref) : undefined };
    snaps.push({ ...snap, from_rule_id: fromRuleOf(hits, snap) });
  }
  const { missing, covered } = compareMustHave(hits, snaps);
  const n = ((await w.tx.query<{ v: number }>("select coalesce(max(version), 0)::int as v from verify_design where task_id = $1", [task.id])).rows[0]!.v) + 1;
  const verifyRet = await returnStageOf(w.tx, task, ["verify"]);
  await w.tx.query("update verify_design set status = 'void' where task_id = $1 and status in ('draft', 'pending')", [task.id]);
  await voidPendingCards(w, task, ["verify"], `验证设计 v${n} 顶掉`);
  const explainPath = i.explain_html ? await saveExplain(deps.config, project.key, task.code, "verify", n, i.explain_html) : null;
  const r = await w.tx.query(
    "insert into verify_design(task_id, version, explain_path, checks, missing_by_rule, status, questions, created_by) values ($1,$2,$3,$4,$5,'pending',$6,$7) returning *",
    [task.id, n, explainPath, JSON.stringify(snaps), JSON.stringify(missing), JSON.stringify(i.questions ?? []), actorText(w.actor)],
  );
  let vd = VD.parse(r.rows[0]);
  w.emit({ action: "verify.submit", projectId: task.project_id, subjectType: "verify_design", subjectId: vd.id, payload: { task_id: task.id, task: task.code, version: n, checks: snaps.map((c) => c.code), missing_by_rule: missing.length, explain_sha256: i.explain_sha256 ?? null } });
  const lockedBefore = await latestVerify(w.tx, task.id, "locked");
  // F2-4：极小档的合入请求实际改动命中更高档规则 → 先升档，不再自动锁定
  if (task.tier === "tiny") task = await raiseTier(w, task, await mrChangedPaths(w, deps, task));
  let card: CardRow | null = null;
  if (task.tier === "medium") card = await tryPlanVerifyCard(w, deps, task);
  else if (task.tier === "tiny") {
    vd = await lockVerify(w, task, vd.id, "system:auto-tier");
    await setStage(w, task, "implement", "极小档：验证设计免确认");
  } else
    card = await createCard(w, {
      projectId: task.project_id,
      taskId: task.id,
      type: "verify",
      subjectType: "verify_design",
      subjectId: vd.id,
      reason: lockedBefore ? "other" : "first",
      reasonText: lockedBefore ? `验证设计有改动（已锁 v${lockedBefore.version} → v${n}）` : null,
      title: `${task.code} ${task.title} · 验证设计 v${n}`,
      explainUrl: explainPath ? explainUrl(deps.config, task.code, "verify", n) : null,
      questions: i.questions ?? [],
      missingByRule: missing,
      payload: { verify_design_id: vd.id, verify_version: n, checks: snaps, return_stage: verifyRet, plan_locked: (await latestPlan(w.tx, task.id, "locked"))?.version ?? null },
    });
  if (card && lockedBefore && after(task.stage, "verify_design")) await setStage(w, task, "verify_design", `验证设计有改动（${card.code}）`);
  return { task, verify: vd, missing, covered, card };
}

/** 锁方案版本（顶掉旧的锁定版本），任务影响范围 = 该版本影响范围 */
export async function lockPlan(w: WriteScope, task: TaskRow, planId: string, by: string): Promise<PV> {
  await w.tx.query("update plan_version set status = 'void' where task_id = $1 and status = 'locked' and id <> $2", [task.id, planId]);
  const r = await w.tx.query("update plan_version set status = 'locked', locked_at = now(), locked_by = $2 where id = $1 returning *", [planId, by]);
  const pv = PV.parse(r.rows[0]);
  await w.tx.query("update task set impact_paths = $2, updated_at = now() where id = $1", [task.id, pv.impact_paths]);
  w.emit({ action: "plan.lock", projectId: task.project_id, subjectType: "plan_version", subjectId: pv.id, payload: { task_id: task.id, task: task.code, version: pv.version, by } });
  return pv;
}

/** 锁验证设计并把检查项落到 check 表：同编号的更新（保留测试指纹），新编号插入，没了的作废 */
export async function lockVerify(w: WriteScope, task: TaskRow, vdId: string, by: string): Promise<VD> {
  await w.tx.query("update verify_design set status = 'void' where task_id = $1 and status = 'locked' and id <> $2", [task.id, vdId]);
  const r = await w.tx.query("update verify_design set status = 'locked', locked_at = now(), locked_by = $2 where id = $1 returning *", [vdId, by]);
  const vd = VD.parse(r.rows[0]);
  const snaps = vd.checks as CheckSnapshot[];
  for (const c of snaps) {
    const sid = c.scenario_ref
      ? ((await w.tx.query<{ id: string }>("select id from regression_scenario where project_id = $1 and code = $2", [task.project_id, c.scenario_ref])).rows[0]?.id ?? null)
      : null;
    const vals = [c.name, c.category, sid, c.when, c.required_level, JSON.stringify(c.criteria), c.needs_red_first, c.test_draft ?? null, c.from_rule_id, vd.id];
    const u = await w.tx.query(
      `update "check" set name=$3, category=$4, scenario_id=$5, run_when=$6, required_level=$7, criteria=$8, needs_red_first=$9, test_draft=$10,
         from_rule_id=$11, verify_design_id=$12, updated_at=now() where task_id = $1 and code = $2 and status = 'active'`,
      [task.id, c.code, ...vals],
    );
    if (u.rowCount === 0)
      await w.tx.query(
        `insert into "check"(task_id, code, name, category, scenario_id, run_when, required_level, criteria, needs_red_first, test_draft, from_rule_id, verify_design_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [task.id, c.code, ...vals],
      );
  }
  const gone = await w.tx.query<{ code: string }>(
    `update "check" set status = 'void', updated_at = now() where task_id = $1 and status = 'active' and not (code = any($2)) returning code`,
    [task.id, snaps.map((c) => c.code)],
  );
  w.emit({ action: "verify.lock", projectId: task.project_id, subjectType: "verify_design", subjectId: vd.id, payload: { task_id: task.id, task: task.code, version: vd.version, checks: snaps.map((c) => c.code), voided: gone.rows.map((x) => x.code), missing_by_rule: vd.missing_by_rule.length, by } });
  return vd;
}

export type { MissingItem };
