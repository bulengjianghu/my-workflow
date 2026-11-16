import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import type { Actor } from "../../domain/actor.ts";
import { actorText } from "../../domain/actor.ts";
import type { RoundKind } from "../../domain/enums.ts";
import { setStage } from "../../repo/task.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { explainUrl } from "../plan/explain.ts";
import { latestPlan, latestVerify } from "../plan/service.ts";
import { CATEGORY_LABEL } from "../rule/match.ts";
import { missingByRule, ruleHitsFor, taskPaths } from "../rule/service.ts";
import { CARD_TYPE_LABEL } from "../task/next.ts";
import { dependencies, issuesOf, lockTask, pendingCards, TIER_LABEL, type TaskRow } from "../task/repo.ts";

/** 领取轮次（G4）：claim / renew / release / report 与接手资料 handoff。 */

export interface RoundRow {
  id: string;
  task_id: string;
  n: number;
  kind: RoundKind;
  actor: string;
  session_id: string | null;
  claimed_at: string;
  expires_at: string;
  renewed_at: string | null;
  ended_at: string | null;
  end_kind: "report" | "release" | "expired" | null;
  report: Record<string, unknown> | null;
}

const KIND_LABEL: Record<string, string> = { implement: "实现", fix: "修复", rework: "返工", plan: "方案", intake: "立项", release_check: "版本级检查" };
export const roundKindLabel = (k: string, stage?: string) => (k === "plan" && stage === "verify_design" ? "验证设计" : KIND_LABEL[k] ?? k);

/** 轮次的身份：智能体按入参会话 id（MCP 拿不到会话头，W0-D5），人按自己 */
export function roundActor(ctx: Actor, sessionId?: string | null): Actor {
  if (ctx.kind === "agent") {
    const id = sessionId?.trim() || (ctx.id !== "anonymous" ? ctx.id : "");
    if (!id) throw new GixError("need_session_id", "智能体领取 / 汇报要带 sessionId", "入参加 sessionId（当前 Claude Code 会话 id）");
    return { kind: "agent", id };
  }
  return ctx;
}

async function activeRound(q: Queryable, taskId: string): Promise<RoundRow | null> {
  const r = await q.query("select * from round where task_id = $1 and ended_at is null", [taskId]);
  return (r.rows[0] as RoundRow | undefined) ?? null;
}

const CLAIMABLE = ["intake", "plan", "verify_design", "implement", "review_verify"];

