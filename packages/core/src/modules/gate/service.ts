import { actorText, type Actor } from "../../domain/actor.ts";
import { GateDecision, type Project, type Task } from "../../domain/entities.ts";
import type { ServiceDeps, ToolCtx } from "../../context.ts";
import { allocNo } from "../../db/numbering.ts";
import { getProject } from "../../repo/project.ts";
import { getTaskByCode } from "../../repo/task.ts";
import type { Queryable } from "../../db/pool.ts";
import { lockTask, parseIssueRef } from "../task/repo.ts";
import { syncIssueNote } from "../task/create.ts";
import { ensureRuleChecks } from "../plan/checks.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { shortFp } from "../evidence/hash.ts";
import { w2Hooks, type MissingRuleItem } from "../evidence/hooks.ts";
import { listChecks } from "../evidence/repo.ts";
import { fetchCi, fetchFromRoundReports, LOCAL_CI_HINT, noteTestChanged, testFilesOf, testFingerprintAt, type FetchResult } from "../evidence/service.ts";
import { openFindings } from "../review/service.ts";
import { criteriaHashOf, hasRunSpec, judgeCheck, persistVerdict, subjectKindOf, type CheckVerdict } from "../verdict/service.ts";
import { latestPlanDoc } from "../plan/service.ts";
import { lintForTask, readExplainFile } from "../explain/service.ts";
import { lintSummary, type LintResult } from "../explain/lint.ts";
import { publishGate, reviewPageUrl, writePending, type GitlabSync } from "./gitlab.ts";
import { headNote, resolveMrHead } from "./head.ts";
import { forgeOf, isLocalForge, mergeWhere } from "../../forge/index.ts";

/** 合入门（G8）与绕过核对。 */

export interface GateMissing {
  /** K1：门只问证据——检查项、规则下限、审核意见、依赖、环境（阶段 / 卡 / 档位 / 验证设计 / 零检查项这些结构性缺项已删） */
  kind: "check" | "rule" | "review_finding" | "review_batch" | "review_run" | "dependency" | "env" | "explain";
  ref: string;
  state?: string;
  reason: string;
  hint: string;
}

export interface GateInput {
  project: string;
  mr_iid: number;
  task?: string;
  package_fingerprint?: string;
  /** 判之前先按轮次汇报的证据位置去取、并取 MR 头提交的 CI（默认 true） */
  auto_fetch?: boolean;
}

export const NOTE_PREFIX = "GIX 通过 · 版本 ";

const CLOSED = ["done", "dropped", "shelved"];

/**
 * F1-2：MR ↔ 任务只认 task_mr 登记（round_report 带 mr_iid 时写）。给了 task 只做核对：
 * 已登记则必须一致；没登记一律要求先汇报，不接受调用方指定任意任务。
 */
async function taskForMr(deps: ServiceDeps, project: Project, mrIid: number, taskCode?: string): Promise<Task> {
  const r = await deps.db.query(`select t.code from task_mr m join task t on t.id = m.task_id where m.project_id = $1 and m.mr_iid = $2`, [project.id, mrIid]);
  if (!r.rows[0])
    throw new GixError(
      "mr_not_reported",
      `MR !${mrIid} 还没登记到任何任务`,
      `先 round_report 汇报这个合入请求（带 mr_iid: ${mrIid}${taskCode ? `，task: ${taskCode}` : ""}），GIX 据此登记 MR ↔ 任务后再 gate_check`,
    );
  const code = r.rows[0].code as string;
  const given = taskCode ? ((p) => (p ? `#${p.iid}` : taskCode.trim().toUpperCase()))(parseIssueRef(taskCode)) : null;
  if (given && given !== code)
    throw new GixError("bad_input", `MR !${mrIid} 登记在 ${code}，不是 ${taskCode}`, `合入门按登记的任务判；不要给 task，或给 ${code}`);
  const task = await getTaskByCode(deps.db, project.id, code);
  if (CLOSED.includes(task.status)) throw new GixError("task_closed", `${task.code} 已是「${task.status}」，不再判合入门`, "已完成 / 不做 / 先放着的任务不能合入");
  return task;
}

