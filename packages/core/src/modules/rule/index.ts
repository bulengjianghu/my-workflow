import { z } from "zod";
import { MustHave, RegressionScenario, Rule } from "../../domain/entities.ts";
import { RunWhen } from "../../domain/enums.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { notFound, type Next } from "../../tools/result.ts";
import type { ToolCtx } from "../../context.ts";
import { runWrite } from "../../write/run-write.ts";
import { resolveProject, resolveTask } from "../task/repo.ts";
import { CATEGORY_LABEL, compareMustHave, type CheckLike } from "./match.ts";
import { activeRules, applyRuleChange, taskPaths, proposeRuleChange, proposeScenarioChange, retireScenario, ruleHitsFor, upsertScenario, type RuleChange } from "./service.ts";

/** 项目规则与回归场景：人改直接生效留历史；智能体提的改动出审批卡。命中计算与守下限（G1 / G3）。 */

const Proj = z.string().optional().describe("项目 key，如 h5player；只登记一个项目时可省");

const ruleView = (r: Rule) => ({
  id: r.id,
  paths: r.paths,
  must_have: r.must_have.map((m) => ({ ...m, label: m.scenario ? `↺${m.scenario}` : CATEGORY_LABEL[m.category] })),
  run_when: r.run_when,
  reason: r.reason,
  source_kind: r.source_kind,
  status: r.status,
  history: r.history,
  updated_at: r.updated_at,
});

export const ruleList = defineTool({
  name: "rule_list",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: "列出项目规则（改到哪里 / 必须有 / 什么时候验 / 来源 / 历史）与回归场景。",
  input: z.object({ project: Proj, include_retired: z.boolean().optional() }),
  readOnly: true,
  http: { method: "GET", path: "/api/rules" },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const r = await ctx.deps.db.query(`select * from rule where project_id = $1 ${i.include_retired ? "" : "and status = 'active'"} order by created_at`, [p.id]);
    const s = await ctx.deps.db.query("select * from regression_scenario where project_id = $1 order by code", [p.id]);
    return { data: { rules: r.rows.map((x) => ruleView(Rule.parse(x))), scenarios: s.rows.map((x) => RegressionScenario.parse(x)) } };
  },
});

const RuleBody = {
  paths: z.array(z.string().min(1)).min(1).optional().describe("改到哪里：glob，如 src/fhls/background*"),
  must_have: z.array(MustHave).optional().describe("必须有：[{category, scenario?}]，category 七类之一（含 architecture 架构检查），回归场景填 scenario 编号如 B-07"),
  run_when: RunWhen.optional().describe("什么时候验：pre_merge 合入前 / post_merge 合入后验收"),
  reason: z.string().min(1).describe("为什么这么定 / 为什么改"),
};

async function changeRule(ctx: ToolCtx, project: string | undefined, ch: RuleChange, task?: string): Promise<{ data: Record<string, unknown>; next: Next }> {
  const p = await resolveProject(ctx.deps.db, project);
  return runWrite(ctx.deps.db, ctx.actor, { action: `rule.${ch.op}`, projectId: p.id, requestId: ctx.requestId }, async (w) => {
    if (ctx.actor.kind === "human") {
      const rule = await applyRuleChange(w, p.id, ch);
      return { data: { applied: true, rule: ruleView(rule) }, next: { text: "规则已生效，之后的检查项下限与合入门都按新规则对照", waiting_on: "none" as const } };
    }
    const taskId = task ? (await resolveTask(w.tx, task, project)).id : null;
    const card = await proposeRuleChange(w, p.id, ch, { taskId });
    return {
      data: { applied: false, card: card.code },
      next: { text: `规则改动要人批：等人确认审批卡 ${card.code}`, waiting_on: "human" as const, command: `gix3 card ${card.code}` },
    };
  });
}

export const ruleUpsert = defineTool({
  name: "rule_upsert",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: "新建或修改一条项目规则。人调用直接生效并记历史；智能体调用不改规则，而是出一张审批卡（规则变更）等人批。给 id 为修改，不给为新建。",
  input: z.object({ project: Proj, id: z.uuid().optional(), task: z.string().optional().describe("由哪个任务提出（智能体提时填）"), ...RuleBody }),
  http: { method: "POST", path: "/api/rules" },
  async handler(ctx, i) {
    const ch: RuleChange = i.id
      ? { op: "update", rule_id: i.id, paths: i.paths, must_have: i.must_have, run_when: i.run_when, reason: i.reason }
      : { op: "create", paths: i.paths, must_have: i.must_have ?? [], run_when: i.run_when, reason: i.reason };
    return changeRule(ctx, i.project, ch, i.task);
  },
});

export const ruleRetire = defineTool({
  name: "rule_retire",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: "停用一条项目规则（必填理由）。人调用直接生效；智能体调用出审批卡。",
  input: z.object({ project: Proj, id: z.uuid(), reason: z.string().min(1), task: z.string().optional() }),
  async handler(ctx, i) {
    return changeRule(ctx, i.project, { op: "retire", rule_id: i.id, reason: i.reason }, i.task);
  },
});

