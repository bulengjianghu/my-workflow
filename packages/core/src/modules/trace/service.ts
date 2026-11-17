import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { actorText } from "../../domain/actor.ts";
import { Trace, type MustHave, type Project } from "../../domain/entities.ts";
import type { CheckCategory, TraceCategory } from "../../domain/enums.ts";
import type { LocalCommit } from "../../ports/git-local.ts";
import type { GlMr } from "../../ports/gitlab.ts";
import { GixError, notFound } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { createCard } from "../card/create.ts";
import type { CardHandler } from "../card/decide.ts";
import { pathHits } from "../rule/match.ts";
import { applyRuleChange, upsertScenario, type RuleChange } from "../rule/service.ts";
import { lockTask, taskById, type CardRow, type TaskRow } from "../task/repo.ts";
import { forgeOf } from "../../forge/index.ts";

/** 溯源与漏网回流（G11）：trace(file, line) → blame → 提交 → MR → 当时的任务 → 当时的检查项；归因四类。 */

export const CATEGORY_TEXT: Record<TraceCategory, string> = {
  missed_with_check: "有检查项仍漏",
  missing_check: "漏写检查项",
  preexisting: "原本就有",
  external: "外部变化",
};
/** 出审批卡 · 规则变更的两类（其余两类直接入档） */
export const CARDED = new Set<TraceCategory>(["missed_with_check", "missing_check"]);

export interface ChainStep {
  kind: "line" | "commit" | "mr" | "task" | "checks" | "stop";
  text: string;
  [k: string]: unknown;
}

async function blame(deps: ServiceDeps, project: Project, file: string, line: number, ref: string): Promise<{ commit: LocalCommit | null; via: "local" | "gitlab" }> {
  if (project.local_repo_path) {
    const c = await deps.ports.gitLocal.blameLine(project.local_repo_path, file, line, ref);
    if (c) return { commit: c, via: "local" };
  }
  const ranges = await forgeOf(deps, project).blame(project.gitlab_path, file, ref, { start: line, end: line });
  const r = ranges.find((x) => x.start <= line && x.end >= line) ?? ranges[0];
  return { commit: r ? { sha: r.commit.id, title: r.commit.title, authoredAt: r.commit.authored_date } : null, via: "gitlab" };
}

/** 走溯源链（不写库）：只读外部端口与库 */
export async function walkTrace(q: Queryable, deps: ServiceDeps, project: Project, file: string, line: number, ref?: string) {
  const chain: ChainStep[] = [{ kind: "line", text: `${file}:${line}`, file, line, ref: ref ?? project.default_branch }];
  const b = await blame(deps, project, file, line, ref ?? project.default_branch);
  if (!b.commit) {
    chain.push({ kind: "stop", text: "blame 没找到这一行（文件或行号不对，或本机仓库 / GitLab 都没有）" });
    return { chain, commit: null, mr: null as GlMr | null, origin: null as TaskRow | null, checks: [] as OriginCheck[] };
  }
  chain.push({ kind: "commit", text: `${b.commit.sha.slice(0, 8)} ${b.commit.title}`, sha: b.commit.sha, title: b.commit.title, authored_at: b.commit.authoredAt, via: b.via });
  const mrs = await forgeOf(deps, project).listMrsForCommit(project.gitlab_path, b.commit.sha);
  const mr = mrs.find((m) => m.state === "merged") ?? mrs[0] ?? null;
  if (!mr) {
    chain.push({ kind: "stop", text: "这个提交没有对应的合入请求（直接推到默认分支，或 GIX 之前的历史）" });
    return { chain, commit: b.commit, mr: null, origin: null, checks: [] };
  }
  chain.push({ kind: "mr", text: `!${mr.iid} ${mr.title}`, mr_iid: mr.iid, title: mr.title, merged_at: mr.merged_at, web_url: mr.web_url });
  const tm = await q.query<{ task_id: string }>("select task_id from task_mr where project_id = $1 and mr_iid = $2", [project.id, mr.iid]);
  if (!tm.rows[0]) {
    chain.push({ kind: "stop", text: `!${mr.iid} 不是经 GIX 的任务合入的（没有任务登记这个合入请求）` });
    return { chain, commit: b.commit, mr, origin: null, checks: [] };
  }
  const origin = await taskById(q, tm.rows[0].task_id);
  const coversFile = origin.impact_paths.some((g) => pathHits(g, file));
  chain.push({ kind: "task", text: `${origin.code} ${origin.title}`, task: origin.code, status: origin.status, impact_paths: origin.impact_paths, impact_covers_file: coversFile });
  const checks = await originChecks(q, origin.id);
  chain.push({
    kind: "checks",
    text: checks.length ? checks.map((c) => `${c.code} ${c.name}（${c.category}${c.last_state ? ` · ${c.last_state}` : ""}）`).join("；") : "当时没有检查项",
    checks,
  });
  return { chain, commit: b.commit, mr, origin, checks };
}

