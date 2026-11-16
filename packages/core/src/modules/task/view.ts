import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import type { CardQuestion } from "../../domain/entities.ts";
import type { Stage } from "../../domain/enums.ts";
import { explainUrl } from "../plan/explain.ts";
import { latestPlan, latestVerify } from "../plan/service.ts";
import { CATEGORY_LABEL } from "../rule/match.ts";
import { missingByRule, ruleHitsFor, taskPaths } from "../rule/service.ts";
import { CARD_TYPE_LABEL, claimCommand, computeNext } from "./next.ts";
import { taskGateVerdicts } from "../release/acceptance.ts";
import { dependencies, issuesOf, pendingCards, TIER_LABEL, type CardRow, type TaskRow } from "./repo.ts";

/** 任务详情（支撑任务详情页 / 下一步提示条 / 吸顶条）：八格、关口、锁定三行、图解摘要、拍板记录。 */

export const GRID: Array<{ key: Stage; label: string; gate: boolean }> = [
  { key: "lead", label: "线索", gate: false },
  { key: "intake", label: "立项", gate: true },
  { key: "plan", label: "方案", gate: true },
  { key: "verify_design", label: "验证设计", gate: true },
  { key: "implement", label: "实现", gate: false },
  { key: "review_verify", label: "审核验证", gate: false },
  { key: "merge", label: "合入", gate: false },
  { key: "accept", label: "验收", gate: false },
];
export const STAGE_LABEL: Record<string, string> = { ...Object.fromEntries(GRID.map((g) => [g.key, g.label])), done: "完成", dropped: "不做", shelved: "先放着" };
const DEFECT_STEPS = [
  { key: "reproduce", label: "复现" },
  { key: "root_cause", label: "根因" },
  { key: "trace_source", label: "查来源" },
];

const day = (iso: string | null | undefined) => (iso ? iso.slice(5, 10) : "");

export function gridOf(t: TaskRow, pending: CardRow[]) {
  const idx = GRID.findIndex((g) => g.key === t.stage);
  const allDone = t.stage === "done";
  const waiting = new Set<string>();
  for (const c of pending) {
    if (c.type === "intake") waiting.add("intake");
    if (c.type === "plan") waiting.add("plan");
    if (c.type === "verify") waiting.add("verify_design");
    if (c.type === "plan_verify") (waiting.add("plan"), waiting.add("verify_design"));
  }
  return GRID.map((g, i) => {
    let skip: string | null = null;
    if (g.key === "intake" && t.intake_skipped_reason) skip = `免 · ${t.intake_skipped_reason}`;
    if (g.key === "plan" && t.tier === "small") skip = "不出方案";
    if ((g.key === "plan" || g.key === "verify_design") && t.tier === "tiny") skip = "免 · 规则免确认";
    if (g.key === "intake" && t.tier === "tiny" && !skip) skip = "免 · 规则免确认";
    const state = allDone || (idx >= 0 && i < idx) || g.key === "lead" ? "done" : i === idx ? "current" : "todo";
    return {
      key: g.key,
      label: g.label,
      state,
      gate: g.gate ? (skip ? "skipped" : waiting.has(g.key) ? "waiting_human" : state === "done" ? "passed" : "pending") : null,
      note:
        skip ??
        (g.key === "plan" && t.tier === "medium" ? "方案与验证合一张卡" : null) ??
        (g.key === "plan" && t.kind === "defect"
          ? DEFECT_STEPS.map((s) => (t.sub_status === s.key ? `【${s.label}】` : s.label)).join(" · ") + (t.sub_status === "observing" ? " · 观测中" : "")
          : null),
    };
  });
}

const EXPECTED_CARDS: Record<string, number> = { large: 3, medium: 2, small: 2, tiny: 0 };