export async function claimRound(w: WriteScope, deps: ServiceDeps, taskId: string): Promise<{ round: RoundRow; resumed: boolean; expired_previous: number | null }> {
  const task = await lockTask(w.tx, taskId);
  const who = actorText(w.actor);
  const cards = await pendingCards(w.tx, task.id);
  if (cards.length) {
    const c = cards[0]!;
    throw new GixError("awaiting_card", `${task.code} 在等人确认 ${c.code}（${CARD_TYPE_LABEL[c.type]}），现在不能领`, `等人确认 ${c.code} 后再领取；人可用 gix3 card ${c.code} 查看、gix3 decide ${c.code} 拍板`, { card: c.code });
  }
  // F1-8：合入阶段但合入请求没真合入（旧数据：门判通过曾推进到 merge；或合入失败）→ 可领返工
  const mergeRework = task.stage === "merge" && !(await w.tx.query("select 1 from task_mr where task_id = $1 and state = 'merged' limit 1", [task.id])).rows.length;
  if (!CLAIMABLE.includes(task.stage) && !mergeRework) throw new GixError("not_claimable", `${task.code} 在「${task.stage}」，不是智能体干活的阶段`, "合入、验收等证据；已完成 / 不做 / 先放着的任务不能领");
  if (task.stage === "intake") {
    const last = await w.tx.query("select status from card where task_id = $1 and type = 'intake' order by no desc limit 1", [task.id]);
    if (last.rows[0]?.status !== "revise") throw new GixError("not_claimable", `${task.code} 在立项格，没有要改的立项草稿`, "立项草稿用 intake_draft 写，不用领取");
  }
  const now = deps.now();
  const cur = await activeRound(w.tx, task.id);
  let expiredPrev: number | null = null;
  if (cur) {
    if (cur.actor === who) return { round: cur, resumed: true, expired_previous: null };
    if (Date.parse(cur.expires_at) > now.getTime())
      throw new GixError("round_busy", `${task.code} 第 ${cur.n} 轮在途（${cur.actor}），${cur.expires_at} 到期`, "同一任务同时只能一轮；等对方汇报 / 释放，或到期后再领");
    await w.tx.query("update round set ended_at = expires_at, end_kind = 'expired' where id = $1", [cur.id]);
    w.emit({ action: "round.expire", projectId: task.project_id, subjectType: "round", subjectId: cur.id, payload: { task_id: task.id, task: task.code, n: cur.n, actor: cur.actor } });
    expiredPrev = cur.n;
  }
  const prev = await w.tx.query<{ n: number; implemented: boolean; has_mr: boolean }>(
    `select coalesce(max(n), 0)::int as n, coalesce(bool_or(kind in ('implement','fix','rework')), false) as implemented,
            exists(select 1 from task_mr where task_id = $1) as has_mr from round where task_id = $1`,
    [task.id],
  );
  const { n: lastN, implemented, has_mr } = prev.rows[0]!;
  // F3-D1：做过实现 / 修复轮但还没登记合入请求（外网建不了 MR 等）→ 仍是实现 / 修复的继续，不算返工
  const kind: RoundKind =
    task.stage === "intake" ? "intake"
    : task.stage === "plan" || task.stage === "verify_design" ? "plan"
    : task.stage === "review_verify" || mergeRework || (implemented && has_mr) ? "rework"
    : task.kind === "defect" ? "fix" : "implement";
  if (task.stage === "review_verify" || mergeRework) await setStage(w, task, "implement", mergeRework ? "领取返工轮（合入请求还没合入）" : "领取返工轮");
  const expires = new Date(now.getTime() + deps.config.claimMinutes * 60000);
  const r = await w.tx.query(
    "insert into round(task_id, n, kind, actor, session_id, claimed_at, expires_at) values ($1,$2,$3,$4,$5,$6,$7) returning *",
    [task.id, lastN + 1, kind, who, w.actor.kind === "agent" ? w.actor.id : null, now.toISOString(), expires.toISOString()],
  );
  const round = r.rows[0] as RoundRow;
  w.emit({ action: "round.claim", projectId: task.project_id, subjectType: "round", subjectId: round.id, payload: { task_id: task.id, task: task.code, n: round.n, kind, actor: who, expires_at: round.expires_at, stage: task.stage } });
  return { round, resumed: false, expired_previous: expiredPrev };
}

async function myRound(w: WriteScope, task: TaskRow): Promise<RoundRow> {
  const cur = await activeRound(w.tx, task.id);
  const who = actorText(w.actor);
  if (!cur) throw new GixError("no_active_round", `${task.code} 没有在途轮次`, `先领取：领取 GIX 任务 ${task.code}`);
  if (cur.actor !== who) throw new GixError("not_your_round", `${task.code} 第 ${cur.n} 轮是 ${cur.actor} 领的`, "只能续期 / 释放 / 汇报自己领的轮次；sessionId 要和领取时一致");
  return cur;
}

export async function renewRound(w: WriteScope, deps: ServiceDeps, taskId: string): Promise<RoundRow> {
  const task = await lockTask(w.tx, taskId);
  const cur = await myRound(w, task);
  const now = deps.now();
  if (Date.parse(cur.expires_at) <= now.getTime())
    throw new GixError("round_expired", `${task.code} 第 ${cur.n} 轮已在 ${cur.expires_at} 到期`, `重新领取：领取 GIX 任务 ${task.code}（会拿到最新接手资料）`);
  const expires = new Date(now.getTime() + deps.config.claimMinutes * 60000);
  const r = await w.tx.query("update round set expires_at = $2, renewed_at = $3 where id = $1 returning *", [cur.id, expires.toISOString(), now.toISOString()]);
  w.emit({ action: "round.renew", projectId: task.project_id, subjectType: "round", subjectId: cur.id, payload: { task_id: task.id, task: task.code, n: cur.n, expires_at: expires.toISOString() } });
  return r.rows[0] as RoundRow;
}

