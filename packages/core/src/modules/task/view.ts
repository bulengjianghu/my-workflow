import { SMALL_FILES_MAX, type Tier } from "../plan/tier.ts";
import { lastLegend } from "../plan/contract.ts";
import type { ServiceDeps } from "../../context.ts";
import { processHeadline, trailCost, trailsOf } from "../trail/service.ts";
import { taskCostSplit, taskSlices, taskWindow, VOID_AT_SQL } from "../trail/slices.ts";
import type { Queryable } from "../../db/pool.ts";
import type { Project } from "../../domain/entities.ts";
import { latestPlanDoc, planDocView, planHistory } from "../plan/service.ts";
import { confirmedDocVersion, startContractOf } from "../plan/contract.ts";
import { explainUrl, taskSlug } from "../plan/explain.ts";
import { checksDiffOf, intentBrief, intentDiff, intentView, PART_LABEL, snapshotChecks, startDocs, type ChecksDiff, type IntentView } from "../plan/start.ts";
import { stableHash } from "../evidence/hash.ts";
import { CATEGORY_LABEL, pathHits } from "../rule/match.ts";
import { ruleHitsFor, taskPaths } from "../rule/service.ts";
import { summarize, taskGateVerdicts } from "../release/acceptance.ts";
import type { CheckVerdict } from "../verdict/service.ts";
import { claimCommand, computeNext } from "./next.ts";
import { dependencies, issuesOf, projectById, taskRef, type TaskRow } from "./repo.ts";
import { taskStateOf } from "./state.ts";
import { releaseBrief, trustOf } from "./release.ts";
import { sketchCheckOf, type SketchFacts } from "../evidence/sketch.ts";
import { archGateOf, plannedNewBrief, plannedUndescribedBrief } from "../evidence/arch-gate.ts";
import { archLinkOf } from "../plan/arch-link.ts";
import { agreedSketchOf } from "../plan/start.ts";
import { adviceOf, devVerifyOf, releaseStateOf, reviewSummaryOf } from "./release-state.ts";
import { BY_LABEL, effortText, planText, REVIEWER_LABEL, type ReviewBy } from "../review/plan.ts";
import { missingReasonOf, runScopesOf } from "./run-scope.ts";
import { startContractOf as releaseContractOf } from "./contract.ts";
import { headRunOf, regressionOf, runningOf, runsOf, type RunRec } from "./runs.ts";
import { selfMadeOf, taskPageUrl } from "./create.ts";
import { backsOf, type BackView } from "../plan/back.ts";
import { chatWaitOf } from "../trail/chat.ts";
import { boardOf } from "./board.ts";
import { eventTimeline, mergeTimeline, type TimelineItem, type TimelineRefs } from "./timeline.ts";
import { defaultWho, isLegacyGate, LEGACY_GATE_NOTE, normalizeGateMissing } from "./gate-legacy.ts";

/**
 * 任务视图（K1）：task_get 的聚合视图 = 合入审阅页要的全部数据（原型第 4 版 Z3 三层），字段契约见 docs/接口-K1.md。
 * 也给 task_list 的一行、task_claim 的任务包复用。只读：会读 GitLab（issue 原文、MR 头提交与改动），读不到时降级不报错。
 */

const KIND_LABEL: Record<string, string> = { requirement: "需求", defect: "缺陷" };
const GATE_LABEL: Record<string, string> = {
  pass: "可以合",
  fail: "还不能合",
  stale: "有新提交，正在重新判定",
  legacy: "旧规则下判的，要重跑 gate_check",
  unjudged: "还没判",
  not_yet: "还没到",
  merged: "已合入",
  closed: "已关",
};

/* ───────── 片段 ───────── */

/** GitLab issue 原文（实时取；取不到用库里存的标题） */

import { headNote, type HeadSource } from "../gate/head.ts";
import { forgeName, forgeOf, localBaseUrl } from "../../forge/index.ts";
import type { MrMergeability } from "../../ports/index.ts";
import { feedbackOf, type Feedback } from "../feedback/service.ts";
/** 第三轮 S3：小档实际超出——测试不算；立项时申报的「只改 import 路径或注释」的文件数照样扣掉（放行门看不到改动内容，按申报扣） */
export function tierOverrun(tier: Tier | null, card: string | null, b: { areas: Array<{ n: number; test?: boolean }> | null; structure: { open: number } | null; planned_undescribed?: { n: number } | null; planned_new_modules?: { n: number } }) {
  if (!tier || tier.level !== "small") return null;
  const files = b.areas ? b.areas.filter((a) => !a.test).reduce((x, a) => x + a.n, 0) : null;
  const counted = files == null ? null : Math.max(0, files - (tier.files?.trivial ?? 0));
  const why: string[] = [];
  if (counted != null && counted > SMALL_FILES_MAX) why.push(`实际改了 ${files} 个文件${tier.files?.trivial ? `（扣掉立项时说只改 import 路径或注释的 ${tier.files.trivial} 个，还有 ${counted} 个）` : ""}`);
  const st = (b.structure?.open ?? 0) + (b.planned_new_modules?.n ?? 0) + (b.planned_undescribed?.n ?? 0);
  if (st) why.push("出现了结构变化");
  if (!why.length) return null;
  return { card, files, counted, structure: st > 0, text: `按小档立项${card ? `（${card}）` : ""}，${why.join("、")} · 只提示，不拦合入` };
}

export async function issueOf(deps: ServiceDeps, project: Project, t: TaskRow) {
  if (!t.issue_iid) return { iid: null, url: null, title: t.title, description: null, labels: [], assignees: [], state: null, fetched: false };
  try {
    const i = await forgeOf(deps, project).getIssue(project.gitlab_path, t.issue_iid);
    if (i) return { iid: i.iid, url: i.web_url || t.issue_url, title: i.title, description: i.description, labels: i.labels, assignees: i.assignees ?? [], state: i.state, fetched: true };
  } catch {
    /* 降级 */
  }
  return { iid: t.issue_iid, url: t.issue_url, title: t.title, description: null, labels: [], assignees: [], state: null, fetched: false };
}

/** 检查项 + 当前判定（六状态），按来源分组；含「测试首次失败后被改过」标记与情形逐用例结果（gix#10002） */
export async function checkGroups(q: Queryable, deps: ServiceDeps, t: TaskRow) {
  // Codex r5 J4：合入前检查项按最近有效门判选中的流水线核 CI 证据，与门缺项一致
  const g = await taskGateVerdicts(q, deps, t.id, { matchGate: true });
  const rows = (
    await q.query(
      `select c.id, c.code, c.name, c.category, s.code as scenario_ref, c.run_when as "when", c.required_level, c.criteria, c.needs_red_first, c.test_draft,
              c.source, c.from_rule_id, c.test_fingerprint, c.fingerprint_locked_at
         from "check" c left join regression_scenario s on s.id = c.scenario_id where c.task_id = $1 and c.status = 'active' order by c.code`,
      [t.id],
    )
  ).rows;
  const vs = new Map<string, CheckVerdict>([...g.pre_merge, ...g.post_merge].map((v) => [v.check_id, v]));
  const changes = await testChanges(q, t.id);
  // 情形 ↔ 用例（gix-10002）：每条检查项最近一条按当前判据取的证据里的逐用例清单与情形结果（没有 = null）
  const evRows = rows.length
    ? (
        await q.query<{ check_id: string; criteria_hash: string | null; facts: Record<string, unknown> }>(
          `select distinct on (check_id) check_id, criteria_hash, facts from evidence where check_id in (${rows.map((_, i) => `$${i + 1}`).join(",")}) order by check_id, fetched_at desc`,
          rows.map((r) => r.id),
        )
      ).rows
    : [];
  const evBy = new Map(evRows.map((e) => [e.check_id, e]));
  // 检查结果绑运行记录 + 回归（runs.ts）
  const runs = await runsOf(q, rows.map((r) => r.id));
  const running = await runningOf(q, t.id, g.subject.head_sha);
  const scopes = await runScopesOf(q, t.id);
  const findings = (await q.query("select id, text, conclusion, conclusion_detail, fix_commit from review_finding where task_id = $1 order by created_at", [t.id])).rows;
  const runView = (c: { id: string; code: string; name: string; category: string }, rs: RunRec[]) => {
    const hr = headRunOf(rs, g.subject.head_sha, running.runner.has(c.id) || (running.pipeline && c.category === "unit"));
    // 验收项 b：这一版没有结果时按固化的运行范围说原因（那次运行时还没有这一项 / 这次没跑到）
    const why = hr.status === "none" ? missingReasonOf(c.code, g.subject.head_sha, scopes, false) : null;
    const head_run = { ...hr, reason: why?.reason ?? null, reason_text: why?.text ?? null };
    return { runs: rs, head_run, regression: regressionOf(c, rs, hr, findings) };
  };
  const list = rows.map((c) => {
    const v = vs.get(c.id);
    const ch = changes.filter((x) => x.check === c.code);
    const ev = evBy.get(c.id);
    // 判据哈希的算法与写证据时一致（criteriaHashOf 按 toCheck 后的判据算：expect 缺省补 {}）
    const crit = { ...(c.criteria as Record<string, unknown>), expect: (c.criteria as Record<string, unknown>).expect ?? {} };
    const evMatches = ev ? !ev.criteria_hash || ev.criteria_hash === stableHash(crit) : false;
    const facts = evMatches ? (ev!.facts ?? {}) : {};
    return {
      code: c.code, name: c.name, category: c.category, category_label: CATEGORY_LABEL[c.category as keyof typeof CATEGORY_LABEL], scenario_ref: c.scenario_ref,
      when: c.when, required_level: c.required_level, criteria: c.criteria, needs_red_first: c.needs_red_first, test_draft: c.test_draft,
      source: c.source as "rule" | "agent", rule_id: c.from_rule_id,
      state: v?.state ?? "missing", reason: v?.reason ?? "", hint: v?.hint ?? "", evidence_ids: v?.evidence_ids ?? [], reused: v?.reused ?? false,
      test_fingerprint: c.test_fingerprint, fingerprint_locked_at: c.fingerprint_locked_at,
      test_changed: ch.length ? ch[ch.length - 1]! : null,
      case_source: (facts.case_source as string | undefined) ?? null,
      case_results: (facts.case_results as Array<Record<string, unknown>> | undefined) ?? null,
      ...runView(c, runs.get(c.id) ?? []),
    };
  });
  // 每次运行：开始时固化的验收集合 + 这次运行的结果（按提交 + 运行号读证据；不在那次范围里的项不算进那次）
  const run_scopes = scopes.map((sc) => ({
    ...sc,
    results: sc.checks.map((ck) => {
      const c = list.find((x) => x.code === ck.code);
      const hit = c?.runs.find((r) => r.commit === sc.commit && r.run === sc.run);
      return { code: ck.code, outcome: hit?.outcome ?? null, evidence_id: hit?.evidence_id ?? null };
    }),
    later: list.filter((c) => !sc.checks.some((x) => x.code === c.code)).map((c) => ({ code: c.code, text: "那次运行时还没有这一项" })),
  }));
  return {
    subject: g.subject,
    run_scopes,
    regressions: list.map((c) => c.regression).filter((x): x is NonNullable<typeof x> => !!x),
    pre_merge_summary: summarize(g.pre_merge),
    accept_summary: summarize(g.post_merge),
    rule: list.filter((c) => c.source === "rule"),
    agent: list.filter((c) => c.source === "agent"),
    all: list,
  };
}