/** F1-3：判定用的包指纹只认绑在头提交上的——登记里 commit = 头提交的包，或证据声明的构建提交 = 头提交的包 */
export async function headBoundPackageFp(q: Queryable, taskId: string, head: string): Promise<string | null> {
  const r = await q.query(
    `select vr.subject_fingerprint from verify_registration vr join "check" c on c.id = vr.check_id
      where c.task_id = $1 and vr.expect->>'commit' = $2 order by vr.created_at desc limit 1`,
    [taskId, head],
  );
  if (r.rows[0]) return r.rows[0].subject_fingerprint;
  const e = await q.query(
    `select e.subject_fingerprint from evidence e join "check" c on c.id = e.check_id
      where c.task_id = $1 and e.commit_sha = $2 and e.subject_fingerprint is not null and e.source in ('remote','local_smoke') order by e.fetched_at desc limit 1`,
    [taskId, head],
  );
  return e.rows[0]?.subject_fingerprint ?? null;
}

/** LF-D6：本地托管项目里没登记执行命令的单测项缺证据 → 提示改用本机 runner（不给 CI 的提示） */
function localCiHint(project: Project, checks: Array<Parameters<typeof hasRunSpec>[0] & { id: string; category: string }>, v: CheckVerdict): string | null {
  if (!isLocalForge(project) || v.category !== "unit" || v.state !== "missing") return null;
  const c = checks.find((x) => x.id === v.check_id);
  return c && !hasRunSpec(c) ? LOCAL_CI_HINT : null;
}

const RULE_HINT = "项目规则要求这类检查项：GIX 会自动补成「规则要求」检查项，取到证据即可；确实不需要走豁免";