export async function releaseRound(w: WriteScope, deps: ServiceDeps, taskId: string, reason: string): Promise<RoundRow> {
  const task = await lockTask(w.tx, taskId);
  const cur = await myRound(w, task);
  const r = await w.tx.query("update round set ended_at = $2, end_kind = 'release', report = $3 where id = $1 returning *", [cur.id, deps.now().toISOString(), JSON.stringify({ released_reason: reason })]);
  w.emit({ action: "round.release", projectId: task.project_id, subjectType: "round", subjectId: cur.id, payload: { task_id: task.id, task: task.code, n: cur.n, reason } });
  return r.rows[0] as RoundRow;
}

export interface ReportInput {
  done: string;
  decisions?: string[];
  remaining?: string;
  mr_url?: string;
  mr_iid?: number;
  source_branch?: string;
  head_sha?: string;
  changed_paths?: string[];
  evidence?: Array<string | Record<string, unknown>>;
  review_findings?: Array<{ text: string; by_kind: "model" | "human"; by: string; conclusion: "open" | "fixed" | "wont_fix" | "out_of_scope"; detail?: string; fix_commit?: string; lead?: string }>;
  log?: string;
  cost?: Record<string, unknown>;
}

export async function reportRound(w: WriteScope, deps: ServiceDeps, taskId: string, i: ReportInput): Promise<{ round: RoundRow; stage: string }> {
  let task = await lockTask(w.tx, taskId);
  const cur = await myRound(w, task);
  const r = await w.tx.query("update round set ended_at = $2, end_kind = 'report', report = $3 where id = $1 returning *", [cur.id, deps.now().toISOString(), JSON.stringify(i)]);
  if (i.mr_iid) {
    // F2-1：MR 已登记在别的任务上——那个任务还没关（非 done / dropped）或 MR 已合入 → 拒；改挂只能人用 mr_reassign
    const owner = await w.tx.query<{ code: string; stage: string; state: string }>(
      "select t.code, t.stage, m.state from task_mr m join task t on t.id = m.task_id where m.project_id = $1 and m.mr_iid = $2 and m.task_id <> $3 for update of m",
      [task.project_id, i.mr_iid, task.id],
    );
    const o = owner.rows[0];
    if (o && (!["done", "dropped"].includes(o.stage) || o.state === "merged"))
      throw new GixError(
        "bad_input",
        `MR !${i.mr_iid} 已登记在 ${o.code}（${o.state === "merged" ? "已合入" : o.stage}），不能改挂到 ${task.code}`,
        `MR !${i.mr_iid} 属于 ${o.code}；确实挂错了要人处理：人用 mr_reassign（project, mr_iid: ${i.mr_iid}, task: ${task.code}, reason）改挂。本次汇报先不带 mr_iid，或给 ${task.code} 另建合入请求`,
        { task: o.code },
      );
    await w.tx.query(
      `insert into task_mr(project_id, mr_iid, task_id, source_branch, head_sha) values ($1,$2,$3,$4,$5)
       on conflict (project_id, mr_iid) do update set task_id = excluded.task_id, source_branch = coalesce(excluded.source_branch, task_mr.source_branch),
         head_sha = coalesce(excluded.head_sha, task_mr.head_sha), updated_at = now()`,
      [task.project_id, i.mr_iid, task.id, i.source_branch ?? null, i.head_sha ?? null],
    );
    if (task.stage === "implement") {
      await setStage(w, task, "review_verify", `第 ${cur.n} 轮汇报：合入请求 !${i.mr_iid}`);
      task = { ...task, stage: "review_verify" };
    }
  }
  w.emit({
    action: "round.report",
    projectId: task.project_id,
    subjectType: "round",
    subjectId: cur.id,
    payload: { task_id: task.id, task: task.code, n: cur.n, kind: cur.kind, mr_iid: i.mr_iid ?? null, evidence: (i.evidence ?? []).length, review_findings: (i.review_findings ?? []).length, decisions: (i.decisions ?? []).length, duration_ms: deps.now().getTime() - Date.parse(cur.claimed_at), cost: i.cost ?? null },
  });
  return { round: r.rows[0] as RoundRow, stage: task.stage };
}