/** 测试指纹在首次失败锁定后变了（X11：只提示不阻断） */
export async function testChanges(q: Queryable, taskId: string) {
  const r = await q.query<{ at: string; payload: Record<string, unknown> }>(
    `select e.at, e.payload from event e join "check" c on c.id::text = e.subject_id
      where e.action = 'evidence.test_changed' and e.subject_type = 'check' and c.task_id = $1 order by e.id`,
    [taskId],
  );
  return r.rows.map((x) => ({
    check: String(x.payload.check), old: x.payload.old as string | null, new: x.payload.new as string | null, commit: x.payload.commit as string | null,
    files: ((x.payload.files as Array<{ path: string }> | undefined) ?? []).map((f) => f.path), at: x.at,
  }));
}

export async function asksOf(q: Queryable, taskId: string) {
  const r = await q.query(
    `select code, title, status, questions, payload, answers, quote, decided_by, decided_at, via, created_at, created_by from card
      where task_id = $1 and type = 'ask' and status <> 'void' order by no`,
    [taskId],
  );
  return r.rows.map((c) => {
    const q0 = (c.questions as Array<{ id: string; options: Array<{ id: string; label: string }>; suggestion?: { option: string; reason: string } }>)[0];
    const ans = (c.answers ?? {}) as Record<string, string>;
    return {
      code: c.code as string, question: c.title as string, status: c.status as string, mode: (c.payload.mode as string | undefined) ?? "blocking",
      context: (c.payload.context as string | null) ?? null, why_human: (c.payload.why_human as string | null) ?? null,
      options: q0?.options ?? [], suggestion: q0?.suggestion ?? null, before_mr: (c.payload.before_mr as boolean | undefined) ?? (c.payload.legacy_type ? true : null),
      legacy_type: (c.payload.legacy_type as string | undefined) ?? null,
      asked_by: (c.payload.asked_by as string | undefined) ?? c.created_by, asked_at: c.created_at as string,
      answer: c.status === "pending" ? null : { option: q0 ? (ans[q0.id] ?? null) : null, option_label: q0 && ans[q0.id] ? (q0.options.find((o) => o.id === ans[q0.id])?.label ?? null) : null, text: ans._text ?? null, quote: c.quote, by: c.decided_by, at: c.decided_at, via: c.via },
    };
  });
}

/** 作废的发问卡（被 replaces 换掉 / runner 同意卡被常驻授权覆盖）：不在当前待答里，但发问与作废留在时间线（Codex r2 G7） */
export async function voidAsksOf(q: Queryable, taskId: string) {
  const r = await q.query(
    `select c.code, c.title, c.payload, c.created_at, c.created_by, ${VOID_AT_SQL} as voided_at,
            (select e.payload->>'why' from event e where e.subject_type = 'card' and e.subject_id = c.id::text and e.action = 'card.void' order by e.id limit 1) as why
       from card c where c.task_id = $1 and c.type = 'ask' and c.status = 'void' order by c.no`,
    [taskId],
  );
  return r.rows.map((c) => ({
    code: c.code as string, question: c.title as string, mode: (c.payload.mode as string | undefined) ?? "blocking",
    asked_by: (c.payload.asked_by as string | undefined) ?? (c.created_by as string), asked_at: c.created_at as string,
    voided_at: (c.voided_at ?? null) as string | null, why: (c.why as string | null) ?? null, replaced_by: (c.payload.replaced_by as string | undefined) ?? null,
  }));
}

export async function milestonesOf(q: Queryable, taskId: string) {
  return (await q.query<{ name: string; note: string | null; actor: string; created_at: string }>("select name, note, actor, created_at from milestone where task_id = $1 order by created_at, id", [taskId])).rows;
}

/** 审核轮次：同一批（batch）的意见算一轮，按第一条的时间排 */
/** 一次 GIX 拉起的审核一句话：「第 1 轮 codex · gpt-6.2-sol · 强度 max（你配的）」 */
export function runText(r: { n: number | null; reviewer: string; model: string | null; effort: string | null; configured_by: string | null }): string {
  const conf = [REVIEWER_LABEL[r.reviewer] ?? r.reviewer, r.model, effortText(r.effort)].filter(Boolean).join(" · ");
  return `第 ${r.n ?? "?"} 轮 ${conf}${r.configured_by ? `（${BY_LABEL[r.configured_by as ReviewBy] ?? r.configured_by}）` : ""}`;
}

export async function reviewRounds(q: Queryable, taskId: string) {
  const r = await q.query(
    `select f.id, f.batch, f.text, f.by_kind, f.by, f.conclusion, f.conclusion_detail, f.fix_commit, l.code as lead, f.created_at, f.concluded_at,
            b.reviewer_session_id, b.reviewer_executor, (b.prompt is not null) as has_prompt, coalesce(length(b.raw_output), 0) as raw_output_length, b.same_as_executor, b.identity_verified, b.finalized_at, b.finalized_by, b.protocol_note,
            v.n as run_n, v.status as run_status, v.reviewer as run_reviewer, v.model as run_model, v.effort as run_effort, v.configured_by as run_configured_by, v.plan_rounds as run_plan_rounds
       from review_finding f left join lead l on l.id = f.lead_id left join review_batch b on b.id = f.batch left join review_run v on v.id = b.review_run_id where f.task_id = $1 order by f.created_at, f.id`,
    [taskId],
  );
  const rounds: Array<{ n: number; batch: string; by_kind: string; by: string; at: string; findings: Array<Record<string, unknown>>; open: number; reviewer: Record<string, unknown> }> = [];
  for (const f of r.rows) {
    let cur = rounds.find((x) => x.batch === f.batch);
    if (!cur) rounds.push((cur = {
      n: rounds.length + 1, batch: f.batch, by_kind: f.by_kind, by: f.by, at: f.created_at, findings: [], open: 0,
      reviewer: { session_id: f.reviewer_session_id, executor: f.reviewer_executor, has_prompt: f.has_prompt, raw_output_length: f.raw_output_length, same_as_executor: f.same_as_executor, identity_verified: f.identity_verified,
        identity: f.identity_verified ? "GIX 拉起的审核者" : f.reviewer_session_id ? "已登记（审核者自报会话号）" : null,
        finalized_at: f.finalized_at, finalized_by: f.finalized_by, protocol_note: f.protocol_note, read_tool: "review_batch_get",
        // gix#10016：GIX 拉起的这一轮按谁配的审法、第几轮、什么模型和推理强度
        run: f.run_n != null ? { n: f.run_n, status: f.run_status, reviewer: f.run_reviewer, model: f.run_model, effort: f.run_effort, configured_by: f.run_configured_by, plan_rounds: f.run_plan_rounds } : null },
    }));
    cur.findings.push({ id: f.id, text: f.text, conclusion: f.conclusion, detail: f.conclusion_detail, fix_commit: f.fix_commit, lead: f.lead, at: f.created_at, concluded_at: f.concluded_at });
    if (f.conclusion === "open") cur.open++;
  }
  return { rounds, findings: r.rows };
}