export interface OriginCheck {
  id: string;
  code: string;
  name: string;
  category: CheckCategory;
  run_when: string;
  status: string;
  last_state: string | null;
  evidence: number;
}

async function originChecks(q: Queryable, taskId: string): Promise<OriginCheck[]> {
  const r = await q.query(
    `select c.id, c.code, c.name, c.category, c.run_when, c.status,
            (select v.state from verdict v where v.check_id = c.id order by v.decided_at desc, v.id desc limit 1) as last_state,
            (select count(*)::int from evidence e where e.check_id = c.id) as evidence
       from "check" c where c.task_id = $1 order by c.status, c.code`,
    [taskId],
  );
  return r.rows as OriginCheck[];
}

/** 一条溯源落库：trace 行 + 执行节点「查来源」（K1：缺陷子步骤删了，trace 只是工具） */
export async function recordTrace(
  w: WriteScope,
  task: TaskRow,
  file: string,
  line: number,
  walked: Awaited<ReturnType<typeof walkTrace>>,
): Promise<Trace> {
  const r = await w.tx.query(
    `insert into trace(task_id, file, line, commit_sha, mr_iid, origin_task_id, origin_check_ids, chain, proposed_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [task.id, file, line, walked.commit?.sha ?? null, walked.mr?.iid ?? null, walked.origin?.id ?? null, walked.checks.map((c) => c.id), JSON.stringify(walked.chain), actorText(w.actor)],
  );
  const tr = Trace.parse(r.rows[0]);
  const summary = walked.chain.map((s) => s.text).join(" → ");
  await w.tx.query("insert into milestone(task_id, name, note, actor) values ($1, '查来源', $2, $3)", [task.id, summary, actorText(w.actor)]);
  w.emit({
    action: "trace.record",
    projectId: task.project_id,
    subjectType: "trace",
    subjectId: tr.id,
    payload: { task_id: task.id, task: task.code, file, line, commit: tr.commit_sha, mr_iid: tr.mr_iid, origin_task: walked.origin?.code ?? null, origin_checks: walked.checks.length },
  });
  return tr;
}

export async function traceById(q: Queryable, id: string): Promise<Trace> {
  const r = await q.query("select * from trace where id = $1", [id]);
  if (!r.rows[0]) throw notFound(`溯源记录 ${id}`, "先调 trace(file, line)");
  return Trace.parse(r.rows[0]);
}

export async function latestTrace(q: Queryable, taskId: string): Promise<Trace> {
  const r = await q.query("select * from trace where task_id = $1 order by created_at desc, id desc limit 1", [taskId]);
  if (!r.rows[0]) throw notFound("这个任务的溯源记录", "先调 trace(file, line) 走溯源链");
  return Trace.parse(r.rows[0]);
}

/* ───────── 归因 ───────── */

export interface Proposal {
  /** 回归场景（默认把复现场景挂成回归场景，编号 = 缺陷号） */
  scenario?: { name?: string; remote_scenario?: unknown; smoke_case?: unknown };
  /** 规则改动建议：给 rule_id = 在已有规则上加「必须有」；不给 = 新建规则（paths 默认取溯源的文件） */
  rule?: { rule_id?: string; paths?: string[]; must_have?: MustHave[]; run_when?: "pre_merge" | "post_merge" };
}

/** 回归场景编号 = 缺陷的 issue 号（如 #501，显示 ↺#501） */
const scenarioCode = (task: TaskRow) => task.code;

/** 复现场景 → 回归场景；名字默认取缺陷标题 */
async function ensureScenario(w: WriteScope, task: TaskRow, p: Proposal) {
  return upsertScenario(w, task.project_id, {
    code: scenarioCode(task),
    name: p.scenario?.name ?? task.title,
    source_task_id: task.id,
    remote_scenario: p.scenario?.remote_scenario,
    smoke_case: p.scenario?.smoke_case,
  });
}

async function setCategory(w: WriteScope, tr: Trace, category: TraceCategory | null, note: string | null): Promise<void> {
  await w.tx.query("update trace set category = $2, category_note = coalesce($3, category_note) where id = $1", [tr.id, category, note]);
}

/** 直接入档（原本就有 / 外部变化）：原本就有 → 自动补回归场景 */
export async function archiveAttribution(w: WriteScope, task: TaskRow, tr: Trace, category: TraceCategory, note: string, p: Proposal, via: { card?: string | null } = {}) {
  await setCategory(w, tr, category, note);
  const scenario = category === "preexisting" ? await ensureScenario(w, task, p) : null;
  w.emit({
    action: "trace.attribute",
    projectId: task.project_id,
    subjectType: "trace",
    subjectId: tr.id,
    payload: { task_id: task.id, task: task.code, category, note, direct: !via.card, card: via.card ?? null, scenario: scenario?.code ?? null, origin_task_id: tr.origin_task_id },
  });
  return { category, scenario: scenario?.code ?? null };
}

/**
 * 有检查项仍漏 / 漏写检查项 → 审批卡 · 规则变更（K1：归因卡并入审批卡；归因结论 + 溯源链就是这条规则变更的「为什么」）。
 * 默认把复现场景挂成回归场景（编号 = 缺陷 issue 号）；人确认后先补回归场景再改规则。
 */
export async function proposeAttributionApproval(w: WriteScope, deps: ServiceDeps, task: TaskRow, tr: Trace, category: TraceCategory, note: string, p: Proposal): Promise<CardRow> {
  const origin = tr.origin_task_id ? await taskById(w.tx, tr.origin_task_id) : null;
  const code = scenarioCode(task);
  const must: MustHave[] = [...(p.rule?.must_have ?? []), { category: "regression", scenario: code }];
  const reason = `归因：${task.code} ${CATEGORY_TEXT[category]}${tr.mr_iid ? `（引入于 !${tr.mr_iid}）` : ""}——${note}`;
  let change: RuleChange;
  let before: unknown = null;
  if (p.rule?.rule_id) {
    const cur = await w.tx.query<{ must_have: MustHave[]; paths: string[]; run_when: string; status: string }>("select must_have, paths, run_when, status from rule where id = $1 and project_id = $2", [p.rule.rule_id, task.project_id]);
    if (!cur.rows[0]) throw new GixError("not_found", `规则 ${p.rule.rule_id} 不存在`, "归因建议里的 rule_id 用 rule_list 查");
    before = cur.rows[0];
    const merged = [...cur.rows[0].must_have];
    for (const m of must) if (!merged.some((x) => x.category === m.category && (x.scenario ?? null) === (m.scenario ?? null))) merged.push(m);
    change = { op: "update", rule_id: p.rule.rule_id, must_have: merged, ...(p.rule.paths ? { paths: p.rule.paths } : {}), reason };
  } else change = { op: "create", paths: p.rule?.paths?.length ? p.rule.paths : [tr.file], must_have: must, run_when: p.rule?.run_when ?? "pre_merge", reason };
  const card = await createCard(w, {
    projectId: task.project_id,
    type: "approval",
    subjectType: "rule_change",
    subjectId: change.rule_id ?? null,
    reason: "other",
    reasonText: reason,
    title: `审批 · 归因后的规则变更 · ${task.code} ${task.title}${origin ? ` · 引入于 ${origin.code}${tr.mr_iid ? ` !${tr.mr_iid}` : ""}` : ""}`,
    payload: {
      change, before, proposed_by: `${w.actor.kind}:${w.actor.id}`, source_kind: "attribution",
      attribution: { task: task.code, task_id: task.id, trace_id: tr.id, category, category_label: CATEGORY_TEXT[category], note, chain: tr.chain, origin_task: origin?.code ?? null, file: tr.file, line: tr.line, scenario: { code, ...(p.scenario ?? {}) } },
    },
  });
  await w.tx.query("update trace set card_id = $2, category_note = $3 where id = $1", [tr.id, card.id, note]);
  w.emit({ action: "trace.propose", projectId: task.project_id, subjectType: "trace", subjectId: tr.id, payload: { task_id: task.id, task: task.code, category, card: card.code } });
  void deps;
  return card;
}

/** 归因来的审批卡落实（registerCardHandler("rule_change")，只处理 payload.attribution）：确认 → 归类入档、补回归场景、改规则；驳回 → 溯源记驳回 */
export const onAttributionApproval: CardHandler = async (w, _deps, card, input) => {
  const a = card.payload.attribution as { trace_id: string; category: TraceCategory; scenario: Proposal["scenario"] } | undefined;
  if (!a) return;
  const tr = await traceById(w.tx, a.trace_id);
  const task = await lockTask(w.tx, tr.task_id);
  if (input.decision === "reject") {
    await w.tx.query("update trace set category_note = $2 where id = $1", [tr.id, `审批卡 ${card.code} 驳回：${input.reason ?? ""}`]);
    w.emit({ action: "trace.reject", projectId: card.project_id, subjectType: "trace", subjectId: tr.id, payload: { task: task.code, card: card.code, reason: input.reason ?? null } });
    return;
  }
  if (input.decision !== "confirm") return;
  await setCategory(w, tr, a.category, `审批卡 ${card.code} 确认：${CATEGORY_TEXT[a.category]}`);
  const sc = await ensureScenario(w, task, { scenario: a.scenario });
  const rule = await applyRuleChange(w, card.project_id, card.payload.change as RuleChange, { cardId: card.id, sourceKind: "attribution" });
  w.emit({
    action: "trace.attribute",
    projectId: card.project_id,
    subjectType: "trace",
    subjectId: tr.id,
    payload: { task_id: task.id, task: task.code, category: a.category, note: tr.category_note, direct: false, card: card.code, scenario: sc.code, rule_id: rule.id, origin_task_id: tr.origin_task_id },
  });
};