/** F2-1：人把 MR 改挂到另一个任务（智能体的 round_report 不许改挂未关闭任务的 MR） */
export async function reassignMr(w: WriteScope, task: TaskRow, mrIid: number, reason: string): Promise<{ mr_iid: number; from: string | null; to: string }> {
  const cur = await w.tx.query<{ code: string; task_id: string }>(
    "select t.code, m.task_id from task_mr m join task t on t.id = m.task_id where m.project_id = $1 and m.mr_iid = $2 for update of m",
    [task.project_id, mrIid],
  );
  const from = cur.rows[0]?.code ?? null;
  if (cur.rows[0]?.task_id === task.id) throw new GixError("bad_input", `MR !${mrIid} 已经登记在 ${task.code}`, "不用改挂");
  await w.tx.query(
    `insert into task_mr(project_id, mr_iid, task_id) values ($1,$2,$3)
     on conflict (project_id, mr_iid) do update set task_id = excluded.task_id, updated_at = now()`,
    [task.project_id, mrIid, task.id],
  );
  w.emit({ action: "task_mr.reassign", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, mr_iid: mrIid, from, to: task.code, reason } });
  return { mr_iid: mrIid, from, to: task.code };
}

/* ───────── 接手资料 ───────── */

function todoOf(task: TaskRow, kind: RoundKind, hasLockedPlan: boolean): string[] {
  const report = "这一轮结束必须 round_report：做了什么、新增决策、还剩什么、证据位置（CI pipeline / Remote runId / 冒烟报告路径）、审核意见及结论";
  switch (kind) {
    case "intake":
      return ["按立项卡「要改」意见重写立项草稿：intake_draft（带 task）", "不要自己确认，等人拍板"];
    case "plan": {
      const steps: string[] = [];
      if (task.kind === "defect") steps.push("先复现：defect_update reproduce（判据 + 结果 + 场景）；复现不了记 observing", "找根因：defect_update root_cause（位置 file:line）");
      if (task.stage === "verify_design" || (task.tier === "large" && hasLockedPlan))
        steps.push("方案已锁定：写验证设计 verify_submit（检查项六类、判据、测试草稿 10–20 行），对照规则缺项补上");
      else if (task.tier === "large") steps.push("写方案 + 方案图解：plan_submit（大档先出方案卡，确认后再写验证设计）");
      else if (task.tier === "medium") steps.push("写方案 + 方案图解：plan_submit", "写验证设计 + 验证图解：verify_submit（之后出方案与验证卡）");
      else steps.push("方案可简写（plan_submit，不出方案卡）", "写验证设计 + 验证图解：verify_submit");
      steps.push("把卡原样摆给人确认（gix-decide），不得替人选", report);
      return steps;
    }
    case "rework":
      return ["先处理未结论的审核意见与缺项（见 open_review_findings / missing_by_rule）", "测试改了会出「测试有改动」卡；方案要变先 plan_submit", report];
    default:
      return ["先推测试：照测试草稿写正式测试，先红在判断条件上（GIX 取 CI 时锁定测试指纹）", "再推修复，建合入请求", "真机项走 gix-verify：先登记再跑，跑完把 runId 交给 GIX", report];
  }
}