/** 门的状态（第 1 层大标签）+ 最近一次判定的缺项 */
/** L-40：门判时目标分支头 vs 现在；前进了 → 这条门判过期（要重判） */
export interface TargetMoved {
  branch: string;
  from: string;
  to: string;
}

async function gateOf(q: Queryable, t: TaskRow, head: string | null, mr: { mr_iid: number; state: string } | null, branchHead?: (branch: string) => Promise<string | null>, forge: Project["forge"] = "gitlab") {
  if (t.status === "merged" || t.status === "done") {
    // 第 17 条：已合入的任务按合入前最后一次门绿说「验的是哪个提交」，不再拿合入后的头提交比
    const pass = mr ? (await q.query("select head_sha, created_at from gate_decision where task_id = $1 and mr_iid = $2 and result = 'pass' order by created_at desc limit 1", [t.id, mr.mr_iid])).rows[0] : null;
    return { state: "merged", label: GATE_LABEL.merged!, mr_iid: mr?.mr_iid ?? null, head_sha: head, judged_head_sha: (pass?.head_sha as string | undefined) ?? null, at: (pass?.created_at as string | undefined) ?? null, missing: [] as unknown[] };
  }
  if (!mr || mr.state !== "opened") return { state: "not_yet", label: GATE_LABEL.not_yet!, mr_iid: mr?.mr_iid ?? null, head_sha: head, judged_head_sha: null, at: null, missing: [] as unknown[] };
  const d = (await q.query("select result, missing, head_sha, created_at, head_source, rules_version, merge_check from gate_decision where task_id = $1 and mr_iid = $2 order by created_at desc limit 1", [t.id, mr.mr_iid])).rows[0];
  if (!d) return { state: "unjudged", label: GATE_LABEL.unjudged!, mr_iid: mr.mr_iid, head_sha: head, judged_head_sha: null, at: null, missing: [] as unknown[] };
  const newCommits = !!head && d.head_sha !== head;
  // R-D12：head_source 非空 = 这次门判的头提交未经 GitLab 实时核对（GitLab 不通时用 GIX 记录回退）
  // Codex r1 F11：精简改造前的门判——过滤已取消的缺项、补 who，并标 stale 提示重判
  // Codex r2 F11：按 rules_version 判旧规则（旧绿灯的 missing=[] 看不出来）；旧绿灯不再是「可以合」，state 改 stale（要重判），旧红灯照旧 fail + 归一缺项
  const norm = normalizeGateMissing(d.missing);
  const legacy = isLegacyGate(d);
  // L-40：门判时记下的目标分支头已经不是现在的 → 目标分支前进了，旧门判（绿灯也好、冲突也好）过期要重判
  const mc = (d.merge_check ?? null) as MrMergeability | null;
  let targetMoved: TargetMoved | null = null;
  if (mc?.target_sha && branchHead) {
    const now = await branchHead(mc.target_branch).catch(() => null);
    if (now && now.toLowerCase() !== mc.target_sha.toLowerCase()) targetMoved = { branch: mc.target_branch, from: mc.target_sha, to: now.toLowerCase() };
  }
  const state = newCommits || targetMoved || (legacy && d.result === "pass") ? "stale" : d.result;
  const label = !newCommits && targetMoved ? `${targetMoved.branch} 在门判后前进了，要重新判定` : !newCommits && legacy && d.result === "pass" ? GATE_LABEL.legacy! : GATE_LABEL[state]!;
  return {
    state, label, mr_iid: mr.mr_iid, head_sha: head, judged_head_sha: d.head_sha as string, at: d.created_at as string, missing: norm.missing as unknown[],
    new_commits: newCommits,
    /** L-40：判门时核对的能不能干净合入（之前的门判为 null）与目标分支是否已前进 */
    merge_check: mc,
    target_moved: targetMoved,
    head_source: (d.head_source ?? null) as HeadSource | null, head_note: headNote(d.head_source, forgeName({ forge })) || null,
    ...(legacy ? { stale: true as const, stale_note: LEGACY_GATE_NOTE, rules_version: (d.rules_version ?? null) as number | null } : {}),
  };
}

/**
 * K3：门里的图解核对 + 回写 GitLab 的结果。
 * explain_check：门判过且判的是最新一版方案 → 门判时按实际改动重核的结果（source=gate）；否则最新一版 plan_submit 时的核对（source=plan_submit）；没交图解为 null。
 * gitlab：最近一次门判写 GitLab 的结果（提交状态 gix/gate、MR 备注、写失败的错误）。
 */
async function gateExtrasOf(q: Queryable, t: TaskRow, plan: Awaited<ReturnType<typeof latestPlanDoc>>, gate: { mr_iid: number | null }) {
  const d = gate.mr_iid
    ? (await q.query("select explain_check, gitlab_sync, created_at from gate_decision where task_id = $1 and mr_iid = $2 order by created_at desc limit 1", [t.id, gate.mr_iid])).rows[0]
    : null;
  const pick = (x: Record<string, unknown>, source: string, at: string) => ({ ok: x.ok, size: x.size, size_label: x.size_label, words: x.words, limit: x.limit, problems: x.problems, changes: x.changes ?? null, plan_version: x.plan_version ?? plan?.version ?? null, source, at });
  let explain_check: Record<string, unknown> | null = null;
  if (d?.explain_check && plan && d.explain_check.plan_version === plan.version) explain_check = pick(d.explain_check, "gate", d.created_at);
  else if (plan?.explain_lint) explain_check = pick({ ...plan.explain_lint, plan_version: plan.version }, "plan_submit", plan.created_at);
  const sync = d?.gitlab_sync ?? null;
  const gitlab = sync
    ? { at: sync.at, status: sync.status, note: sync.note, pending: sync.pending ?? null, ok: !!sync.status?.ok && !!sync.note?.ok && (sync.pending ? !!sync.pending.ok : true) }
    : null;
  return { explain_check, gitlab };
}

/* ───────── 开始门：任务模型、检查项基线差异、偏离清单（S1 / S2 / S4 / S6；只提示，不进合入门） ───────── */

/** 最新开始档案、历次开始档案、相对基线的检查项差异（没有开始档案：intent / checks_diff 为 null，历史为空） */
export async function startOf(q: Queryable, taskId: string) {
  // P1：约定只有一份——人确认过之后，对照（任务模型改过、检查项基线）从最近一次确认的那版开始；确认前的草稿是开始门里的事，不算偏离
  const confirmedAt = await confirmedDocVersion(q, taskId);
  const docs = (await startDocs(q, taskId)).filter((d) => confirmedAt === null || d.version >= confirmedAt);
  const history = docs.map(intentView).filter((x): x is IntentView => !!x);
  const last = docs[docs.length - 1] ?? null;
  const baseline = last ? { version: last.version, checks: last.checks_baseline ?? [] } : null;
  const checks_diff = baseline ? checksDiffOf(baseline, await snapshotChecks(q, taskId)) : null;
  return { intent: history[history.length - 1] ?? null, intent_history: history, checks_diff, checks_baseline: baseline, contract: await startContractOf(q, taskId) };
}

const FIELD_LABEL: Record<string, string> = { name: "名字", category: "类别", criteria: "判据", when: "什么时候跑", required_level: "证据级别" };
const WHEN_LABEL: Record<string, string> = { pre_merge: "合入前", post_merge: "合入后" };

/** 一条检查项改动的一句话 */
function checkChangeText(c: ChecksDiff["changed"][number]): string {
  if (c.field === "when") return `${c.code} 从${WHEN_LABEL[String(c.from)] ?? c.from}挪到了${WHEN_LABEL[String(c.to)] ?? c.to}`;
  if (c.field === "criteria") return `${c.code} 的判据改了`;
  return `${c.code} 的${FIELD_LABEL[c.field]}从「${String(c.from ?? "—")}」改成「${String(c.to ?? "—")}」`;
}

/** 两版任务模型差异的一句话 */
/** 两版任务模型之间是否真有变化（陈述增删、换来源、判断变化）；只是重交（例如领取后补检查项基线）不算 */
function intentChanged(d: ReturnType<typeof intentDiff>): boolean {
  return d.added.length > 0 || d.removed.length > 0 || d.resourced.length > 0 || d.readiness !== null;
}

function intentChangeText(a: IntentView, b: IntentView): { text: string; diff: ReturnType<typeof intentDiff> } {
  const d = intentDiff(a, b);
  const parts: string[] = [];
  if (d.added.length) parts.push(`新增 ${d.added.length} 条（${[...new Set(d.added.map((x) => PART_LABEL[x.part]))].join("、")}）`);
  if (d.removed.length) parts.push(`去掉 ${d.removed.length} 条（${[...new Set(d.removed.map((x) => PART_LABEL[x.part]))].join("、")}）`);
  if (d.resourced.length) parts.push(`${d.resourced.length} 条换了来源`);
  if (d.readiness) parts.push(`判断从 ${d.readiness.from} 变成 ${d.readiness.to}`);
  return { text: `任务模型改过（v${a.version} → v${b.version}）：${parts.length ? parts.join("，") : "陈述没变"}`, diff: d };
}

