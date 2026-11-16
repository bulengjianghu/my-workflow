import { z } from "zod";
import type { ServiceDeps } from "../../context.ts";
import { allocNo } from "../../db/numbering.ts";
import { actorText } from "../../domain/actor.ts";
import { CardQuestion, type Lead, type Project } from "../../domain/entities.ts";
import { Severity, TaskKind, Tier } from "../../domain/enums.ts";
import { setStage } from "../../repo/task.ts";
import { GixError } from "../../tools/result.ts";
import { PortError } from "../../ports/index.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { createCard, voidPendingCards } from "../card/create.ts";
import { insertLead } from "../lead/index.ts";
import { ruleHitsFor, ruleTierOf } from "../rule/service.ts";
import { lockTask, projectById, resolveLead, resolveProject, resolveTask, TIER_LABEL, TIER_RANK, TaskRow, type CardRow } from "../task/repo.ts";

/** 立项：线索 → 立项草稿 → 立项卡（或按 G1 跳过直接建任务）→ 确认后建 / 关联 issue → stage=plan。 */

export const IssuePlan = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("create").describe("确认后新建 issue") }),
  z.object({
    mode: z.literal("link"),
    main: z.number().int().positive().describe("关联已有的主 issue #n"),
    related: z.array(z.number().int().positive()).optional().describe("另外标关联的 issue"),
    parent: z.number().int().positive().optional().describe("拆分出的任务：父 issue"),
  }),
]);
export type IssuePlan = z.infer<typeof IssuePlan>;

export const IntakeInput = z.object({
  project: z.string().optional().describe("项目 key；只登记一个项目时可省"),
  task: z.string().optional().describe("立项卡被打回「要改」后重写草稿时，填原任务编号"),
  kind: TaskKind,
  title: z.string().min(1).describe("任务标题（一句话）"),
  leads: z.array(z.string()).default([]).describe("并入的线索编号 L-n（合并多条就列多条）"),
  duplicates: z.array(z.object({ lead: z.string(), of: z.string() })).optional().describe("判为重复的线索：lead 是 of 的重复"),
  split_out: z.array(z.object({ text: z.string().min(1), kind: TaskKind })).optional().describe("拆出去另立的部分：各记成一条新线索（执行中发现）"),
  summary: z.string().min(1).describe("整合结论：合并了哪些、拆出了什么、现象 / 目标是什么"),
  scope: z.object({ do: z.array(z.string()).min(1), not: z.array(z.string()).default([]) }).describe("范围：做什么 / 不做什么"),
  priority: z.object({ level: z.enum(["high", "medium", "low"]), reason: z.string().min(1) }).describe("轻重缓急与理由（缺陷写严重度 × 频率）"),
  severity: Severity.optional().describe("缺陷严重度：severe 严重 / online_regression 线上回归 → 跳过立项卡"),
  paths: z.array(z.string()).default([]).describe("看过代码后判断会改到的路径 / glob（算规则档）"),
  tier_suggested: Tier.optional().describe("建议档；只能等于或高于规则档"),
  tier_reason: z.string().optional().describe("建议档高于规则档时必填理由"),
  depends_on: z.array(z.string()).optional().describe("依赖的任务编号（要等它合入）"),
  issue: IssuePlan,
  questions: z.array(CardQuestion.omit({ preselected: true })).max(2).optional().describe("范围题 0–2 个（选项 + 建议与理由，不预选）"),
  decided_reason: z.string().optional().describe("人在对话里明说就做时，照抄人的原话（跳过立项卡）"),
});
export type IntakeInput = z.infer<typeof IntakeInput>;

const TIER_OPTIONS = (["large", "medium", "small", "tiny"] as const).map((t) => ({ id: t, label: `${TIER_LABEL[t]}档` }));

export interface IntakeResult {
  task: TaskRow;
  skipped: boolean;
  skipped_reason: string | null;
  card: CardRow | null;
  split_leads: string[];
  issue: IssueResult | null;
}

/** issue 处理结果；pending = GitLab 不可达，记「待建」由在途对账重试（M-6） */
export interface IssueResult {
  iid: number | null;
  url: string | null;
  pending?: boolean;
  error?: string;
}