export async function taskView(q: Queryable, deps: ServiceDeps, t: TaskRow) {
  const pending = await pendingCards(q, t.id);
  const lockedPlan = await latestPlan(q, t.id, "locked");
  const lockedVerify = await latestVerify(q, t.id, "locked");
  const lastPlan = await latestPlan(q, t.id);
  const lastVerify = await latestVerify(q, t.id);
  const decided = (
    await q.query("select * from card where task_id = $1 and status not in ('pending','void') order by no", [t.id])
  ).rows as CardRow[];
  const fp = (
    await q.query<{ test_fingerprint: string; fingerprint_locked_at: string }>(
      `select test_fingerprint, fingerprint_locked_at from "check" where task_id = $1 and status = 'active' and test_fingerprint is not null order by fingerprint_locked_at limit 1`,
      [t.id],
    )
  ).rows[0];
  const checks = await q.query(
    `select c.code, c.name, c.category, s.code as scenario_ref, c.run_when as "when", c.required_level, c.criteria, c.needs_red_first, c.test_draft, c.test_fingerprint, c.fingerprint_locked_at, (c.from_rule_id is not null) as from_rule
     from "check" c left join regression_scenario s on s.id = c.scenario_id where c.task_id = $1 and c.status = 'active' order by c.code`,
    [t.id],
  );
  const hits = await ruleHitsFor(q, t.project_id, await taskPaths(q, t.id));
  const gate = (await q.query("select result, missing, head_sha, mr_iid, created_at from gate_decision where task_id = $1 order by created_at desc limit 1", [t.id])).rows[0] ?? null;
  const release = (await q.query("select r.version, r.status from release_task rt join release r on r.id = rt.release_id where rt.task_id = $1 order by r.created_at desc limit 1", [t.id])).rows[0] ?? null;
  const rounds = (await q.query("select n, kind, actor, claimed_at, expires_at, renewed_at, ended_at, end_kind, report from round where task_id = $1 order by n desc", [t.id])).rows;
  const reminders = (await q.query("select kind, detail, first_seen from reminder where task_id = $1 and resolved_at is null", [t.id])).rows;
  const steps = (await q.query("select step, body, created_by, created_at from defect_step where task_id = $1 order by created_at, id", [t.id])).rows;
  const leads = (await q.query("select l.code, l.kind, l.text, l.source_type, l.source_ref, l.recorder, l.created_at from task_lead tl join lead l on l.id = tl.lead_id where tl.task_id = $1 order by l.no", [t.id])).rows;
  const mrs = (await q.query("select mr_iid, source_branch, head_sha, state from task_mr where task_id = $1 order by mr_iid", [t.id])).rows;
  const deps2 = await dependencies(q, t.id);
  // W5：任务详情「审核意见」小节
  const findings = (
    await q.query(
      `select f.text, f.by_kind, f.by, f.conclusion, f.conclusion_detail, f.fix_commit, l.code as lead, f.created_at, f.concluded_at
         from review_finding f left join lead l on l.id = f.lead_id where f.task_id = $1 order by f.created_at, f.id`,
      [t.id],
    )
  ).rows;
  // 合入前 / 验收两道关口按六状态判（W3 接线，W1 遗留 3）；发版里的任务验收按候选包指纹判
  const relFp = (await q.query("select r.candidate_fingerprint from release_task rt join release r on r.id = rt.release_id where rt.task_id = $1 order by r.created_at desc limit 1", [t.id])).rows[0]?.candidate_fingerprint ?? null;
  const gv = await taskGateVerdicts(q, deps, t.id);
  const gvAccept = relFp ? await taskGateVerdicts(q, deps, t.id, { packageFp: relFp }) : gv;
  const next = await computeNext(q, t);

  const verState = (locked: { version: number; locked_at: string | null } | null, last: { version: number; status: string } | null, kind: "plan" | "verify") => {
    if (!last) return t.tier === "tiny" || (kind === "plan" && t.tier === "small") ? { status: "不出", version: null, url: null } : { status: "还没写", version: null, url: null };
    const ver = last.status === "locked" ? locked! : last;
    const status =
      last.status === "locked" ? `已确认 · ${day(locked!.locked_at)}`
      : last.status === "pending" ? (locked ? "有改动待确认" : "待确认")
      : last.status === "draft" ? "要改" : last.status;
    const hasExplain = !!(last as { explain_path?: string | null }).explain_path;
    return { status, version: ver.version, url: hasExplain ? explainUrl(deps.config, t.code, kind, last.version) : null };
  };

  const answerLabel = (q0: CardQuestion, v: unknown) => q0.options.find((o) => o.id === v)?.label ?? String(v ?? "");
  const decisionRecords = decided.flatMap((c): Array<Record<string, unknown>> => {
    const base = { card: c.code, type: c.type, type_label: CARD_TYPE_LABEL[c.type], status: c.status, by: c.decided_by, at: c.decided_at, via: c.via, quote: c.quote };
    const reason = (c.answers as Record<string, unknown> | null)?._reason ?? null;
    if (!c.questions.length) return [{ ...base, question: null, answer: c.status, reason }];
    return c.questions.map((q0) => ({ ...base, question: q0.text, question_id: q0.id, answer: answerLabel(q0, (c.answers as Record<string, unknown> | null)?.[q0.id]), reason }));
  });

  const cardsPassed = decided.filter((c) => ["intake", "plan", "verify", "plan_verify"].includes(c.type) && c.status === "confirmed" && c.reason === "first").length;
  const expected = Math.max(0, EXPECTED_CARDS[t.tier]! - (t.intake_skipped_reason && t.tier !== "tiny" ? 1 : 0));
  const stageIdx = GRID.findIndex((g) => g.key === t.stage);
  const gateNow = stageIdx <= 3 ? "cards" : stageIdx <= 5 ? "pre_merge" : stageIdx === 6 || t.stage === "accept" ? "accept" : t.stage === "done" ? "release" : "cards";

  return {
    code: t.code, title: t.title, kind: t.kind, tier: t.tier, tier_label: `${TIER_LABEL[t.tier]}档`, tier_source: t.tier_source, tier_reason: t.tier_reason, rule_tier: t.rule_tier,
    stage: t.stage, stage_label: STAGE_LABEL[t.stage], sub_status: t.sub_status, severity: t.severity, priority: t.priority, priority_reason: t.priority_reason,
    summary: t.summary, scope: t.scope, impact_paths: t.impact_paths, intake_skipped_reason: t.intake_skipped_reason,
    issues: await issuesOf(q, t.id), mrs, dependencies: deps2, leads,
    issue_pending: ((r) => (r ? { text: "issue 待建（GitLab 不可达）", mode: r.plan?.mode ?? null, attempts: r.attempts, last_error: r.last_error, since: r.created_at } : null))(
      (await q.query("select plan, attempts, last_error, created_at from task_issue_pending where task_id = $1", [t.id])).rows[0],
    ),
    grid: gridOf(t, pending),
    next: { ...next, claim_command: claimCommand(t.code), dependency_note: deps2.some((d) => !d.merged) ? `依赖 ${deps2.filter((d) => !d.merged).map((d) => d.code).join("、")} 还没合入` : null },
    pending_cards: pending.map((c) => ({ code: c.code, type: c.type, type_label: CARD_TYPE_LABEL[c.type], reason: c.reason, reason_text: c.reason_text, title: c.title })),
    gates: {
      current: gateNow,
      cards: { passed: cardsPassed, total: expected, skipped: [t.intake_skipped_reason ? `立项 免 · ${t.intake_skipped_reason}` : null, t.tier === "small" ? "方案 不出" : null].filter(Boolean) },
      pre_merge: {
        ...(gate ? { result: gate.result, missing: gate.missing, head_sha: gate.head_sha, mr_iid: gate.mr_iid, at: gate.created_at } : { result: null }),
        subject: gv.subject,
        summary: gv.pre_merge_summary,
        checks: gv.pre_merge,
      },
      accept: {
        post_merge_checks: checks.rows.filter((c) => c.when === "post_merge").map((c) => c.code),
        subject: gvAccept.subject,
        summary: gvAccept.accept_summary,
        checks: gvAccept.post_merge,
      },
      release,
    },
    lock: {
      plan: lockedPlan ? `方案 v${lockedPlan.version} · ${day(lockedPlan.locked_at)} 锁定` : t.tier === "small" || t.tier === "tiny" ? "不出方案" : "方案还没锁定",
      verify: lockedVerify ? `验证设计 v${lockedVerify.version} · ${day(lockedVerify.locked_at)} 确认` : "验证设计还没锁定",
      test: fp ? `测试 ${fp.test_fingerprint.slice(0, 6)} · ${day(fp.fingerprint_locked_at)} 首次红在判断条件上时锁定` : "等实现轮第一次红",
    },
    explain: { plan: verState(lockedPlan, lastPlan, "plan"), verify: verState(lockedVerify, lastVerify, "verify"), decisions: decisionRecords },
    rules: hits.map((h) => ({ paths: h.rule.paths, must_have: h.rule.must_have, tier: h.rule.tier, run_when: h.rule.run_when, matched: h.matched })),
    missing_by_rule: lockedVerify ? await missingByRule(q, t.id) : (lastVerify?.missing_by_rule ?? []),
    checks: checks.rows.map((c) => ({ ...c, category_label: CATEGORY_LABEL[c.category as keyof typeof CATEGORY_LABEL] })),
    defect_steps: steps,
    rounds,
    attention: reminders,
    review_findings: findings,
  };
}