/** 「请留意」里开始门的两类：intent_changed（有第 2 版及以后的开始档案）、check_changed（相对基线删除 / 判据或证据要求改动 / 挪到合入后 / 换类别） */
export function startAttention(s: Awaited<ReturnType<typeof startOf>>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const h = s.intent_history;
  if (h.length >= 2) {
    const a = h[h.length - 2]!;
    const b = h[h.length - 1]!;
    const c = intentChangeText(a, b);
    if (intentChanged(c.diff)) out.push({ kind: "intent_changed", text: c.text, from: a, to: b, diff: c.diff, versions: h.map((x) => x.version) });
  }
  const d = s.checks_diff;
  if (d) {
    for (const r of d.removed) out.push({ kind: "check_changed", text: `${r.code}「${r.name}」在开始约定（v${d.baseline_version}）之后被删了`, check: r.code, change: "removed", baseline_version: d.baseline_version });
    const byCode = new Map<string, ChecksDiff["changed"]>();
    for (const c of d.changed) {
      // 只改名字不算会改变判断的事；挪到合入前（收紧）也不提示
      if (c.field === "name" || (c.field === "when" && c.to !== "post_merge")) continue;
      byCode.set(c.code, [...(byCode.get(c.code) ?? []), c]);
    }
    for (const [code, cs] of byCode)
      out.push({ kind: "check_changed", text: `相对开始约定（v${d.baseline_version}）：${cs.map(checkChangeText).join("；")}`, check: code, change: "changed", changes: cs, baseline_version: d.baseline_version });
  }
  return out;
}

export type Deviation = { kind: "intent_changed" | "check_removed" | "check_changed" | "check_moved" | "plan_changed" | "ask_unanswered" | "out_of_scope" | "self_reported" | "human_question"; text: string; ref?: string; at?: string };

/** 偏离清单（S6 第二层）：把各类偏离合成一个列表，前端直接渲染。human_question = 人的追问还没回答（feedbackOf，P5） */
export function deviationsOf(o: {
  start: Awaited<ReturnType<typeof startOf>>;
  plans: Array<{ version: number; summary: string | null; created_at: string }>;
  asks: Array<{ code: string; question: string; status: string; mode: string; asked_at: string }>;
  outside: string[];
  selfReported: Array<{ code: string; name: string; at: string }>;
  questions?: Feedback["questions"];
}): Deviation[] {
  const out: Deviation[] = [];
  const h = o.start.intent_history;
  for (let k = 1; k < h.length; k++) {
    const c = intentChangeText(h[k - 1]!, h[k]!);
    if (intentChanged(c.diff)) out.push({ kind: "intent_changed", text: c.text, ref: `v${h[k]!.version}`, at: h[k]!.at });
  }
  const d = o.start.checks_diff;
  if (d) {
    for (const r of d.removed) out.push({ kind: "check_removed", text: `${r.code}「${r.name}」被删了（基线 v${d.baseline_version}）`, ref: r.code });
    for (const c of d.changed) out.push({ kind: c.field === "when" ? "check_moved" : "check_changed", text: checkChangeText(c), ref: c.code });
  }
  for (let k = 1; k < o.plans.length; k++) {
    const p = o.plans[k]!;
    out.push({ kind: "plan_changed", text: `方案改到 v${p.version}${p.summary ? `：${p.summary}` : ""}`, ref: `v${p.version}`, at: p.created_at });
  }
  for (const a of o.asks.filter((x) => x.status === "pending" && x.mode === "proceeding"))
    out.push({ kind: "ask_unanswered", text: `智能体先按建议做了、你没回答过：${a.question}`, ref: a.code, at: a.asked_at });
  if (o.outside.length) out.push({ kind: "out_of_scope", text: `改到了方案没提的地方：${o.outside.slice(0, 5).join("、")}${o.outside.length > 5 ? ` 等 ${o.outside.length} 个文件` : ""}`, ref: o.outside[0] });
  for (const c of o.selfReported) out.push({ kind: "self_reported", text: `${c.code}「${c.name}」最新证据只是自述`, ref: c.code, at: c.at });
  for (const qn of (o.questions ?? []).filter((x) => !x.reply)) out.push({ kind: "human_question", text: `你的追问还没回答：${qn.text}`, ref: qn.code, at: qn.at });
  return out;
}

/** 最新证据是自述级的有效检查项 */
async function selfReportedOf(q: Queryable, taskId: string) {
  return (
    await q.query<{ code: string; name: string; at: string }>(
      `select c.code, c.name, e.fetched_at as at from "check" c
         join lateral (select level, fetched_at from evidence where check_id = c.id order by fetched_at desc limit 1) e on true
        where c.task_id = $1 and c.status = 'active' and e.level = 'self_report' order by c.code`,
      [taskId],
    )
  ).rows;
}

/* ───────── 列表一行 ───────── */

export async function taskRow(q: Queryable, deps: ServiceDeps, t: TaskRow) {
  const p = await projectById(q, t.project_id);
  const st = await taskStateOf(q, t);
  const now = (await q.query<{ text: string; at: string }>(
    `select text, at from (
       select name || coalesce('：' || note, '') as text, created_at as at, 0 as ord from milestone where task_id = $1
       union all select '第 ' || n || ' 段开始（' || actor || '）', claimed_at, n from round where task_id = $1) x order by at desc, ord desc limit 1`,
    [t.id],
  )).rows[0] ?? null;
  const checks = await q.query<{ total: number; pass: number }>(
    `select count(*)::int as total,
            count(*) filter (where (select v.state from verdict v where v.check_id = c.id order by v.decided_at desc, v.id desc limit 1) = 'pass')::int as pass
       from "check" c where c.task_id = $1 and c.status = 'active' and c.run_when = 'pre_merge'`,
    [t.id],
  );
  const gate = (await q.query("select result, head_sha, mr_iid, missing, rules_version from gate_decision where task_id = $1 order by created_at desc limit 1", [t.id])).rows[0] ?? null;
  const asks = (await q.query<{ code: string; mode: string | null }>("select code, payload->>'mode' as mode from card where task_id = $1 and type = 'ask' and status = 'pending' order by no", [t.id])).rows;
  const att = (await q.query("select kind from reminder where task_id = $1 and resolved_at is null", [t.id])).rows.map((x) => x.kind as string);
  // P2：停在对话里等你回答、回开始门待答（任务列表 / 等你的最小入口）
  const cw = await chatWaitOf(q, t.id, deps.now());
  const backs = (await q.query<{ code: string; title: string }>("select code, title from card where task_id = $1 and type = 'back' and status = 'pending' order by no", [t.id])).rows;
  return {
    ref: taskRef(p.key, t), project: p.key, code: t.code, issue_iid: t.issue_iid, title: t.title, kind: t.kind, kind_label: KIND_LABEL[t.kind],
    status: t.status, ...st,
    /** gix#10011：智能体自建（建任务的是智能体）；ack = null 表示人还没看过（进「等你」） */
    self_made: selfMadeOf(t),
    now, checks: checks.rows[0], gate: gate ? { result: gate.result, mr_iid: gate.mr_iid, head_sha: gate.head_sha, ...(isLegacyGate(gate) ? { stale: true, stale_note: LEGACY_GATE_NOTE } : {}) } : null,
    waiting_asks: asks.map((a) => ({ code: a.code, mode: a.mode ?? "blocking" })), attention: att, updated_at: t.updated_at,
    chat_wait: cw.waiting ? { text: cw.text, where_text: cw.where_text, since: cw.since, waited_minutes: cw.waited_minutes } : null,
    back_pending: backs,
    next: await computeNext(q, t),
  };
}

/* ───────── 审阅页聚合视图 ───────── */