/**
 * 建 issue（新建）或关联已有 issue，写 task_issue。GitLab 不可达（PortError）时不回滚：记 task_issue_pending「待建」，
 * 事件 task.issue_pending，由在途对账 retryPendingIssues 重试（M-6，W3-D12）。
 */
export async function applyIssuePlan(w: WriteScope, deps: ServiceDeps, project: Project, task: TaskRow, plan: IssuePlan, body: string): Promise<IssueResult> {
  try {
    const r = await applyIssuePlanNow(w, deps, project, task, plan, body);
    await w.tx.query("delete from task_issue_pending where task_id = $1", [task.id]);
    return r;
  } catch (e) {
    if (!(e instanceof PortError)) throw e;
    await w.tx.query(
      `insert into task_issue_pending(task_id, plan, body, last_error) values ($1,$2,$3,$4)
       on conflict (task_id) do update set plan = excluded.plan, body = excluded.body, last_error = excluded.last_error, updated_at = now()`,
      [task.id, JSON.stringify(plan), body, e.message],
    );
    w.emit({ action: "task.issue_pending", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, mode: plan.mode, error: e.message } });
    return { iid: null, url: null, pending: true, error: e.message };
  }
}

/** 在途对账重试「待建」issue：成功 → 写 task_issue、删待建、记 task.issue_late；失败 → 记次数与错误 */
export async function retryPendingIssues(w: WriteScope, deps: ServiceDeps, project: Project): Promise<{ created: string[]; failed: string[] }> {
  const rows = await w.tx.query<{ task_id: string; plan: IssuePlan; body: string }>(
    "select p.task_id, p.plan, p.body from task_issue_pending p join task t on t.id = p.task_id where t.project_id = $1 for update of p",
    [project.id],
  );
  const created: string[] = [];
  const failed: string[] = [];
  for (const row of rows.rows) {
    const task = await lockTask(w.tx, row.task_id);
    try {
      const r = await applyIssuePlanNow(w, deps, project, task, row.plan, row.body);
      await w.tx.query("delete from task_issue_pending where task_id = $1", [task.id]);
      w.emit({ action: "task.issue_late", projectId: project.id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, main: r.iid } });
      created.push(task.code);
    } catch (e) {
      if (!(e instanceof PortError)) throw e;
      await w.tx.query("update task_issue_pending set attempts = attempts + 1, last_error = $2, updated_at = now() where task_id = $1", [task.id, e.message]);
      failed.push(task.code);
    }
  }
  return { created, failed };
}

async function applyIssuePlanNow(w: WriteScope, deps: ServiceDeps, project: Project, task: TaskRow, plan: IssuePlan, body: string): Promise<IssueResult & { iid: number }> {
  await w.tx.query("delete from task_issue where task_id = $1", [task.id]);
  if (plan.mode === "create") {
    const issue = await deps.ports.gitlab.createIssue(project.gitlab_path, { title: `${task.code} ${task.title}`, description: body, labels: ["gix", task.kind === "defect" ? "bug" : "feature"] });
    await w.tx.query("insert into task_issue(task_id, role, issue_iid, issue_url) values ($1, 'main', $2, $3)", [task.id, issue.iid, issue.web_url]);
    w.emit({ action: "task.issue", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, mode: "create", main: issue.iid } });
    return { iid: issue.iid, url: issue.web_url };
  }
  const main = await deps.ports.gitlab.getIssue(project.gitlab_path, plan.main);
  if (!main) throw new GixError("bad_input", `GitLab 上没有 issue #${plan.main}`, "核对 issue 号，或改成新建 issue");
  await w.tx.query("insert into task_issue(task_id, role, issue_iid, issue_url) values ($1, 'main', $2, $3)", [task.id, main.iid, main.web_url]);
  for (const iid of plan.related ?? []) await w.tx.query("insert into task_issue(task_id, role, issue_iid) values ($1, 'related', $2) on conflict do nothing", [task.id, iid]);
  if (plan.parent) await w.tx.query("insert into task_issue(task_id, role, issue_iid) values ($1, 'parent', $2) on conflict do nothing", [task.id, plan.parent]);
  w.emit({ action: "task.issue", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, mode: "link", main: main.iid, related: plan.related ?? [], parent: plan.parent ?? null } });
  return { iid: main.iid, url: main.web_url };
}