export async function gateCheck(ctx: ToolCtx, i: GateInput) {
  const { deps } = ctx;
  const project = await getProject(deps.db, i.project);
  // R-D12：GitLab 不通时退回 GIX 记录的头提交（门判结果标明「未经 GitLab 实时核对」）
  const mr = await resolveMrHead(deps, project, i.mr_iid);
  const headSource = mr.source.source === "gitlab" ? null : mr.source;
  if (mr.state !== "opened") throw new GixError("bad_input", `MR !${i.mr_iid} 状态是 ${mr.state}，不是待合入`, "合入门只判开着的 MR");
  const task = await taskForMr(deps, project, i.mr_iid, i.task);
  const head = mr.sha;
  // K3（X8）：先给头提交写 pending（判定中），CI job 看到会等；写失败不挡
  const url = reviewPageUrl(deps, project.key, task);
  const pending = await writePending(deps, project, head, url);

  // 先取证：汇报里的证据位置 + 头提交的 CI（取不到不挡，按缺证据判）
  let auto: FetchResult | null = null;
  const autoErrors: Array<{ what: string; message: string }> = [];
  if (i.auto_fetch !== false) {
    try {
      auto = await fetchFromRoundReports(ctx, project, task, { auto: true });
    } catch (e) {
      autoErrors.push({ what: "round_report", message: (e as Error).message });
    }
    const units = (await listChecks(deps.db, task.id)).filter((c) => c.category === "unit" && c.run_when === "pre_merge");
    // F1-4：判据变了，旧判据下取的 CI 不算，要按当前判据重取
    const stale = [];
    for (const c of units) {
      const have = await deps.db.query(`select 1 from evidence where check_id = $1 and commit_sha = $2 and source = 'ci' and criteria_hash = $3 limit 1`, [c.id, head, criteriaHashOf(c)]);
      if (!have.rows.length) stale.push(c);
    }
    // LF-D6：本地托管没有 CI，不去取；登记了执行命令的单测项靠本机 runner，没登记的按缺证据判并提示改用 runner
    if (isLocalForge(project)) {
      const noRun = stale.filter((c) => !hasRunSpec(c));
      if (noRun.length) autoErrors.push({ what: "ci", message: `本地托管项目没有 CI：${noRun.map((c) => c.code).join("、")} 没登记执行命令，取不到证据（${LOCAL_CI_HINT}）` });
    } else if (stale.length)
      try {
        await fetchCi(ctx, project, task, { mr_iid: i.mr_iid });
      } catch (e) {
        autoErrors.push({ what: "ci", message: (e as Error).message });
      }
  }

  // F1-5：规则缺项按 MR 实际改动 ∪ 影响范围算；取不到改动 → 环境异常，不放行
  const structural: GateMissing[] = [];
  let changedPaths: string[] = [];
  let changesFrom: "gitlab" | "local" = "gitlab";
  try {
    const ch = await forgeOf(deps, project).getMrChanges(project.gitlab_path, i.mr_iid).catch(async (e) => {
      // R-D12：GitLab 不通且头提交已回退到本机存在的提交 → 改动文件按本机 git diff <目标分支>...<头提交> 算
      if (!headSource || !project.local_repo_path) throw e;
      changesFrom = "local";
      return deps.ports.gitLocal.changedFiles(project.local_repo_path, `origin/${project.default_branch || "main"}`, head);
    });
    if (ch === null) throw new Error(`GitLab 没返回 MR !${i.mr_iid} 的改动`);
    changedPaths = ch;
  } catch (e) {
    structural.push({ kind: "env", ref: `!${i.mr_iid} 改动`, state: "env_error", reason: `取不到合入请求的改动文件，规则缺项没法核对：${(e as Error).message}`, hint: "环境恢复（切内网 / GitLab 可达）后重跑 gate_check" });
  }
  // K1（X4）：改动命中的规则下限自动补成「规则要求」检查项，再逐项判
  // K3（X7）：图解核对按最新一版 + MR 实际改动规模再核一次（篇幅下限要实际改动）
  let diffStat: { files: number; lines: number | null } | null = null;
  if (!structural.length && changesFrom === "gitlab")
    try {
      diffStat = await forgeOf(deps, project).getMrDiffStat(project.gitlab_path, i.mr_iid);
    } catch {
      diffStat = null;
    }
  if (!diffStat && !structural.length) diffStat = { files: changedPaths.length, lines: null };
  const ruleAdded = await runWrite(deps.db, { kind: "system", id: "gate" }, { action: "check.rule_added", projectId: project.id, requestId: ctx.requestId }, (w) => ensureRuleChecks(w, task, changedPaths));

  const checks = (await listChecks(deps.db, task.id)).filter((c) => c.run_when === "pre_merge");
  // F1-3：包指纹只认登记 / 证据里绑头提交的；调用方给的只做核对
  const boundFp = await headBoundPackageFp(deps.db, task.id, head);
  if (i.package_fingerprint && i.package_fingerprint.trim().toLowerCase() !== boundFp)
    throw new GixError(
      "bad_input",
      `给的包指纹 ${i.package_fingerprint.slice(0, 12)} 不是绑在头提交 ${head.slice(0, 8)} 上的包（${boundFp ? boundFp.slice(0, 12) : "没有登记"}）`,
      "不要给 package_fingerprint；GIX 只认 verify_register 里 commit = MR 头提交的包",
    );
  const packageFp = boundFp;

  // G5：已锁的测试指纹在头提交上重算（不依赖有没有新 CI）
  const curFp = new Map<string, Awaited<ReturnType<typeof testFingerprintAt>>>();
  for (const c of checks)
    if (c.category === "unit" && c.test_fingerprint) {
      const files = testFilesOf(c);
      if (files.length) curFp.set(c.id, await testFingerprintAt(ctx, project, files, head));
    }

  const verdicts: CheckVerdict[] = [];
  for (const c of checks) verdicts.push(await judgeCheck(deps.db, c, { headSha: head, packageFp }, curFp.has(c.id) ? { currentTestFp: curFp.get(c.id)?.fingerprint ?? null } : {}));

  const missingRule: MissingRuleItem[] = await w2Hooks().missingByRule(deps.db, task.id, { changedPaths });

  const findings = await openFindings(deps.db, task.id);
  const unfinalizedBatches = await deps.db.query<{ id: string }>(
    `select distinct b.id from review_batch b join review_finding f on f.batch = b.id
      where b.task_id = $1 and b.audit_protocol and f.by_kind = 'model' and b.finalized_at is null`,
    [task.id],
  );
  // gix#10006 / L-25：拉起过交叉审核的任务，要等它审完；最近一次没审成要重审；上一轮有意见、改过之后还没审第 2 轮也要审
  const lastRun = (
    await deps.db.query<{ id: string; status: string; n: number | null; commit_sha: string; findings: number | null; error: string | null; done: number }>(
      `select id, status, n, commit_sha, findings, error, (select count(*)::int from review_run d where d.task_id = $1 and d.status = 'done') as done
         from review_run where task_id = $1 order by created_at desc limit 1`,
      [task.id],
    )
  ).rows[0];
  const reviewRunMissing: GateMissing[] = [];
  if (lastRun) {
    const code = `RV-${lastRun.id.slice(0, 8)}`;
    if (lastRun.status === "running") reviewRunMissing.push({ kind: "review_run", ref: code, reason: "交叉审核还在进行", hint: `等它审完：review_run_status run=${code} wait_seconds=…` });
    else if (lastRun.status !== "done")
      reviewRunMissing.push({ kind: "review_run", ref: code, reason: `最近一次交叉审核没审成：${lastRun.error ?? lastRun.status}`, hint: "修好环境后重调 review_run（失败的不算一轮）" });
    else if ((lastRun.findings ?? 0) > 0 && lastRun.done < 2 && head && lastRun.commit_sha !== head)
      reviewRunMissing.push({ kind: "review_run", ref: code, reason: `第 ${lastRun.n} 轮交叉审核提了意见，改过之后（${head.slice(0, 8)}）还没审第 ${lastRun.done + 1} 轮`, hint: "调 review_run 审下一轮" });
  }
  // F1-6：依赖「已合入」只认 task_mr.state = 'merged'
  const deps0 = await deps.db.query(
    `select t.code, t.status, exists(select 1 from task_mr m where m.task_id = t.id and m.state = 'merged') as merged
       from task_dependency d join task t on t.id = d.depends_on where d.task_id = $1`,
    [task.id],
  );

  const explain = await explainCheckFor(deps, task, diffStat);

  const missing: GateMissing[] = [
    ...structural,
    ...(explain.missing ? [explain.missing] : []),
    ...verdicts.filter((v) => v.state !== "pass").map((v) => ({ kind: "check" as const, ref: v.code, state: v.state, reason: v.reason, hint: localCiHint(project, checks, v) ?? v.hint })),
    ...missingRule.map((m) => ({ kind: "rule" as const, ref: m.scenario ? `${m.category} ↺${m.scenario.replace(/^↺/, "")}` : m.category, state: "missing", reason: `项目规则要求：${m.reason}`, hint: RULE_HINT })),
    ...findings.map((f) => ({ kind: "review_finding" as const, ref: f.id, reason: `审核意见未下结论：${f.text.slice(0, 120)}`, hint: "用 review_finding_conclude 下结论（已改 / 不改 + 理由 / 范围外转线索）" })),
    ...reviewRunMissing,
    ...unfinalizedBatches.rows.map((b) => ({ kind: "review_batch" as const, ref: b.id, reason: "模型审核批次还没补审核者的完整原始输出", hint: "审核进程结束后用 review_batch_finalize 把审核者的原始输出原样补进这一轮（不要改写或摘要）" })),
    ...deps0.rows
      .filter((d) => !d.merged)
      .map((d) => ({ kind: "dependency" as const, ref: d.code, reason: `依赖 ${d.code} 还没合入（${d.status}，没有已合入的合入请求）`, hint: `先让 ${d.code} 过合入门并合入` })),
  ];
  const pass = missing.length === 0;
  const usesPackage = checks.some((c) => subjectKindOf(c) === "package");
  const version = usesPackage && packageFp ? shortFp(packageFp) : shortFp(head);

  const decision = await runWrite(deps.db, ctx.actor, { action: "gate.check", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    for (const c of checks) {
      const fp = curFp.get(c.id);
      if (fp && fp.fingerprint !== c.test_fingerprint) await noteTestChanged(w, project, task, c, fp, head);
    }
    for (const v of verdicts) await persistVerdict(w, v, deps.now());
    const r = await w.tx.query(
      `insert into gate_decision(project_id, task_id, mr_iid, head_sha, package_fingerprint, result, missing, explain_check, created_by, created_at, head_source)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
      [project.id, task.id, i.mr_iid, head, usesPackage ? packageFp : null, pass ? "pass" : "fail", JSON.stringify(missing), explain.check ? JSON.stringify(explain.check) : null, actorText(ctx.actor), deps.now().toISOString(), headSource ? JSON.stringify({ ...headSource, changes_from: changesFrom }) : null],
    );
    const d = GateDecision.parse(r.rows[0]);
    w.emit({
      action: "gate.check",
      projectId: project.id,
      subjectType: "gate_decision",
      subjectId: d.id,
      payload: { task: task.code, mr_iid: i.mr_iid, head_sha: head, package_fingerprint: d.package_fingerprint, result: d.result, missing_count: missing.length, missing_kinds: missing.map((m) => m.kind), explain_ok: explain.check?.ok ?? null, changed_paths: changedPaths.length, head_note: headNote(headSource) || null },
    });
    // F1-6：门判通过只记 gate_decision，不改任务事实；MR 真合入后由对账记 merged（F1-8）
    await syncIssueNote(w, deps, project, await lockTask(w.tx, task.id), `${pass ? `门：通过（!${i.mr_iid} @ ${head.slice(0, 8)}），等人看审阅页后${mergeWhere(project, i.mr_iid)}` : `门：还不能合（!${i.mr_iid} 缺 ${missing.length} 项），智能体在补`}${headSource ? `；${headNote(headSource)}` : ""}`);
    return d;
  });

  // K3（X8）：判完回写 GitLab（commit status gix/gate + MR 上同一条 GIX 备注）；写失败不改判定，记事件
  const gitlab = await publishGate(deps, project, { taskId: task.id, decisionId: decision.id, mrIid: i.mr_iid, head, pass, version, missing, url, pending });

  return {
    decision,
    task: task.code,
    rule_added: ruleAdded,
    head_sha: head,
    /** R-D12：null = GitLab 实时核对；否则头提交来自 GIX 记录（GitLab 不通） */
    head_source: headSource ? { ...headSource, changes_from: changesFrom } : null,
    head_note: headNote(headSource) || null,
    package_fingerprint: packageFp,
    version,
    verdicts,
    missing,
    explain_check: explain.check,
    gitlab,
    note: { id: gitlab.note.id, error: gitlab.note.error ?? null },
    review_url: url,
    /** LF-D1：托管端；门绿后人在哪里合入 */
    forge: project.forge,
    merge_where: mergeWhere(project, i.mr_iid),
    auto_fetch: auto,
    auto_fetch_errors: autoErrors,
  };
}

/** 门里的图解核对结果（K3）：最新方案档案那一版图解按当前检查项 + 实际改动规模重核 */
export interface ExplainCheck extends LintResult {
  plan_version: number;
  /** plan_submit 时的核对是否通过（门判前智能体看到的结果） */
  submitted_ok: boolean | null;
}

async function explainCheckFor(deps: ServiceDeps, task: Task, changes: { files: number; lines: number | null } | null): Promise<{ check: ExplainCheck | null; missing: GateMissing | null }> {
  const plan = await latestPlanDoc(deps.db, task.id);
  const hint = "写图解（照图解模板选一屏版 / 标准版 / 大版），用 explain_lint 试跑通过后 plan_submit 带 explain_path";
  if (!plan) return { check: null, missing: { kind: "explain", ref: "图解", state: "missing", reason: "还没交方案档案和图解", hint } };
  if (!plan.explain_path) return { check: null, missing: { kind: "explain", ref: `图解 v${plan.version}`, state: "missing", reason: `最新方案档案 v${plan.version} 没带图解`, hint } };
  const html = await readExplainFile(plan.explain_path);
  if (html === null) return { check: null, missing: { kind: "explain", ref: `图解 v${plan.version}`, state: "env_error", reason: `图解文件读不到：${plan.explain_path}`, hint: "重新 plan_submit 带图解" } };
  const r = await lintForTask(deps.db, task, html, changes);
  const submitted = (plan.explain_lint ?? null) as LintResult | null;
  const check: ExplainCheck = { ...r, plan_version: plan.version, submitted_ok: submitted ? submitted.ok : null };
  if (r.ok) return { check, missing: null };
  const head = r.problems.slice(0, 3).map((p) => p.detail).join("；");
  return {
    check,
    missing: { kind: "explain", ref: `图解 v${plan.version}`, state: "lint_failed", reason: `图解核对没过（${lintSummary(r)}）：${head}${r.problems.length > 3 ? ` 等 ${r.problems.length} 处` : ""}`, hint: "按 explain_lint 的 problems 改图解，再 plan_submit 交新一版" },
  };
}

/**
 * 证据 / 图解变化后的重判（K3，X8）：任务有开着的合入请求、且这个合入请求门判过，就按现在的头提交再判一次（不再自动取证），
 * commit status 与 MR 备注跟着更新。没判过不重判（等智能体自己 gate_check）。出错只返回 error，不抛。
 */
export async function rejudgeIfJudged(ctx: ToolCtx, taskId: string): Promise<{ result?: string; mr_iid: number; missing?: number; error?: string } | null> {
  const r = await ctx.deps.db.query<{ mr_iid: number; key: string }>(
    `select m.mr_iid, p.key from task_mr m join project p on p.id = m.project_id
      where m.task_id = $1 and m.state = 'opened' and exists (select 1 from gate_decision g where g.task_id = m.task_id and g.mr_iid = m.mr_iid)
      order by m.mr_iid desc limit 1`,
    [taskId],
  );
  const m = r.rows[0];
  if (!m) return null;
  try {
    const g = await gateCheck({ ...ctx, actor: { kind: "system", id: "gate-rejudge" } }, { project: m.key, mr_iid: m.mr_iid, auto_fetch: false });
    return { result: g.decision.result, mr_iid: m.mr_iid, missing: g.missing.length };
  } catch (e) {
    return { mr_iid: m.mr_iid, error: (e as Error).message };
  }
}

/* ───────── 绕过核对 ───────── */

export interface BypassScanInput {
  project: string;
  /** ISO 时间；默认 7 天前 */
  since?: string;
  target_branch?: string;
}

/**
 * 扫项目近期已合入的 MR：用 MR 的 sha（头提交，不是 merge_commit_sha）匹配 gate_decision 的通过记录，
 * 没匹配的出绕过卡（card.type = bypass，同一 MR@头提交只出一张）。定时任务（W3 jobs/）与 HTTP 手动触发都调它。
 */
export async function scanBypass(deps: ServiceDeps, actor: Actor, i: BypassScanInput) {
  const project = await getProject(deps.db, i.project);
  const since = i.since ?? new Date(deps.now().getTime() - 7 * 24 * 3600 * 1000).toISOString();
  const mrs = await forgeOf(deps, project).listMergedMrs(project.gitlab_path, { since, targetBranch: i.target_branch });
  const bypassed: Array<{ mr_iid: number; sha: string; card: string; task: string | null }> = [];
  let ok = 0;
  let known = 0;
  await runWrite(deps.db, actor, { action: "gate.bypass_scan", projectId: project.id }, async (w) => {
    for (const mr of mrs) {
      const pass = await w.tx.query(`select 1 from gate_decision where project_id = $1 and mr_iid = $2 and head_sha = $3 and result = 'pass' limit 1`, [project.id, mr.iid, mr.sha]);
      if (pass.rows.length) {
        ok++;
        continue;
      }
      const subject = `!${mr.iid}@${mr.sha}`;
      const exists = await w.tx.query(`select 1 from card where project_id = $1 and type = 'bypass' and subject_id = $2 limit 1`, [project.id, subject]);
      if (exists.rows.length) {
        known++;
        continue;
      }
      const tm = await w.tx.query(`select t.id, t.code from task_mr m join task t on t.id = m.task_id where m.project_id = $1 and m.mr_iid = $2`, [project.id, mr.iid]);
      const lastGate = await w.tx.query(`select result, head_sha from gate_decision where project_id = $1 and mr_iid = $2 order by created_at desc limit 1`, [project.id, mr.iid]);
      const why = lastGate.rows[0]
        ? lastGate.rows[0].result === "pass"
          ? `合入门通过的是 ${String(lastGate.rows[0].head_sha).slice(0, 8)}，合入的头提交是 ${mr.sha.slice(0, 8)}（通过后又推了提交）`
          : `合入门最后一次判的是不通过（${String(lastGate.rows[0].head_sha).slice(0, 8)}）`
        : "从没调过合入门";
      const { no, code } = await allocNo(w.tx, project.id, "K");
      await w.tx.query(
        `insert into card(project_id, task_id, no, code, type, subject_type, subject_id, reason, reason_text, title, questions, created_by)
         values ($1,$2,$3,$4,'bypass','merge_request',$5,'other',$6,$7,$8,$9)`,
        [
          project.id,
          tm.rows[0]?.id ?? null,
          no,
          code,
          subject,
          why,
          `!${mr.iid} 没过合入门就合入了${tm.rows[0] ? `（${tm.rows[0].code}）` : ""}`,
          JSON.stringify([
            {
              id: "handle",
              text: `!${mr.iid}（${mr.title}）合入时头提交 ${mr.sha.slice(0, 8)} 没有「GIX 通过」记录：${why}。怎么处理？`,
              options: [
                { id: "backfill", label: "补证据：让智能体对这个头提交补跑合入前检查项" },
                { id: "accept", label: "接受：记下原因，不补" },
                { id: "revert", label: "回滚这次合入" },
              ],
            },
          ]),
          actorText(actor),
        ],
      );
      w.emit({ action: "gate.bypass", projectId: project.id, subjectType: "merge_request", subjectId: subject, payload: { card: code, mr_iid: mr.iid, sha: mr.sha, merged_at: mr.merged_at, task: tm.rows[0]?.code ?? null, why } });
      bypassed.push({ mr_iid: mr.iid, sha: mr.sha, card: code, task: tm.rows[0]?.code ?? null });
    }
  });
  return { project: project.key, since, scanned: mrs.length, passed: ok, already_carded: known, bypassed };
}