export async function taskView(q: Queryable, deps: ServiceDeps, t: TaskRow) {
  const p = await projectById(q, t.project_id);
  const ref = taskRef(p.key, t);
  const st = await taskStateOf(q, t);
  const plan = await latestPlanDoc(q, t.id);
  const history = await planHistory(q, t.id);
  const start = await startOf(q, t.id);
  const groups = await checkGroups(q, deps, t);
  const mrs = (await q.query("select mr_iid, source_branch, head_sha, state, merged_at from task_mr where task_id = $1 order by mr_iid", [t.id])).rows;
  const mr = mrs.find((m) => m.state === "opened") ?? mrs.find((m) => m.state === "merged") ?? mrs[mrs.length - 1] ?? null;
  const head = groups.subject.head_sha;
  const forge0 = forgeOf(deps, p);
  const gate = await gateOf(q, t, head, mr ? { mr_iid: mr.mr_iid, state: groups.subject.mr_iid === mr.mr_iid && groups.subject.mr_state ? groups.subject.mr_state : mr.state } : null, forge0.getBranchHead ? (b) => forge0.getBranchHead!(p.gitlab_path, b) : undefined, p.forge);
  const asks = await asksOf(q, t.id);
  // P2：对话里等人、回开始门的提案、免审
  const chatWait = await chatWaitOf(q, t.id, deps.now());
  const backs: BackView[] = await backsOf(q, t.id, deps.now());
  const skip = (await q.query<{ reason: string; by: string; at: string | Date }>("select reason, by, at from review_skip where task_id = $1 order by at desc, id desc limit 1", [t.id])).rows[0] ?? null;
  const milestones = await milestonesOf(q, t.id);
  const review = await reviewRounds(q, t.id);
  const deps2 = await dependencies(q, t.id);
  const leads = (await q.query("select l.code, l.kind, l.text, l.conclusion, l.source_type, l.source_ref, l.recorder, l.created_at from task_lead tl join lead l on l.id = tl.lead_id where tl.task_id = $1 order by l.no", [t.id])).rows;
  const hits = await ruleHitsFor(q, t.project_id, await taskPaths(q, t.id));
  const reminders = (await q.query("select kind, detail, first_seen from reminder where task_id = $1 and resolved_at is null", [t.id])).rows;
  const segments = (await q.query("select n, actor, claimed_at, expires_at, renewed_at, ended_at, end_kind, report from round where task_id = $1 order by n", [t.id])).rows;
  const gates = (await q.query("select result, head_sha, mr_iid, missing, created_at, head_source, rules_version from gate_decision where task_id = $1 order by created_at", [t.id])).rows;
  const release = (await q.query("select r.version, r.status from release_task rt join release r on r.id = rt.release_id where rt.task_id = $1 order by r.created_at desc limit 1", [t.id])).rows[0] ?? null;
  const statusEvents = (await q.query("select at, payload from event where subject_type = 'task' and subject_id = $1 and action = 'task.status' order by id", [t.id])).rows;

  // 改动文件（合入请求实际改动 vs 方案影响范围）
  let changes: { files: Array<{ path: string; in_scope: boolean | null }>; fetched: boolean } = { files: [], fetched: false };
  if (mr) {
    try {
      const paths = await forgeOf(deps, p).getMrChanges(p.gitlab_path, mr.mr_iid);
      if (paths) changes = { fetched: true, files: paths.map((f) => ({ path: f, in_scope: plan ? plan.impact_paths.some((g) => pathHits(g, f)) : null })) };
    } catch {
      /* 降级：不显示改动文件 */
    }
  }
  // 放行门「动了哪里」：逐文件增删行（托管端没实现 / 取不到时行数为 null，只显示文件数）
  let fileStats: Map<string, { added: number | null; removed: number | null }> = new Map();
  if (mr && changes.fetched) {
    try {
      const forge = forgeOf(deps, p);
      const st = forge.getMrFileStats ? await forge.getMrFileStats(p.gitlab_path, mr.mr_iid) : null;
      if (st) fileStats = new Map(st.map((x) => [x.path, { added: x.added, removed: x.removed }]));
    } catch {
      /* 降级：没有行数 */
    }
  }

  // 第 17 条：已合入的回退入口要合入提交
  let mergeCommit: string | null = null;
  if (mr && mr.state === "merged")
    try {
      mergeCommit = (await forgeOf(deps, p).getMr(p.gitlab_path, mr.mr_iid))?.merge_commit_sha ?? null;
    } catch {
      /* 降级：回退说明里不写合入提交 */
    }

  // 要你留意（GIX 自动算，只放会改变合不合决定的事）
  const attention: Array<Record<string, unknown>> = [];
  const outside = changes.files.filter((f) => f.in_scope === false);
  if (outside.length) attention.push({ kind: "out_of_scope", text: `改到了图解没提的地方：${outside.map((f) => f.path).slice(0, 5).join("、")}`, files: outside.map((f) => f.path) });
  for (const c of groups.all.filter((x) => x.test_changed))
    attention.push({ kind: "test_changed", text: `${c.code} 的测试在第一次失败后被改过`, check: c.code, files: c.test_changed!.files, commit: c.test_changed!.commit, old: c.test_changed!.old, new: c.test_changed!.new });
  for (const f of review.findings.filter((x) => x.conclusion === "wont_fix"))
    attention.push({ kind: "wont_fix", text: `有不改的审核意见：${String(f.text).slice(0, 80)}`, finding: f.id, detail: f.conclusion_detail });
  for (const a of asks.filter((x) => x.status === "pending" && x.mode === "proceeding"))
    attention.push({ kind: "ask_unanswered", text: `智能体先按建议做了、你没回答过：${a.question}`, card: a.code, suggestion: a.suggestion });
  for (const d of deps2.filter((x) => !x.merged)) attention.push({ kind: "dependency", text: `依赖 ${d.ref} 还没合入`, task: d.ref });
  if ("target_moved" in gate && gate.target_moved && !gate.new_commits)
    attention.push({ kind: "target_moved", text: `目标分支 ${gate.target_moved.branch} 在门判后前进了（${gate.target_moved.from.slice(0, 8)} → ${gate.target_moved.to.slice(0, 8)}），能不能干净合入要重判：智能体先同步 ${gate.target_moved.branch} 再 gate_check`, mr_iid: gate.mr_iid });
  if ("new_commits" in gate && gate.new_commits) attention.push({ kind: "new_commits", text: `合入请求在门判后又有新提交（${String(gate.judged_head_sha).slice(0, 8)} → ${String(head).slice(0, 8)}），证据要按新提交重判`, mr_iid: gate.mr_iid });
  if ("stale_note" in gate && gate.stale_note) attention.push({ kind: "gate_legacy", text: gate.stale_note, mr_iid: gate.mr_iid });
  if ("head_note" in gate && gate.head_note) attention.push({ kind: "head_unverified", text: `最近一次门判${gate.head_note}：GitLab 恢复后重跑 gate_check 核对`, head_source: gate.head_source });
  for (const r of reminders) attention.push({ kind: r.kind, text: (r.detail as { text?: string }).text ?? r.kind, since: r.first_seen });
  // 开始门（S2 / S4）：任务模型改过、检查项相对基线被删 / 放宽——只提示，不进合入门
  attention.push(...startAttention(start));
  // D3：同一句话只出现一次（门判提示与提醒可能同文）
  const seenText = new Set<string>();
  const uniq = attention.filter((a) => (seenText.has(String(a.text)) ? false : (seenText.add(String(a.text)), true)));
  attention.splice(0, attention.length, ...uniq);

  // 过程时间线：节点、发问与回答原话、审核轮次与结论、门的变化、方案各版、合入
  const feedback = await feedbackOf(q, t.id);
  // P4：干活记录（节点、方案各版、开始档案各版、旧发问卡问答、审核轮次、门判）按各自的只追加表；人和门上的事一律从 event 表生成（task/timeline.ts）
  const work: TimelineItem[] = [];
  for (const m of milestones) work.push({ at: m.created_at, kind: "milestone", text: m.name, note: m.note, actor: m.actor });
  for (const d of history) work.push({ at: d.created_at, kind: "plan", text: `方案 v${d.version}`, version: d.version, explain_url: planDocView(deps.config, p.key, t, d, false).explain_url, by: d.created_by });
  for (const d of start.intent_history) work.push({ at: d.at, kind: "intent", text: `开始档案 v${d.version}（${d.readiness === "ready" ? "信息齐备" : "需要对齐"}）`, version: d.version, readiness: d.readiness, by: d.by });
  for (const a of asks) {
    work.push({ at: a.asked_at, kind: "ask", text: a.question, card: a.code, mode: a.mode, by: a.asked_by });
    if (a.answer) work.push({ at: a.answer.at!, kind: "answer", text: a.answer.quote ?? a.answer.text ?? a.answer.option_label ?? "", card: a.code, option: a.answer.option_label, by: a.answer.by });
  }
  const voidAsks = await voidAsksOf(q, t.id);
  for (const a of voidAsks) work.push({ at: a.asked_at, kind: "ask", text: a.question, card: a.code, mode: a.mode, by: a.asked_by, void: true });
  for (const r of review.rounds) work.push({ at: r.at, kind: "review_round", text: `审核第 ${r.n} 轮（${r.by}）：${r.findings.length} 条意见${r.open ? `，${r.open} 条没结论` : ""}`, n: r.n, by: r.by, by_kind: r.by_kind, reviewer: r.reviewer, findings: r.findings });
  let lastGate: string | null = null;
  for (const g of gates) {
    const legacyRules = isLegacyGate(g);
    const key = `${g.result}|${g.head_source ? "rec" : "gl"}|${legacyRules ? "old" : "new"}`;
    if (key === lastGate) continue;
    lastGate = key;
    // D3：「头提交未经 GitLab 实时核对」不再拼进每条文字（门那里只说一次），这里只留标记
    work.push({ at: g.created_at, kind: "gate", text: g.result === "pass" ? `门：通过（${String(g.head_sha).slice(0, 8)}）` : `门：还不能合（缺 ${(g.missing as unknown[]).length} 项）`, result: g.result, mr_iid: g.mr_iid, head_sha: g.head_sha, head_source: g.head_source ?? null, head_unverified: !!g.head_source, ...(legacyRules ? { legacy_rules: true } : {}) });
  }
  const evTimeline = await eventTimeline(q, t.id, {
    contractHistory: (start.contract?.history ?? []) as TimelineRefs["contractHistory"],
    backs: backs.map((b) => ({ code: b.code, title: b.title, case_label: b.case_label, asked_at: b.asked_at, asked_by: b.asked_by, answer: b.answer ? { option: b.answer.option, label: b.answer.label ?? null, by: b.answer.by, at: b.answer.at ?? null } : null, void: b.void ? { at: b.void.at ?? null, why: b.void.why ?? null } : null })),
    chatHistory: chatWait.history,
    voidAsks,
    rejects: feedback.rejects.map((r) => ({ id: r.id, scope: r.scope, reason: r.reason, text: r.text, anchor: r.anchor, consequence: r.consequence, mr_iid: r.mr_iid ?? null, at: r.at, by: r.by, withdrawn: r.withdrawn ?? null })),
    questions: feedback.questions.map((x) => ({ code: x.code, at: x.at, by: x.by, anchor: x.anchor })),
  });
  // 已合入但没留下合入事件的老数据（合入发生在事件流水接上之前）：按合入请求记录补一笔
  const mergedSeen = new Set(evTimeline.filter((x) => x.kind === "merge").map((x) => Number(x.mr_iid)));
  for (const m of mrs.filter((x) => x.state === "merged" && x.merged_at && !mergedSeen.has(Number(x.mr_iid)))) work.push({ at: m.merged_at, kind: "merge", text: `合入 !${m.mr_iid}`, mr_iid: m.mr_iid });
  const timeline = mergeTimeline(work, evTimeline);

  // Codex r2 G8：起止与 stats cost_distribution 同一个计算（trail/slices.ts taskWindow）
  const win = await taskWindow(q, t.id, deps.now().toISOString());
  const first = win.start;
  const end = win.end;
  const askedInPlan = asks.some((a) => a.before_mr === true);
  const durationMs = first && end ? Date.parse(end) - Date.parse(first) : null;
  const cost = await trailCost(q, t.id);
  // D2：耗时按「谁在等」切片 + 花费按读 / 写 / 缓存拆
  const slices = await taskSlices(q, t.id, first, end);
  const costSplit = await taskCostSplit(q, t.id, deps.config.pricing);
  const next0 = await computeNext(q, t);
  // L-40：目标分支在门判后前进了——旧门判过期，不管它原来红绿，都要执行端先同步目标分支再重判
  const next =
    "target_moved" in gate && gate.target_moved && !gate.new_commits
      ? { text: `${ref} 的合入请求 !${gate.mr_iid} 门判后目标分支 ${gate.target_moved.branch} 前进了：智能体先同步 ${gate.target_moved.branch}（合进来或 rebase）再 gate_check`, waiting_on: "agent" as const, command: claimCommand(ref, true) }
      : next0;
  const conclusion = plan?.summary ?? null;
  const selfReported = await selfReportedOf(q, t.id);
  // 审核 RV-4ef27485 第 2 条：回归只认按现在的有效判定没过的检查（未被门选中的流水线上的失败不算这一版回归）
  const liveRegs = groups.regressions.filter((r) => groups.all.find((c) => c.code === r.check)?.state !== "pass");
  // 融合 W2 G7 / G9：头提交上的草图核对结果（架构检查证据）与去架构台的深链
  const sketch = await sketchCheckOf(q, t.id, gate.head_sha ?? head);
  const archGate = await archGateOf(q, t.id, gate.head_sha ?? head);
  const archLink = archLinkFor(deps, p.key, ref, {
    head: gate.head_sha ?? head,
    base: ("merge_check" in gate ? (gate.merge_check as MrMergeability | null)?.target_sha : null) ?? (await targetShaOf(q, t.id, gate.head_sha ?? head)),
    sketch,
    agreed: await agreedSketchOf(q, t.id),
    back: releasePageUrl(deps.config, p.key, t),
  });
  const brief = releaseBrief({
    plan: plan ? { version: plan.version, outcome: plan.outcome, summary: plan.summary, deviations: plan.deviations, areas: plan.areas, impact_paths: plan.impact_paths } : null,
    intentHistory: start.intent_history,
    checksDiff: start.checks_diff,
    checkNames: new Map(groups.all.map((c) => [c.code, c.name])),
    files: changes.fetched ? changes.files.map((f) => ({ path: f.path, in_scope: f.in_scope, added: fileStats.get(f.path)?.added ?? null, removed: fileStats.get(f.path)?.removed ?? null })) : null,
    outside: outside.map((f) => f.path),
    asks: asks.filter((a) => a.status === "pending" && a.mode === "proceeding").map((a) => ({ code: a.code, question: a.question })),
    answered: new Set([...asks.filter((a) => a.answer).map((a) => a.code.toUpperCase()), ...backs.filter((b) => b.status === "authorized").map((b) => b.code.toUpperCase())]),
    backs: backs.filter((b) => b.status === "authorized").map((b) => ({
      code: b.code, title: b.title, case_label: b.case_label,
      before: b.before.map((x) => x.text).join("；") || null, after: b.answer ? (b.after[b.answer.option]?.text ?? null) : null,
      label: b.answer?.label ?? null, at: b.answer?.at ?? null,
    })),
    regressions: liveRegs,
    sketch,
    archLink,
    plannedUndescribed: plannedUndescribedBrief(archGate),
    plannedNew: plannedNewBrief(archGate, sketch),
    trust: trustOf({
      gate: { state: gate.state, head_sha: gate.head_sha, judged_head_sha: gate.judged_head_sha, target_moved: "target_moved" in gate ? gate.target_moved : null, checks: { passed: groups.pre_merge_summary.passed, total: groups.pre_merge_summary.total } },
      rounds: review.rounds,
      reviewRisk: [...segments].reverse().map((x) => (x.report as { review_risk?: string } | null)?.review_risk).find((x) => !!x) ?? null,
      selfReported: selfReported.map((x) => x.code),
      testChanged: groups.all.filter((x) => x.test_changed).map((x) => x.code),
      questionsOpen: feedback.questions.filter((x) => !x.reply).length,
    }),
  });
  // 第三轮 S3：按小档立项的任务实际超出（改动 > 5 个文件，或出现结构变化）→ 放行门一句提示，只提示、不拦
  const tierCard = (await q.query<{ code: string; tier: Tier | null }>(
    "select code, payload->'tier' as tier from card where task_id = $1 and type in ('intake', 'start') and status = 'confirmed' order by no desc limit 1",
    [t.id],
  )).rows[0];
  const overrun = tierOverrun(tierCard?.tier ?? null, tierCard?.code ?? null, brief);
  if (overrun) Object.assign(brief, { tier_overrun: overrun });
  // 第三轮 S2：放行门的落点图例——交方案时存的；旧方案档案没有就用卡上存的（开工约定那张），再没有不出这个键
  const legend = (plan as { arch_legend?: unknown } | null)?.arch_legend ?? (await lastLegend(q, t.id));
  if (legend) Object.assign(brief, { legend });
  const lastReviewRun = (await q.query<{ status: string; waive_reason: string | null }>("select status, waive_reason from review_run where task_id = $1 order by created_at desc limit 1", [t.id])).rows[0] ?? null;
  // gix#10016：每次 GIX 拉起的审核（第几轮、审核者、模型、推理强度、谁配的），任务页和放行门都看得到
  const reviewRuns = (
    await q.query(
      `select n, reviewer, model, effort, configured_by, plan_rounds, status, commit_sha, created_at, finished_at, findings from review_run where task_id = $1 order by created_at`,
      [t.id],
    )
  ).rows.map((r) => ({ ...r, run_text: runText(r) }));
  const reviewSummary = reviewSummaryOf({
    plan: start.contract?.review ? { mode: start.contract.review.mode, by: start.contract.review.by, text: start.contract.review_text ?? planText(start.contract.review), confirmed: !!start.contract.review_locked } : null,
    runs: reviewRuns.filter((r) => r.status === "done").map((r) => r.run_text),
    // 审核 RV-e4f656a4 第 3 条：GIX 拉起、却没审成的那次里记下的意见不算审过一轮（意见本身照旧各自要结论）
    // 审完的 GIX 拉起按 runs 算；这里只数没挂审核记录的旧批次（手动兜底 / 以前的），两者在摘要里相加
    rounds: review.rounds.filter((r) => r.by_kind !== "human" && !(r.reviewer as { run?: unknown }).run).length,
    findings: review.findings, regressions: liveRegs, lastRun: lastReviewRun,
    // 审核 RV-e4f656a4 第 4 条：约定里锁定了要审，之前的智能体免审记录不算
    skip: skip && !(start.contract?.review?.mode === "review" && start.contract.review_locked) ? { reason: skip.reason, at: new Date(String(skip.at instanceof Date ? skip.at.toISOString() : skip.at)).toISOString() } : null,
  });
  const checkLite = groups.all.map((c) => ({ code: c.code, name: c.name, when: c.when, state: c.state, head_run: c.head_run }));
  const releaseState = releaseStateOf({
    status: t.status,
    mr: mr ? { iid: mr.mr_iid, state: mr.state, merged_at: mr.merged_at, merge_commit_sha: mergeCommit } : null,
    gate: { ...gate, missing: (gate.missing ?? []) as never, merge_check: ("merge_check" in gate ? gate.merge_check : null) as never, target_moved: ("target_moved" in gate ? gate.target_moved : null) as never, stale: "stale" in gate ? !!gate.stale : false },
    cards: brief.attention.cards,
    checks: checkLite,
    checksSummary: { passed: groups.pre_merge_summary.passed, total: groups.pre_merge_summary.total },
    regressions: liveRegs,
    review: reviewSummary,
    rejects: feedback.rejects.map((r) => ({ id: r.id, scope: r.scope, anchor: r.anchor, text: r.text, reason: r.reason, consequence: r.consequence, at: r.at, by: r.by, finding: r.finding?.conclusion ?? null, withdrawn_at: r.withdrawn?.at ?? null })),
    agent: null,
    now: milestones.length ? milestones[milestones.length - 1]!.name : null,
    title: t.title,
    backs: backs.filter((b) => b.status === "pending").map((b) => ({ code: b.code, title: b.title })),
    reviewLast: lastReviewRun?.status ?? null,
  });
  // P4（X1 / X2）：任务阶段、门结论、当前待办分开存，任务列表 / 等你 / 角标只读这一份
  const board = await boardFor(q, deps, t, {
    ref, release: releaseState, contract: start.contract ? { status: start.contract.status, status_label: start.contract.status_label, authorized: (start.contract.history ?? []).some((h) => h.kind === "amend") } : null, backs, chat: chatWait,
    hasOpenMr: mrs.some((m) => m.state === "opened"), now: milestones.length ? milestones[milestones.length - 1]!.name : null,
    releaseSince: [...gates].reverse().find((g) => g.result === "pass")?.created_at ?? null, statusReason: statusEvents.length ? String(statusEvents[statusEvents.length - 1]!.payload.reason ?? "") || null : null,
    mergedMr: [...mrs].reverse().find((m) => m.state === "merged") ?? null,
  });
  // 每张对照卡：这一版有没有验证、打回状态（放行门直接渲染，不在界面另算）
  const liveRejects = feedback.rejects.filter((r) => !r.withdrawn && r.scope === "part");
  for (const c of brief.attention.cards as Array<Record<string, unknown> & (typeof brief.attention.cards)[number]>) {
    if (c.group !== "ask") c.verified = devVerifyOf(c, checkLite, gate.head_sha);
    // gix#10019：卡上的「建议」由 GIX 按有没有解释、这一版验没验算（已合入不给）
    if (c.group === "dev" || c.group === "decided") c.advice = adviceOf(c, c.verified as never, releaseState.k === "merged", { archLink: !!archLink });
    const rj = liveRejects.find((r) => r.anchor?.ref === c.id);
    c.back = rj ? { id: rj.id, state: rj.finding?.conclusion === "open" ? "open" : "done", consequence: rj.consequence, at: rj.at, text: rj.text } : null;
  }

  return {
    ref, project: p.key, code: t.code, issue_iid: t.issue_iid, title: t.title, kind: t.kind, kind_label: KIND_LABEL[t.kind],
    /** gix#10011：智能体自建（建任务的是智能体）；ack = null 表示人还没看过（进「等你」） */
    self_made: selfMadeOf(t), created_by: t.created_by,
    status: t.status, ...st,
    page_url: taskPageUrl(deps.config, p.key, t),
    issue: await issueOf(deps, p, t),
    /** LF-D1：托管端（local 时 issue / 合入请求链接指向 GIX 本地页面，合入由人在审阅页点或 gix3 mr merge） */
    forge: p.forge,
    mr: mr ? { iid: mr.mr_iid, source_branch: mr.source_branch, head_sha: head ?? mr.head_sha, state: mr.state, merged_at: mr.merged_at, merge_commit_sha: mergeCommit, web_url: p.forge === "local" ? `${localBaseUrl(deps, p)}/-/merge_requests/${mr.mr_iid}` : null } : null,
    mrs,
    gate: {
      ...gate,
      checks: { passed: groups.pre_merge_summary.passed, total: groups.pre_merge_summary.total, state: groups.pre_merge_summary.state, not_passed: groups.pre_merge_summary.not_passed },
      ...(await gateExtrasOf(q, t, plan, gate)),
    },
    conclusion,
    attention,
    plan: plan ? planDocView(deps.config, p.key, t, plan) : null,
    plan_history: history.map((d) => planDocView(deps.config, p.key, t, d, false)),
    /** 开始门（S1 / S6）：最新开始档案的任务模型（没有为 null）与历次版本 */
    intent: start.intent,
    intent_history: start.intent_history,
    /** P1 开工约定（唯一一份；放行门「当初要做的」、开始门回看都读它）：{ status, confirmed_by?, confirmed_at?, goal_line, items: [{ id, part, text, origin: you|agent|ai, source? }] }；没有开始档案为 null。放行门经 task/contract.ts 标 from=contract（P1 的约定）/ intent（退回开始档案） */
    start_contract: releaseContractOf({ start_contract: start.contract ? ({ ...start.contract, explain_url: start.contract.explain_version ? explainUrl(deps.config, p.key, taskSlug(t), start.contract.explain_version) : null } as never) : null }, start.intent),
    /** S2：相对最新开始档案基线的检查项差异（没有开始档案为 null） */
    checks_diff: start.checks_diff,
    /** S6：偏离清单（只提示） */
    deviations: deviationsOf({ start, plans: history, asks, outside: outside.map((f) => f.path), selfReported, questions: feedback.questions }),
    /** 放行门四层（RG-D*）：结果一句话、能信吗、要你看（实质偏离卡 + 措辞调整）、动了哪里（区域表） */
    brief,
    /** 放行状态（第 17 版 R3 / X1；task/release-state.ts）：放行门、任务列表、「等你」那一行、角标都只读这一份 */
    release_state: releaseState,
    /** P4 看板记录（task/board.ts）：stage 任务阶段 / gate 门结论 / todo 当前待办（按两道门分组）/ row 任务列表一行；「等你」、任务列表、角标都读它 */
    board,
    review_summary: reviewSummary,
    /** gix#10016：每次 GIX 拉起的交叉审核：第几轮、审核者、模型、推理强度、谁配的（人 / 项目默认 / GIX 建议） */
    review_runs: reviewRuns,
    /** P2（第 17 版 M1）：停在对话里等你回答 · 等了多久 · 去哪里答；history 是每次等人 */
    chat_wait: chatWait,
    /** P2（第 17 版 M2–M5）：回开始门的提案（待答 / 已授权 · 选了什么 / 已作废） */
    back_to_start: backs,
    /** 验收项 b：每次检查运行开始时固化的验收集合与结果 */
    run_scopes: groups.run_scopes,
    /** S7：人的追问（带最新回答）与打回 */
    feedback,
    checks: {
      rule: groups.rule,
      agent: groups.agent,
      accept: groups.accept_summary,
      rules_hit: hits.map((h) => ({ rule_id: h.rule.id, paths: h.rule.paths, must_have: h.rule.must_have, run_when: h.rule.run_when, reason: h.rule.reason, matched: h.matched })),
      none_required: hits.length === 0,
    },
    changes,
    release,
    process: {
      summary: {
        started_at: first, ended_at: end, duration_ms: durationMs, asks: asks.length, review_rounds: review.rounds.length, segments: segments.length,
        cost, // K2：执行记录合计（没有执行记录为 null）
        slices, // D2：智能体干活 / 等人 / 等外部 / 未归类（口径见 slices.note）
        cost_split: costSplit, // D2：花费按读 / 写 / 缓存拆（元）
        headline: processHeadline({ duration_ms: durationMs, cny: cost?.cny ?? null, asks: asks.length, review_rounds: review.rounds.length }),
      },
      sessions: await trailsOf(q, t.id), // K2：会话摘要 + 本机路径
      timeline,
      segments,
      review_rounds: review.rounds,
      asks,
      milestones,
    },
    archive: { leads, issues: await issuesOf(q, t.id), rules_hit: hits.map((h) => ({ paths: h.rule.paths, matched: h.matched })), dependencies: deps2, summary: t.summary, scope: t.scope, priority: t.priority, severity: t.severity },
    stats: { asked_in_plan: askedInPlan, asks: asks.length, human_findings: review.findings.filter((f) => f.by_kind === "human").length },
    now: milestones.length ? { text: milestones[milestones.length - 1]!.name, at: milestones[milestones.length - 1]!.created_at } : null,
    next: { ...next, claim_command: claimCommand(ref, segments.length > 0) },
    review_findings: review.findings,
  };
}