export const ruleMatch = defineTool({
  name: "rule_match",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: "按路径（改动路径或影响范围 glob）算命中的规则与「必须有」清单；给 task 时再并上该任务的影响范围并对照它的检查项算缺项。",
  input: z.object({ project: Proj, paths: z.array(z.string()).default([]), task: z.string().optional() }),
  readOnly: true,
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    let paths = i.paths;
    let checks: CheckLike[] = [];
    if (i.task) {
      const t = await resolveTask(ctx.deps.db, i.task, p.key);
      paths = await taskPaths(ctx.deps.db, t.id, i.paths);
      checks = (
        await ctx.deps.db.query(
          `select c.code, c.category, s.code as scenario_ref from "check" c left join regression_scenario s on s.id = c.scenario_id where c.task_id = $1 and c.status = 'active'`,
          [t.id],
        )
      ).rows;
    }
    const hits = await ruleHitsFor(ctx.deps.db, p.id, paths);
    const cmp = compareMustHave(hits, checks);
    return { data: { paths, hits: hits.map((h) => ({ ...ruleView(h.rule), matched: h.matched })), ...(i.task ? cmp : { must_have: cmp.missing }) } };
  },
});

export const scenarioUpsert = defineTool({
  name: "scenario_upsert",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description:
    "新建或修改回归场景（编号取来源缺陷号，如 B-07，显示为 ↺B-07）；可带 Remote 场景定义（assertions / min_runs，版本级检查按它判）/ 冒烟用例定义。人调用直接生效并记历史；智能体调用不改场景，而是出一张审批卡等人批（回归场景定义就是版本级检查的判据）。",
  input: z.object({
    project: Proj,
    code: z.string().min(1),
    name: z.string().min(1),
    source_task: z.string().optional().describe("来源缺陷编号"),
    remote_scenario: z.unknown().optional(),
    smoke_case: z.unknown().optional(),
    reason: z.string().optional().describe("为什么建 / 改（智能体提时写清楚）"),
    task: z.string().optional().describe("由哪个任务提出（智能体提时填）"),
  }),
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    return runWrite(ctx.deps.db, ctx.actor, { action: "scenario.upsert", projectId: p.id, requestId: ctx.requestId }, async (w): Promise<{ data: Record<string, unknown>; next: Next }> => {
      const src = i.source_task ? (await resolveTask(w.tx, i.source_task, p.key)).id : null;
      const ch = { op: "upsert" as const, code: i.code, name: i.name, source_task_id: src, remote_scenario: i.remote_scenario, smoke_case: i.smoke_case };
      if (ctx.actor.kind === "human") {
        const sc = await upsertScenario(w, p.id, ch, { reason: i.reason ?? null });
        return { data: { applied: true, scenario: sc, ...sc }, next: { text: `回归场景 ↺${sc.code} 已登记；要挂到规则上用 rule_upsert`, waiting_on: "none" as const } };
      }
      const taskId = i.task ? (await resolveTask(w.tx, i.task, p.key)).id : null;
      const card = await proposeScenarioChange(w, p.id, ch, i.reason ?? null, { taskId });
      return { data: { applied: false, card: card.code }, next: { text: `回归场景改动要人批：等人确认审批卡 ${card.code}`, waiting_on: "human" as const, command: `gix3 card ${card.code}` } };
    });
  },
});

export const scenarioRetire = defineTool({
  name: "scenario_retire",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: "停用回归场景（必填理由）。人调用直接生效并记历史；智能体调用出审批卡等人批。",
  input: z.object({ project: Proj, code: z.string(), reason: z.string().min(1), task: z.string().optional() }),
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    return runWrite(ctx.deps.db, ctx.actor, { action: "scenario.retire", projectId: p.id, requestId: ctx.requestId }, async (w): Promise<{ data: Record<string, unknown>; next: Next }> => {
      if (ctx.actor.kind === "human") {
        const sc = await retireScenario(w, p.id, i.code, i.reason);
        return { data: { applied: true, scenario: sc, ...sc }, next: { text: `回归场景 ↺${sc.code} 已停用；挂着它的规则要另行修改`, waiting_on: "none" as const } };
      }
      const taskId = i.task ? (await resolveTask(w.tx, i.task, p.key)).id : null;
      const card = await proposeScenarioChange(w, p.id, { op: "retire", code: i.code }, i.reason, { taskId });
      return { data: { applied: false, card: card.code }, next: { text: `停用回归场景要人批：等人确认审批卡 ${card.code}`, waiting_on: "human" as const, command: `gix3 card ${card.code}` } };
    });
  },
});

export const module = defineModule({ name: "rule", owner: "W1", tools: [ruleList, ruleUpsert, ruleRetire, ruleMatch, scenarioUpsert, scenarioRetire] });
export { activeRules };
