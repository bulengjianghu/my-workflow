import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { latestPlanDoc, planDocView, planHistory } from "../plan/service.ts";
import { ruleHitsFor, taskPaths } from "../rule/service.ts";
import { dependencies, projectById, taskRef, type TaskRow } from "../task/repo.ts";
import { taskStateOf } from "../task/state.ts";
import { asksOf, checkGroups, issueOf, milestonesOf, reviewRounds, startOf } from "../task/view.ts";
import type { RoundRow } from "./service.ts";
import { capabilitySummaries } from "../capability/service.ts";
import { localWorkGuide } from "../../forge/index.ts";

/**
 * 任务包（K1，X5）：领取时一次给齐智能体要的上下文——issue 原文、来源线索、最新方案档案、检查项及缺什么、规则要求、
 * 未结论审核意见、发问与回答、依赖、上一段汇报、能力目录摘要（K2：名称 + 一句话 + 怎么取全文）。
 * 不规定做法，只列「必须上报什么」。
 */

export const MUST_REPORT = [
  "plan_submit phase=start：领取后、动手前写开始档案（任务模型：现在 / 做完 / 不做 / 怎么算做到，每条标来源）；有推断或没回答的取舍就 ask_human（blocking）找人对齐。中途前提被推翻再写一版",
  "plan_submit：上报 / 更新方案档案（正文、影响范围、图解、放弃的方案），方案变了就再报一版",
  "checks_upsert：随时增改检查项；规则要求的 GIX 自动补、删不掉",
  "milestone：做到一个节点就报一下（名字自己起，如「复现完成」「方案 v2」「换模型复审」）",
  "ask_human：只在你自己认为必须找人时发问（blocking 先停下 / proceeding 先按建议做）",
  "round_report：这一段结束时汇报（做了什么、合入请求、证据位置、审核意见及结论）；GIX 按证据位置自己去取",
  "让合入门变绿：gate_check 看缺什么、补证据；合入由人做（GitLab 项目在 GitLab 点，本地托管项目见 forge.rules）",
];

export async function buildTaskPackage(q: Queryable, deps: ServiceDeps, task: TaskRow, round: RoundRow) {
  const p = await projectById(q, task.project_id);
  const ref = taskRef(p.key, task);
  const leads = await q.query("select l.code, l.kind, l.text, l.conclusion, l.source_type, l.source_ref from task_lead tl join lead l on l.id = tl.lead_id where tl.task_id = $1 order by l.no", [task.id]);
  const plan = await latestPlanDoc(q, task.id);
  const start = await startOf(q, task.id);
  const groups = await checkGroups(q, deps, task);
  const hits = await ruleHitsFor(q, task.project_id, await taskPaths(q, task.id));
  const prev = await q.query("select n, actor, end_kind, report, claimed_at, ended_at from round where task_id = $1 and n < $2 order by n desc limit 1", [task.id, round.n]);
  const review = await reviewRounds(q, task.id);
  const asks = await asksOf(q, task.id);
  const mrs = (await q.query("select mr_iid, source_branch, head_sha, state from task_mr where task_id = $1 order by mr_iid", [task.id])).rows;
  const last = prev.rows[0];
  const missing = groups.all.filter((c) => c.when === "pre_merge" && c.state !== "pass").map((c) => ({ code: c.code, name: c.name, state: c.state, reason: c.reason, hint: c.hint }));
  return {
    segment: { n: round.n, actor: round.actor, claimed_at: round.claimed_at, expires_at: round.expires_at, renew_every_minutes: deps.config.renewMinutes },
    task: { ref, project: p.key, issue_iid: task.issue_iid, title: task.title, kind: task.kind, status: task.status, ...(await taskStateOf(q, task)), summary: task.summary, scope: task.scope, priority: task.priority, severity: task.severity },
    issue: await issueOf(deps, p, task),
    leads: leads.rows,
    /** 开始门：最新开始档案的任务模型（没有为 null：先写开始档案）与它的检查项基线 */
    intent: start.intent,
    checks_baseline: start.checks_baseline,
    checks_diff: start.checks_diff,
    /** P1 开工约定：status confirmed（你确认过的）/ unreviewed（开工时智能体的理解，没人看过）/ pending（开始门卡等人）/ revoked；按它做，动到它要回开始门 */
    start_contract: start.contract,
    plan: plan ? planDocView(deps.config, p.key, task, plan) : null,
    plan_history: (await planHistory(q, task.id)).map((d) => planDocView(deps.config, p.key, task, d, false)),
    checks: groups.all,
    missing,
    rules: hits.map((h) => ({ rule_id: h.rule.id, paths: h.rule.paths, must_have: h.rule.must_have, run_when: h.rule.run_when, reason: h.rule.reason, matched: h.matched })),
    open_review_findings: review.findings.filter((f) => f.conclusion === "open").map((f) => ({ id: f.id, text: f.text, by_kind: f.by_kind, by: f.by, created_at: f.created_at })),
    asks: asks.map((a) => ({ code: a.code, question: a.question, mode: a.mode, status: a.status, answer: a.answer })),
    milestones: await milestonesOf(q, task.id),
    mrs,
    dependencies: await dependencies(q, task.id),
    last_segment: last ? { n: last.n, actor: last.actor, end_kind: last.end_kind, abnormal: last.end_kind !== "report", report: last.report, ended_at: last.ended_at } : null,
    /** K2 能力目录摘要（CI / Remote / 本机冒烟 / 人工）；全文用 capabilities 工具取 */
    capabilities: await capabilitySummaries(q, task.project_id, p.key),
    /** LF-D5：托管端；本地托管项目附分支 / worktree / 建合入请求 / 合入的约定 */
    forge: localWorkGuide(p, task) ?? { kind: "gitlab" as const },
    must_report: MUST_REPORT,
  };
}