/* ───────── task_get 摘要（精简改造 B4 / 接口约定 1） ───────── */

const cut = (s: unknown, n: number) => {
  if (s === null || s === undefined) return null;
  const x = String(s).replace(/\s+/g, " ").trim();
  return x.length > n ? `${x.slice(0, n - 1)}…` : x;
};

/**
 * task_get detail=summary：智能体默认拿这个（目标 ≤ 8KB）。只放「现在能不能合、缺什么、谁来补、下一步」要的东西：
 * 基本信息、state / now、门（结果 + 缺项，每条带 who；旧规则下的门判已归一并标 stale）、检查项小结、未答发问、最新方案一句话、attention、next、耗时切片。
 * 方案全文、证据、时间线、审核意见原文、档案 → detail=full。
 */
export function taskSummary(v: Awaited<ReturnType<typeof taskView>>) {
  const g = v.gate as Record<string, unknown> & { missing?: unknown[]; checks?: Record<string, unknown> };
  const checks = [...v.checks.rule, ...v.checks.agent];
  const sum = v.process.summary;
  return {
    detail: "summary" as const,
    ref: v.ref, project: v.project, code: v.code, issue_iid: v.issue_iid, title: v.title, kind: v.kind, self_made: v.self_made,
    status: v.status, state: (v as Record<string, unknown>).state, state_label: (v as Record<string, unknown>).state_label ?? null,
    page_url: v.page_url, issue_url: v.issue.url,
    mr: v.mr ? { iid: v.mr.iid, state: v.mr.state, head_sha: v.mr.head_sha, source_branch: v.mr.source_branch } : null,
    gate: {
      state: g.state, label: g.label, mr_iid: g.mr_iid, head_sha: g.head_sha, judged_head_sha: g.judged_head_sha, at: g.at,
      head_note: (g.head_note as string | null | undefined) ?? null,
      ...(g.stale ? { stale: true, stale_note: g.stale_note } : {}),
      checks: g.checks ? { passed: g.checks.passed, total: g.checks.total, state: g.checks.state } : null,
      missing: ((g.missing ?? []) as Array<Record<string, unknown>>).map((m) => ({
        kind: m.kind, ref: m.ref ?? null, state: m.state ?? null, reason: cut(m.reason, 160), hint: cut(m.hint, 160),
        who: m.who ?? defaultWho(m),
      })),
    },
    checks: checks.map((c) => ({ code: c.code, name: cut(c.name, 60), category: c.category, when: c.when, source: c.source, state: c.state, ...(c.state !== "pass" && c.reason ? { reason: cut(c.reason, 120) } : {}) })),
    asks_open: v.process.asks.filter((a) => a.status === "pending").map((a) => ({ code: a.code, mode: a.mode, question: cut(a.question, 200), suggestion: a.suggestion ? a.suggestion.option : null, asked_at: a.asked_at })),
    plan: v.plan ? { version: (v.plan as Record<string, unknown>).version, summary: cut(v.conclusion, 240), explain_url: (v.plan as Record<string, unknown>).explain_url ?? null } : null,
    /** 开始门：{ readiness, goal, inferred }（没有开始档案为 null） */
    intent: ((b) => (b ? { ...b, goal: cut(b.goal, 200) } : null))(intentBrief(v.intent)),
    /** P1 开工约定（同 detail=full） */
    start_contract: v.start_contract,
    /** P2：停在对话里等你回答（没在等为 null）；回开始门待答的提案；审核摘要（含免审） */
    chat_wait: v.chat_wait.waiting ? { text: v.chat_wait.text, where_text: v.chat_wait.where_text, since: v.chat_wait.since, waited_minutes: v.chat_wait.waited_minutes } : null,
    back_pending: v.back_to_start.filter((b) => b.status === "pending").map((b) => ({ code: b.code, case_label: b.case_label, title: b.title, waited_minutes: b.waited_minutes })),
    review_summary: { state: v.review_summary.state, text: v.review_summary.text, waive_reason: v.review_summary.waive_reason, plan_text: v.review_summary.plan_text ?? null },
    /** P4：任务阶段 / 门结论 / 当前待办（同 detail=full） */
    board: v.board,
    attention: v.attention.map((a) => ({ kind: a.kind, text: cut(a.text, 200) })),
    review: { rounds: v.process.review_rounds.length, open: v.review_findings.filter((f) => f.conclusion === "open").length },
    time: { duration_ms: sum.duration_ms, headline: sum.headline, slices: sum.slices ? { agent_ms: sum.slices.agent_ms, human_ms: sum.slices.human_ms, external_ms: sum.slices.external_ms, unclassified_ms: sum.slices.unclassified_ms } : null },
    now: v.now,
    next: v.next,
    more: "方案全文、证据、过程时间线、审核意见原文、档案：task_get 带 detail: \"full\"",
  };
}