function issueBody(task: TaskRow, leads: Lead[]): string {
  const lines = [task.summary ?? "", "", "**做什么**", ...(task.scope.do ?? []).map((x) => `- ${x}`)];
  if (task.scope.not?.length) lines.push("", "**不做什么**", ...task.scope.not.map((x) => `- ${x}`));
  if (leads.length) lines.push("", "**来自线索**", ...leads.map((l) => `- ${l.code}（${l.source_type}）：${l.text}${l.source_ref ? ` ${l.source_ref}` : ""}`));
  lines.push("", `（GIX ${task.code} 建）`);
  return lines.join("\n");
}

export async function taskLeads(w: WriteScope, taskId: string): Promise<Lead[]> {
  const r = await w.tx.query("select l.* from task_lead tl join lead l on l.id = tl.lead_id where tl.task_id = $1 order by l.no", [taskId]);
  return r.rows as Lead[];
}

export async function intakeDraft(w: WriteScope, deps: ServiceDeps, i: IntakeInput): Promise<IntakeResult> {
  const tx = w.tx;
  let task: TaskRow | null = i.task ? await resolveTask(tx, i.task, i.project) : null;
  const project = task ? await projectById(tx, task.project_id) : await resolveProject(tx, i.project);
  if (task) {
    task = await lockTask(tx, task.id);
    if (task.stage !== "intake") throw new GixError("bad_input", `${task.code} 已过立项（${task.stage}）`, "只有还在立项格的任务能重写立项草稿");
    if (task.kind !== i.kind) throw new GixError("bad_input", "重写立项草稿不能改需求 / 缺陷类型", "类型错了就「不做」后重新立项");
  }

  // 线索
  const leads: Lead[] = [];
  for (const code of i.leads) {
    const l = await resolveLead(tx, code, project.key);
    if (l.project_id !== project.id) throw new GixError("bad_input", `${l.code} 不是本项目的线索`, "只能并入同项目线索");
    const mine = task && l.merged_into === task.id;
    if (l.status !== "pending" && !mine) throw new GixError("lead_not_pending", `${l.code} 已是「${l.status}」`, "只能并入待立项的线索；用 lead_list 看状态");
    leads.push(l);
  }
  // 规则档与建议档（只升不降）
  const hits = await ruleHitsFor(tx, project.id, i.paths);
  const rule = ruleTierOf(hits);
  const suggested = i.tier_suggested ?? rule.tier;
  if (TIER_RANK[suggested] < TIER_RANK[rule.tier])
    throw new GixError("tier_below_rule", `建议档 ${TIER_LABEL[suggested]} 低于规则档 ${TIER_LABEL[rule.tier]}`, "档位只升不降：建议档至少等于规则档");
  if (suggested !== rule.tier && !i.tier_reason) throw new GixError("bad_input", "建议档高于规则档要写理由", "填 tier_reason");
  // 依赖
  const deps2: TaskRow[] = [];
  for (const d of i.depends_on ?? []) deps2.push(await resolveTask(tx, d, project.key));
  // G1 跳过立项卡
  const skip: string[] = [];
  const decidedLeads = leads.filter((l) => l.decided).map((l) => l.code);
  if (decidedLeads.length) skip.push(`线索 ${decidedLeads.join("、")} 已决定做`);
  if (i.decided_reason) skip.push(`人已明说就做：「${i.decided_reason}」`);
  if (i.kind === "defect" && i.severity === "severe") skip.push("严重缺陷");
  if (i.kind === "defect" && i.severity === "online_regression") skip.push("线上回归缺陷");
  if (i.issue.mode === "link") {
    // GitLab 不可达时查不到是否已排期，按没排期处理（M-6）
    const iss = await deps.ports.gitlab.getIssue(project.gitlab_path, i.issue.main).catch((e) => {
      if (e instanceof PortError) return null;
      throw e;
    });
    if (iss?.milestone) skip.push(`GitLab 上已排期 issue #${iss.iid}（${iss.milestone}）`);
  }
  if (suggested === "tiny") skip.push("极小档：规则免确认");
  const skipReason = skip.length ? skip.join("；") : null;

  const fields = [i.title, suggested, suggested === rule.tier ? "rule_default" : "raised", suggested === rule.tier ? rule.reason : i.tier_reason!, i.severity ?? null,
    i.summary, JSON.stringify(i.scope), i.priority.level, i.priority.reason, rule.tier, skipReason, i.paths] as const;
  if (task) {
    const r = await tx.query(
      `update task set title=$2, tier=$3, tier_source=$4, tier_reason=$5, severity=$6, summary=$7, scope=$8, priority=$9, priority_reason=$10, rule_tier=$11,
         intake_skipped_reason=$12, impact_paths=$13, updated_at=now() where id=$1 returning *`,
      [task.id, ...fields],
    );
    task = TaskRow.parse(r.rows[0]);
    await tx.query("delete from task_dependency where task_id = $1", [task.id]);
    await voidPendingCards(w, task, ["intake"], "立项草稿重写");
  } else {
    const { no, code } = await allocNo(tx, project.id, i.kind === "defect" ? "B" : "R");
    const r = await tx.query(
      `insert into task(project_id, no, code, kind, title, tier, tier_source, tier_reason, severity, summary, scope, priority, priority_reason, rule_tier,
                        intake_skipped_reason, impact_paths, stage, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'intake',$17) returning *`,
      [project.id, no, code, i.kind, ...fields, actorText(w.actor)],
    );
    task = TaskRow.parse(r.rows[0]);
    w.emit({ action: "task.create", projectId: project.id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: code, kind: i.kind, tier: suggested, rule_tier: rule.tier, leads: leads.map((l) => l.code), skipped: skipReason } });
  }
  for (const d of deps2) {
    if (d.id === task.id) throw new GixError("bad_input", "任务不能依赖自己", "depends_on 去掉自己");
    await tx.query("insert into task_dependency(task_id, depends_on) values ($1, $2) on conflict do nothing", [task.id, d.id]);
  }
  for (const l of leads) {
    await tx.query("insert into task_lead(task_id, lead_id) values ($1, $2) on conflict do nothing", [task.id, l.id]);
    await tx.query("update lead set status = 'merged', merged_into = $2, updated_at = now() where id = $1", [l.id, task.id]);
    w.emit({ action: "lead.merge", projectId: project.id, subjectType: "lead", subjectId: l.id, payload: { lead: l.code, task_id: task.id, task: task.code } });
  }
  for (const d of i.duplicates ?? []) {
    const a = await resolveLead(tx, d.lead, project.key);
    const b = await resolveLead(tx, d.of, project.key);
    await tx.query("update lead set duplicate_of = $2 where id = $1", [a.id, b.id]);
    w.emit({ action: "lead.mark_duplicate", projectId: project.id, subjectType: "lead", subjectId: a.id, payload: { lead: a.code, of: b.code, task_id: task.id } });
  }
  const split: string[] = [];
  for (const s of i.split_out ?? []) split.push((await insertLead(w, project.id, { kind: s.kind, text: s.text, source_type: "during_work", source_ref: `${task.code} 立项时拆出` })).code);

  const allLeads = await taskLeads(w, task.id);
  if (skipReason) {
    const issue = await applyIssuePlan(w, deps, project, task, i.issue, issueBody(task, allLeads));
    await setStage(w, task, "plan", `立项免确认：${skipReason}`);
    return { task: { ...task, stage: "plan" }, skipped: true, skipped_reason: skipReason, card: null, split_leads: split, issue };
  }
  const tierQ = {
    id: "tier",
    text: `档位（规则 ${TIER_LABEL[rule.tier]}档；只能等于或高于规则档）`,
    options: TIER_OPTIONS.filter((o) => TIER_RANK[o.id] >= TIER_RANK[rule.tier]), // F3-D3：只列不低于规则档的
    preselected: rule.tier,
    ...(suggested !== rule.tier ? { suggestion: { option: suggested, reason: i.tier_reason! } } : {}),
  };
  const card = await createCard(w, {
    projectId: project.id,
    taskId: task.id,
    type: "intake",
    subjectType: "intake",
    subjectId: task.id,
    title: `${task.code} ${task.title}`,
    questions: [...(i.questions ?? []), tierQ],
    payload: {
      leads: allLeads.map((l) => ({ code: l.code, kind: l.kind, text: l.text, source_type: l.source_type, source_ref: l.source_ref, recorder: l.recorder, created_at: l.created_at, duplicate_of: l.duplicate_of })),
      summary: i.summary,
      merged: allLeads.map((l) => l.code),
      split_out: split,
      duplicates: i.duplicates ?? [],
      scope: i.scope,
      priority: i.priority,
      severity: i.severity ?? null,
      tier: { rule: rule.tier, rule_reason: rule.reason, suggested, reason: i.tier_reason ?? null, hits: hits.map((h) => ({ rule_id: h.rule.id, paths: h.rule.paths, tier: h.rule.tier, matched: h.matched })) },
      issue: i.issue,
      depends_on: deps2.map((d) => ({ code: d.code, title: d.title, stage: d.stage, merged: ["merge", "accept", "done"].includes(d.stage) })),
    },
  });
  return { task, skipped: false, skipped_reason: null, card, split_leads: split, issue: null };
}