export async function buildHandoff(q: Queryable, deps: ServiceDeps, task: TaskRow, round: RoundRow) {
  const leads = await q.query("select l.code, l.kind, l.text, l.source_type, l.source_ref from task_lead tl join lead l on l.id = tl.lead_id where tl.task_id = $1 order by l.no", [task.id]);
  const lockedPlan = await latestPlan(q, task.id, "locked");
  const lockedVerify = await latestVerify(q, task.id, "locked");
  const latestP = await latestPlan(q, task.id);
  const latestV = await latestVerify(q, task.id);
  const checks = await q.query(
    `select c.code, c.name, c.category, s.code as scenario_ref, c.run_when as "when", c.required_level, c.criteria, c.needs_red_first, c.test_draft, c.test_fingerprint, c.fingerprint_locked_at, (c.from_rule_id is not null) as from_rule
     from "check" c left join regression_scenario s on s.id = c.scenario_id where c.task_id = $1 and c.status = 'active' order by c.code`,
    [task.id],
  );
  const hits = await ruleHitsFor(q, task.project_id, await taskPaths(q, task.id));
  const prev = await q.query("select n, kind, actor, end_kind, report, claimed_at, ended_at from round where task_id = $1 and n < $2 order by n desc limit 1", [task.id, round.n]);
  const findings = await q.query("select id, text, by_kind, by, created_at from review_finding where task_id = $1 and conclusion = 'open' order by created_at", [task.id]);
  const decisions = await q.query(
    "select code, type, reason, status, questions, answers, decided_by, decided_at, via, quote from card where task_id = $1 and status not in ('pending','void') order by no",
    [task.id],
  );
  const steps = await q.query("select step, body, created_at from defect_step where task_id = $1 order by created_at, id", [task.id]);
  const p = prev.rows[0];
  return {
    round: { n: round.n, kind: round.kind, label: roundKindLabel(round.kind, task.stage), actor: round.actor, claimed_at: round.claimed_at, expires_at: round.expires_at, renew_every_minutes: deps.config.renewMinutes },
    task: {
      code: task.code, title: task.title, kind: task.kind, tier: task.tier, tier_label: `${TIER_LABEL[task.tier]}档`, tier_reason: task.tier_reason, stage: task.stage, sub_status: task.sub_status,
      summary: task.summary, scope: task.scope, priority: task.priority, priority_reason: task.priority_reason, severity: task.severity, impact_paths: task.impact_paths,
      issues: await issuesOf(q, task.id), leads: leads.rows,
    },
    goal: `${task.code} ${task.title}${task.summary ? `：${task.summary}` : ""}`,
    plan: lockedPlan ? { version: lockedPlan.version, body: lockedPlan.body, impact_paths: lockedPlan.impact_paths, locked_at: lockedPlan.locked_at, explain_url: lockedPlan.explain_path ? explainUrl(deps.config, task.code, "plan", lockedPlan.version) : null } : null,
    plan_draft: latestP && latestP.status !== "locked" ? { version: latestP.version, status: latestP.status, body: latestP.body } : null,
    verify_design: lockedVerify ? { version: lockedVerify.version, locked_at: lockedVerify.locked_at, explain_url: lockedVerify.explain_path ? explainUrl(deps.config, task.code, "verify", lockedVerify.version) : null } : null,
    verify_draft: latestV && latestV.status !== "locked" ? { version: latestV.version, status: latestV.status, checks: latestV.checks, missing_by_rule: latestV.missing_by_rule } : null,
    checks: checks.rows.map((c) => ({ ...c, category_label: CATEGORY_LABEL[c.category as keyof typeof CATEGORY_LABEL] })),
    rules: hits.map((h) => ({ rule_id: h.rule.id, paths: h.rule.paths, must_have: h.rule.must_have, run_when: h.rule.run_when, tier: h.rule.tier, reason: h.rule.reason, matched: h.matched })),
    missing_by_rule: lockedVerify ? await missingByRule(q, task.id) : (latestV?.missing_by_rule ?? []),
    last_round: p ? { n: p.n, kind: p.kind, actor: p.actor, end_kind: p.end_kind, abnormal: p.end_kind !== "report", report: p.report, ended_at: p.ended_at } : null,
    open_review_findings: findings.rows,
    dependencies: await dependencies(q, task.id),
    defect_steps: steps.rows,
    decisions: decisions.rows,
    todo: todoOf(task, round.kind, !!lockedPlan),
  };
}