/** P4：给 boardOf 取开始门卡与自建的事实（view.ts 已有的数据直接传进来） */
export async function boardFor(
  q: Queryable,
  deps: ServiceDeps,
  t: TaskRow,
  o: { ref: string; release: Parameters<typeof boardOf>[0]["release"]; contract: Parameters<typeof boardOf>[0]["contract"]; backs: BackView[]; chat: Awaited<ReturnType<typeof chatWaitOf>>; hasOpenMr: boolean; now: string | null; releaseSince: string | Date | null; statusReason: string | null; mergedMr?: { mr_iid: number; merged_at: string | Date | null } | null },
) {
  const now = deps.now();
  const sc = (
    await q.query<{ code: string; title: string; status: string; created_at: string | Date; decided_at: string | Date | null; line: string | null; revoked: boolean; rewrite: boolean }>(
      `select code, title, status, created_at, decided_at, payload->>'line' as line, (payload->'revoked_from') is not null and payload->'revoked_from' <> 'null'::jsonb as revoked,
              (payload->'rewrite') is not null and payload->'rewrite' <> 'null'::jsonb as rewrite
         from card where task_id = $1 and type = 'start' order by no desc limit 1`,
      [t.id],
    )
  ).rows[0];
  const iso = (x: string | Date | null) => (x == null ? null : x instanceof Date ? x.toISOString() : new Date(x).toISOString());
  const pending = sc && sc.status === "pending" ? { code: sc.code, title: sc.title, line: sc.line, since: iso(sc.created_at)!, waited_minutes: Math.max(0, Math.round((now.getTime() - Date.parse(iso(sc.created_at)!)) / 60000)), revoked: sc.revoked, rewrite: sc.rewrite } : null;
  const rewriting = sc && sc.status === "revise" ? { code: sc.code, at: iso(sc.decided_at) } : null;
  const self = selfMadeOf(t);
  return boardOf(
    {
      ref: o.ref, title: t.title, status: t.status, status_reason: o.statusReason, updated_at: iso(t.updated_at as unknown as string), release_since: iso(o.releaseSince), has_open_mr: o.hasOpenMr,
      release: o.release, start: { pending, rewriting }, contract: o.contract,
      backs: o.backs.map((b) => ({ code: b.code, title: b.title, case_label: b.case_label, status: b.status, asked_at: b.asked_at, waited_minutes: b.waited_minutes })),
      chat: { waiting: o.chat.waiting, text: o.chat.text, where_text: o.chat.where_text, since: o.chat.since, waited_minutes: o.chat.waited_minutes },
      self: self ? { by: self.by, at: (self as { at?: string | null }).at ?? null, ack: self.ack, via_label: (self as { via_label?: string | null }).via_label ?? null } : null,
      now: o.now,
      merged_mr: o.mergedMr ? { iid: Number(o.mergedMr.mr_iid), at: iso(o.mergedMr.merged_at) } : null,
    },
    now,
  );
}