/** 立项卡确认：定档位（只升不降，上调写理由）→ 建 / 关联 issue → stage=plan。 */
export async function confirmIntake(w: WriteScope, deps: ServiceDeps, card: CardRow, answers: Record<string, string>, reason: string | null): Promise<{ issue: IssueResult }> {
  const task = await lockTask(w.tx, card.task_id!);
  const p = card.payload as { tier: { rule: z.infer<typeof Tier>; suggested: z.infer<typeof Tier>; reason: string | null }; issue: IssuePlan };
  const chosen = Tier.parse(answers.tier ?? p.tier.rule);
  if (TIER_RANK[chosen] < TIER_RANK[p.tier.rule]) throw new GixError("tier_below_rule", `档位不能低于规则档 ${TIER_LABEL[p.tier.rule]}`, "选规则档或更高");
  let tierReason: string | null = null;
  if (chosen !== p.tier.rule) {
    tierReason = chosen === p.tier.suggested && p.tier.reason ? p.tier.reason : reason;
    if (!tierReason) throw new GixError("bad_input", "档位高于规则档要写理由", "decide 时带 reason");
  }
  const r = await w.tx.query("update task set tier = $2, tier_source = $3, tier_reason = coalesce($4, tier_reason), updated_at = now() where id = $1 returning *", [
    task.id, chosen, chosen === p.tier.rule ? "rule_default" : "raised", tierReason,
  ]);
  const t2 = TaskRow.parse(r.rows[0]);
  const project = await projectById(w.tx, task.project_id);
  const issue = await applyIssuePlan(w, deps, project, t2, p.issue, issueBody(t2, await taskLeads(w, task.id)));
  await setStage(w, t2, "plan", `立项卡 ${card.code} 确认`);
  return { issue };
}

/** 立项卡「先放着」/「不做」：任务 shelved / dropped，线索 parked / rejected。 */
export async function closeIntake(w: WriteScope, card: CardRow, decision: "shelve" | "reject", reason: string | null): Promise<void> {
  const task = await lockTask(w.tx, card.task_id!);
  await w.tx.query(`update lead set status = $2, withdraw_reason = coalesce($3, withdraw_reason), updated_at = now() where merged_into = $1`, [
    task.id, decision === "shelve" ? "parked" : "rejected", reason,
  ]);
  await setStage(w, task, decision === "shelve" ? "shelved" : "dropped", `立项卡 ${card.code}：${decision === "shelve" ? "先放着" : "不做"}${reason ? ` · ${reason}` : ""}`);
}