/* ───────── 融合 W2 G9：去架构台的深链 ───────── */

/** 执行机证据里记的目标分支提交（GIX_TARGET_SHA）：门还没判、取不到合并检查时给深链当 base */
async function targetShaOf(q: Queryable, taskId: string, head: string | null): Promise<string | null> {
  if (!head) return null;
  const r = await q.query<{ sha: string | null }>(
    `select e.facts->>'target_sha' as sha from evidence e join "check" c on c.id = e.check_id
      where c.task_id = $1 and e.commit_sha = $2 and e.facts ? 'target_sha' order by e.fetched_at desc limit 1`,
    [taskId, head],
  );
  return r.rows[0]?.sha ?? null;
}

/** 深链：涉及模块取草图核对里提到的模块，选中第一处没认可的偏离；约定里有草图时带草图引用 `<任务号>/plan/<版本>` */
function archLinkFor(
  deps: ServiceDeps,
  projectKey: string,
  ref: string,
  o: { head: string | null; base: string | null | undefined; sketch: SketchFacts | null; agreed: { version: number; sketch: string } | null; back: string | null },
): string | null {
  const devs = o.sketch && !o.sketch.error ? o.sketch.deviations : [];
  const open = devs.filter((d) => d.severity !== "info");
  return archLinkOf(deps.config.archDesk, {
    projectKey,
    taskRef: ref,
    head: o.head,
    base: o.base ?? null,
    modules: devs.flatMap((d) => d.modules.map((m) => m.id)),
    sel: open.find((d) => d.anchor)?.anchor ?? null,
    sketchRef: o.agreed ? `${ref}/plan/${o.agreed.version}` : null,
    // 49 号裁决 C-1 (a)：X7 接通前额外带草图原文（超长不带）
    sketchYaml: o.agreed?.sketch ?? null,
    back: o.back,
  });
}

/**
 * 深链的 `back`（W2 裁决 D2）：本任务放行门页面（任务审阅页）的绝对地址，用服务自身的对外地址拼——
 * 和合入门写到 GitLab 的审阅页链接同一个口径（reviewBaseUrl，没配用 publicUrl）；都推不出 http(s) 地址就不带。
 */
function releasePageUrl(config: ServiceDeps["config"], projectKey: string, t: Pick<TaskRow, "code" | "issue_iid">): string | null {
  const base = config.reviewBaseUrl || config.publicUrl;
  return base && /^https?:\/\//i.test(base) ? taskPageUrl({ publicUrl: base }, projectKey, t) : null;
}
